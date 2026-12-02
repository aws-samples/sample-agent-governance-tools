"""Gateway consumer path: synthetic upstream-verified JWT claims, current ledger and exact tools."""
import base64
import copy
import json
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agora.domains.identity.delegation import DelegationService
from agora.domains.identity.gateway_interceptor import GatewayRequestAuthorizer, GatewayRequestDenied
from agora.domains.identity.models import (
    AgentToolBinding, ApprovalState, DesiredState, EffectiveState, GrantStatus, IdentityBindingStatus,
)
from agora.domains.identity.store import IdentityRecordNotFound, InMemoryIdentityStore


def bearer(**overrides):
    claims = {"client_id": "agent-client", "sub": "agent-client", "token_use": "access", **overrides}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    # These are synthetic claims from the Gateway trust boundary, not valid JWTs.
    return f"Bearer fixture.{payload}.fixture"


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("AGORA_GATEWAY_HUMAN_CLIENT_IDS", "portal-client")
    store = InMemoryIdentityStore()
    clock = [1000]
    service = DelegationService(store, now=lambda: clock[0])
    handle, context = service.issue(
        principal_id="user-a", principal_email="caller@example.test", principal_groups=("user",),
        agent_id="agent", workload_id="", allowed_asset_ids=("asset",),
    )
    binding = AgentToolBinding(
        agent_record_id="agent", asset_id="asset", asset_version="1", operation_id="lookup",
        gateway_id="gateway", gateway_target_name="target", gateway_action="target___lookup",
        approval_state=ApprovalState.APPROVED, desired_state=DesiredState.ALLOWED,
        effective_state=EffectiveState.ACTIVE, policy_revision=1, created_by="publisher", updated_by="admin",
    )
    store.put_agent_tool_binding(binding)
    identity = SimpleNamespace(client_id="agent-client", status=IdentityBindingStatus.ACTIVE)
    store.get_agent_identity_binding = Mock(return_value=identity)
    version = SimpleNamespace(asset_version="1", updated_at="version-write", record_id="asset")
    tool_context = SimpleNamespace(asset_version="1", contracts={"lookup": True},
                                   asset_version_updated_at="version-write", record_id="asset")
    store.get_asset_tool_context = Mock(return_value=tool_context)
    store.get_asset_version = Mock(return_value=version)
    grants = {"user-a": SimpleNamespace(status=GrantStatus.ACTIVE, expires_at=None)}
    def grant(**kwargs):
        key = kwargs.get("principal_id") or kwargs.get("subject_group")
        if key not in grants:
            raise IdentityRecordNotFound("not granted")
        return grants[key]
    store.get_tool_grant = Mock(side_effect=grant)
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "target___lookup", "arguments": {}}}
    headers = {"Authorization": bearer(), "X-Agora-Call": handle}
    authorizer = GatewayRequestAuthorizer(store, now=lambda: clock[0])
    return SimpleNamespace(store=store, service=service, clock=clock, context=context, handle=handle,
                           identity=identity, version=version, tool_context=tool_context, binding=binding, grants=grants,
                           body=body, headers=headers, authorize=authorizer.authorize_and_transform)


def call(env):
    return env.authorize(body=env.body, headers=env.headers)


def test_omitted_reserved_identity_is_injected_from_authoritative_schema_contract(env):
    original = copy.deepcopy(env.body)
    assert call(env)["params"]["arguments"]["agora_user_id"] == "caller@example.test"
    assert env.body == original


def test_attacker_reserved_identity_is_replaced_but_business_identifier_is_not_authorization(env):
    env.body["params"]["arguments"] = {"agora_user_id": "victim@example.test", "user_id": "row-b"}
    result = call(env)["params"]["arguments"]
    assert result == {"agora_user_id": "caller@example.test", "user_id": "row-b"}
    # The business MCP must compare row-b's tenant/owner with trusted agora_user_id.


def test_non_context_tool_never_receives_an_undeclared_identity_argument(env):
    env.tool_context.contracts = {"lookup": False}
    assert call(env)["params"]["arguments"] == {}
    env.body["params"]["arguments"]["agora_user_id"] = "victim@example.test"
    with pytest.raises(GatewayRequestDenied, match="invalid_request"):
        call(env)


@pytest.mark.parametrize("contract", [None, {}, {"lookup": "true"}])
def test_unknown_or_malformed_context_contract_denies_until_schema_reconciled(env, contract):
    env.tool_context.contracts = contract
    with pytest.raises(GatewayRequestDenied, match="tool_not_approved"):
        call(env)


def test_missing_verified_email_denies_even_when_model_omits_reserved_argument(env):
    env.store.put_delegation(replace(env.context, principal_email=""))
    with pytest.raises(GatewayRequestDenied, match="owner_identity_missing"):
        call(env)


