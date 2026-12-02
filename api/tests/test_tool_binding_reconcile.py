"""Resume policy provisioning without issuing another approval or caller grant."""
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.identity import access_router as routes
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.models import ApprovalState, AssetVersionRecord, DesiredState
from agora.domains.identity.service import IdentityService
from agora.domains.identity.store import InMemoryIdentityStore
from test_admin_home_summary import binding


PATH = ("/api/admin/assets/agent-user-info-bot/tool-bindings/"
        "asset-user-table/1.0.0/create_user/reconcile")
ADMIN = {"x-agora-principal": "administrator", "x-agora-roles": "admin"}


@pytest.fixture
def environment(monkeypatch):
    store = InMemoryIdentityStore()
    current = binding("create_user", sensitivity="CREATE")
    store.put_agent_tool_binding(current)
    store.put_asset_version(AssetVersionRecord(
        current.asset_id, current.asset_version, current.asset_id, "2026-11-17", "registrant",
    ))
    agent = SimpleNamespace(descriptor_type=DescriptorType.AGENT, descriptors={
        "agent": {"agoraDependencies": {"mcpAssets": [{
            "assetId": current.asset_id, "version": current.asset_version,
            "operations": ["create_user"],
        }]}},
    })
    asset = SimpleNamespace(
        descriptor_type=DescriptorType.MCP, status=RecordStatus.APPROVED, version="1.0.0")
    monkeypatch.setattr(routes, "get_identity_store", lambda: store)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "get_registry", lambda: SimpleNamespace(
        get_record=lambda _, rid: agent if rid == current.agent_record_id else asset,
    ))
    monkeypatch.setattr(routes, "_approval_sensitivity", lambda _: "CREATE")
    provision = Mock(return_value={"ok": True, "verdict": "active"})
    monkeypatch.setattr(routes, "_provision_shared_policy_after_ledger_commit", provision)
    app = FastAPI()
    app.include_router(routes.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(
        SimpleNamespace(stage="test", auth_mode="test")))
    return TestClient(app), store, current, agent, asset, provision


def test_reconcile_preserves_approval_and_caller_ledgers(environment):
    client, store, current, _, _, provision = environment
    before = store.get_agent_authorization_ledger_snapshot()
    approve = store.approve_agent_tool_binding_with_audit = Mock()
    response = client.post(PATH, headers=ADMIN)
    assert response.status_code == 200, response.text
    assert response.json()["approved_by"] == current.approved_by
    assert response.json()["shared_policy_provisioning"]["ok"] is True
    assert store.get_agent_authorization_ledger_snapshot() == before
    approve.assert_not_called()
    provision.assert_called_once_with(change="agent_tool_binding_reconciled")


@pytest.mark.parametrize("change", [
    {"approval_state": ApprovalState.REQUESTED},
    {"approval_state": ApprovalState.REJECTED},
    {"desired_state": DesiredState.REVOKED},
])
def test_unapproved_or_revoked_binding_cannot_reconcile(environment, change):
    client, store, current, _, _, provision = environment
    store.put_agent_tool_binding(replace(current, **change))
    assert client.post(PATH, headers=ADMIN).status_code == 409
    provision.assert_not_called()


@pytest.mark.parametrize("change", ["operation", "version", "asset"])
def test_current_agent_declaration_is_required(environment, change):
    client, _, _, agent, _, provision = environment
    declaration = agent.descriptors["agent"]["agoraDependencies"]["mcpAssets"][0]
    if change == "operation":
        declaration["operations"] = ["get_user"]
    elif change == "version":
        declaration["version"] = "2.0.0"
    else:
        declaration["assetId"] = "other-mcp"
    assert client.post(PATH, headers=ADMIN).status_code == 422
    provision.assert_not_called()


def test_mcp_must_still_be_approved_at_the_same_version(environment):
    client, _, _, _, asset, provision = environment
    asset.version = "2.0.0"
    assert client.post(PATH, headers=ADMIN).status_code == 409
    asset.version = "1.0.0"
    asset.status = RecordStatus.REJECTED
    assert client.post(PATH, headers=ADMIN).status_code == 409
    provision.assert_not_called()


def test_duplicate_gateway_action_is_not_reconciled(environment):
    client, store, current, _, _, provision = environment
    store.put_agent_tool_binding(replace(current, asset_version="2.0.0"))
    response = client.post(PATH, headers=ADMIN)
    assert response.status_code == 409
    assert response.json()["detail"]["reason"] == "duplicate_gateway_action"
    provision.assert_not_called()


def test_changed_sensitivity_cannot_resume_old_approval(environment, monkeypatch):
    client, _, _, _, _, provision = environment
    monkeypatch.setattr(routes, "_approval_sensitivity", Mock(side_effect=HTTPException(
        409, {"reason": "mcp_sensitivity_changed"},
    )))
    assert client.post(PATH, headers=ADMIN).status_code == 409
    provision.assert_not_called()


def test_pending_policy_remains_explicit_without_reapproval(environment):
    client, store, _, _, _, provision = environment
    before = store.get_agent_authorization_ledger_snapshot()
    provision.side_effect = HTTPException(502, {
        "reason": "shared_policy_provisioning_in_progress", "ledger_committed": True,
        "change": "agent_tool_binding_reconciled",
    })
    response = client.post(PATH, headers=ADMIN)
    assert response.status_code == 502
    assert response.json()["detail"]["ledger_committed"] is True
    assert store.get_agent_authorization_ledger_snapshot() == before
    assert provision.call_count == 1


def test_admin_required_and_exact_binding_must_exist(environment):
    client, _, _, _, _, provision = environment
    assert client.post(PATH, headers={
        "x-agora-principal": "owner", "x-agora-roles": "user",
    }).status_code == 403
    assert client.post(PATH.replace("create_user", "delete_user"), headers=ADMIN).status_code == 404
    provision.assert_not_called()
