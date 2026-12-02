"""Dev downloads must honor the tool grants created by normal MCP registration."""
from dataclasses import replace
from unittest.mock import Mock

import pytest

from agora.domains.identity.catalog_read_access import provision_read_access
from agora.domains.identity.dev_identity_service import DevIdentityService
from agora.domains.identity.dev_identity_store import InMemoryDevIdentityStore
from agora.domains.identity.models import AssetCapabilityStatus, AssetVersionRecord, GrantStatus
from agora.domains.identity.store import InMemoryIdentityStore
from agora.shared.dev_identity import (
    DevAssetAuthorizationContext, DevAssetTarget, DevSelectedTool,
    DevIdentityAuthorizationError, DevAuthorizationReason, DevAuthorizationState,
)


def environment():
    identity = InMemoryIdentityStore()
    provision_read_access(
        identity, asset_id="market-index", asset_version="1",
        operations={"list_indices": "READ"}, granted_by="registration",
    )
    identity.put_asset_version(AssetVersionRecord(
        asset_id="market-index", asset_version="1", record_id="market-index",
        updated_at="2026-11-04T00:00:00Z", updated_by="registration",
    ))
    context = DevAssetAuthorizationContext(
        "market-index", "1", (DevAssetTarget("market-index-read", ("list_indices",), "READ"),),
    )
    service = DevIdentityService(
        InMemoryDevIdentityStore(), identity, client_provisioner=Mock(),
        policy_manager=Mock(), token_issuer=Mock(), gateway_arn="arn:fixture",
        credential_ttl_days=7, credential_ttl_max_days=7,
        asset_context_resolver=lambda *_: context, now=lambda: 1000,
    )
    return service, identity


def test_registered_read_tool_can_be_downloaded_without_retired_connection():
    service, identity = environment()
    grants, excluded = service._authorized_actions(
        "caller", (DevSelectedTool("market-index", "1", ("list_indices",)),),
        now=1000, principal_groups=("user",),
    )
    assert len(grants) == 1 and not excluded
    assert grants[0].asset_id == "market-index"
    assert grants[0].operation_id == "list_indices"
    assert grants[0].sensitivity == "READ"


def authorize(service, *, groups=("user",), version="1", operation="list_indices"):
    return service._authorized_actions(
        "caller", (DevSelectedTool("market-index", version, (operation,)),),
        now=1000, principal_groups=groups,
    )


@pytest.mark.parametrize("change,reason", [
    ("revoked", DevAuthorizationReason.PRINCIPAL_GRANT_MISSING),
    ("expired", DevAuthorizationReason.PRINCIPAL_GRANT_MISSING),
    ("wrong_group", DevAuthorizationReason.PRINCIPAL_GRANT_MISSING),
    ("version", DevAuthorizationReason.ASSET_BINDING_INVALID),
    ("rejected", DevAuthorizationReason.ASSET_CAPABILITY_NOT_APPROVED),
    ("custom_connection", DevAuthorizationReason.CONNECTION_MISSING),
    ("extra_capability", DevAuthorizationReason.CONNECTION_MISSING),
])
def test_existing_denials_remain_enforced(change, reason):
    service, identity = environment()
    if change in {"revoked", "expired"}:
        grant = identity.get_tool_grant(
            subject_group="user", asset_id="market-index", operation_id="list_indices",
        )
        identity.put_grant(replace(
            grant, status=GrantStatus.REVOKED if change == "revoked" else grant.status,
            expires_at=1000 if change == "expired" else None,
        ))
    elif change == "version":
        identity.put_asset_version(AssetVersionRecord(
            "market-index", "2", "market-index", "", "registration",
        ))
    elif change in {"rejected", "custom_connection", "extra_capability"}:
        capability = identity.get_asset_capability("market-index", "list_indices")
        identity.put_asset_capability(replace(
            capability,
            status=AssetCapabilityStatus.REJECTED if change == "rejected" else capability.status,
            connection_id="custom" if change == "custom_connection" else capability.connection_id,
            required_capabilities=("data.read", "other") if change == "extra_capability"
            else capability.required_capabilities,
        ))
    with pytest.raises(DevIdentityAuthorizationError) as caught:
        authorize(service, groups=("other",) if change == "wrong_group" else ("user",))
    assert caught.value.failures[0].reason is reason


def test_version_read_failure_is_unknown_and_grants_are_not_created(monkeypatch):
    service, identity = environment()
    before = identity.list_grants(principal_id="caller", subject_groups=("user",))
    monkeypatch.setattr(identity, "get_asset_version", Mock(side_effect=RuntimeError("offline")))
    with pytest.raises(DevIdentityAuthorizationError) as caught:
        authorize(service)
    assert caught.value.failures[0].state is DevAuthorizationState.UNKNOWN
    assert identity.list_grants(principal_id="caller", subject_groups=("user",)) == before


@pytest.mark.parametrize("sensitivity", ["UPDATE", ""])
def test_non_read_or_unknown_sensitivity_is_never_authorized(sensitivity):
    service, _ = environment()
    service._asset_context_resolver = lambda *_: DevAssetAuthorizationContext(
        "market-index", "1",
        (DevAssetTarget("market-index-read", ("list_indices",), sensitivity),),
    )
    if sensitivity:
        grants, excluded = authorize(service)
        assert not grants and excluded[0].reason is DevAuthorizationReason.OPERATION_SENSITIVITY_NOT_READ
    else:
        with pytest.raises(DevIdentityAuthorizationError) as caught:
            authorize(service)
        assert caught.value.failures[0].reason is DevAuthorizationReason.OPERATION_SENSITIVITY_UNKNOWN


def test_issue_writes_only_selected_read_binding_and_rechecks_revocation():
    service, identity = environment()
    service._clients.provision.return_value = "fixture-client"
    issued = service.issue(
        principal="caller", blueprint_id="initializr-fixture",
        selected_tools=(DevSelectedTool("market-index", "1", ("list_indices",)),),
        principal_groups=("user",), principal_email="caller@example.invalid",
    )
    assert issued.credential
    assert issued.record.actions == ("market-index-read___list_indices",)
    bindings = identity.list_agent_tool_bindings(
        service.ledger_agent_id(issued.record.credential_id),
    )
    assert len(bindings) == 1 and bindings[0].operation_id == "list_indices"
    assert service._grants_still_cover(issued.record, now=1000, groups=("user",))
    assert not service._grants_still_cover(issued.record, now=1000, groups=())
    grant = identity.get_tool_grant(
        subject_group="user", asset_id="market-index", operation_id="list_indices",
    )
    identity.put_grant(replace(grant, status=GrantStatus.REVOKED))
    assert not service._grants_still_cover(issued.record, now=1000, groups=("user",))