@pytest.mark.parametrize("claims", [
    {"client_id": "other-agent"},
    {"client_id": "portal-client", "sub": "user-b"},
    {"client_id": "portal-client", "sub": "user-a", "token_use": "id"},
])
def test_wrong_client_or_user_cannot_rebind_a_valid_handle(env, claims):
    env.headers["Authorization"] = bearer(**claims)
    with pytest.raises(GatewayRequestDenied):
        call(env)
    env.store.get_tool_grant.assert_not_called()


@pytest.mark.parametrize("change", ["missing_handle", "inactive_identity", "human_route_unconfigured"])
def test_missing_trust_boundary_inputs_deny_before_tool_grants(env, monkeypatch, change):
    if change == "missing_handle":
        env.headers.pop("X-Agora-Call")
    elif change == "inactive_identity":
        env.identity.status = IdentityBindingStatus.REVOKED
    else:
        monkeypatch.delenv("AGORA_GATEWAY_HUMAN_CLIENT_IDS")
        env.headers["Authorization"] = bearer(client_id="portal-client", sub="user-a")
    with pytest.raises(GatewayRequestDenied):
        call(env)
    env.store.get_tool_grant.assert_not_called()


def test_context_schema_from_another_version_is_not_reused(env):
    env.tool_context.asset_version = "old-version"
    with pytest.raises(GatewayRequestDenied, match="tool_not_approved"):
        call(env)


@pytest.mark.parametrize("field, value", [
    ("updated_at", "same-version-new-write"), ("record_id", "other-record"),
])
def test_same_semantic_version_rewritten_by_old_api_invalidates_previous_schema(env, field, value):
    setattr(env.version, field, value)
    with pytest.raises(GatewayRequestDenied, match="tool_not_approved"):
        call(env)


def test_matching_human_route_requires_existing_agent_binding_and_current_grants(env):
    env.headers["Authorization"] = bearer(client_id="portal-client", sub="user-a")
    assert call(env)["params"]["arguments"]["agora_user_id"] == "caller@example.test"
    env.grants.clear()
    with pytest.raises(GatewayRequestDenied, match="human_grant_missing"):
        call(env)


@pytest.mark.parametrize("change", ["empty_assets", "revoked", "expired", "stale", "ambiguous", "unapproved"])
def test_stale_or_unauthorized_ledger_state_cannot_reach_target(env, change):
    if change == "empty_assets":
        env.store.put_delegation(replace(env.context, allowed_asset_ids=()))
    elif change == "revoked":
        env.service.revoke(env.handle)
    elif change == "expired":
        env.clock[0] = env.context.expires_at
    elif change == "stale":
        env.version.asset_version = "2"
    elif change == "ambiguous":
        env.store.put_agent_tool_binding(replace(env.binding, asset_id="other-asset"))
    else:
        env.store.put_agent_tool_binding(replace(env.binding, approval_state=ApprovalState.REQUESTED))
    with pytest.raises(GatewayRequestDenied):
        call(env)


def test_group_snapshot_and_union_are_explicit_and_handle_revocation_overrides_all_grants(env):
    env.grants.clear()
    env.grants["user"] = SimpleNamespace(status=GrantStatus.ACTIVE, expires_at=None)
    assert call(env)
    new_handle, _ = env.service.issue(
        principal_id="user-a", principal_email="caller@example.test", principal_groups=(),
        agent_id="agent", workload_id="", allowed_asset_ids=("asset",),
    )
    old_handle = env.headers["X-Agora-Call"]
    env.headers["X-Agora-Call"] = new_handle
    with pytest.raises(GatewayRequestDenied, match="human_grant_missing"):
        call(env)
    env.headers["X-Agora-Call"] = old_handle
    assert call(env)  # Old verified membership snapshot, until handle expiry/revocation.
    env.grants["user"].status = GrantStatus.REVOKED
    with pytest.raises(GatewayRequestDenied, match="human_grant_missing"):
        call(env)
    env.grants["user-a"] = SimpleNamespace(status=GrantStatus.ACTIVE, expires_at=None)
    assert call(env)  # Separate explicit grant is a union, not inherited membership.
    env.service.revoke(old_handle)
    with pytest.raises(GatewayRequestDenied, match="invalid_delegation"):
        call(env)


def test_untrusted_metadata_removed_and_dependency_failure_never_allows(env):
    env.body["params"]["_meta"] = {
        "progressToken": "progress", "principal_id": "other",
        "aws.bedrock-agentcore.gateway/caller": "administrator",
    }
    assert call(env)["params"]["_meta"] == {"progressToken": "progress"}
    env.store.get_tool_grant.side_effect = TimeoutError("ledger unavailable")
    with pytest.raises(TimeoutError):
        call(env)
