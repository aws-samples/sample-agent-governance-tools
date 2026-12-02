"""Agent access administration retains owner/admin authorization and platform groups."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agora.domains.catalog.registry.models import DescriptorType
from agora.domains.identity import access_router as routes
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.models import AgentInvokeAuthorization, InvokeEffect
from agora.domains.identity.service import IdentityService
from agora.domains.identity.store import InMemoryIdentityStore

PATH = "/api/assets/agent/invoke-authorization"
ADMIN = {"x-agora-principal": "administrator", "x-agora-roles": "admin"}
OWNER = {"x-agora-principal": "owner", "x-agora-roles": "user"}
OTHER = {"x-agora-principal": "other", "x-agora-roles": "user"}


@pytest.fixture
def environment(monkeypatch):
    store = InMemoryIdentityStore()
    registry = SimpleNamespace(get_record=lambda *_: SimpleNamespace(
        descriptor_type=DescriptorType.AGENT, owner_user="owner"))
    monkeypatch.setattr(routes, "get_registry", lambda: registry)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "get_identity_store", lambda: store)
    app = FastAPI()
    app.include_router(routes.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(
        SimpleNamespace(stage="test", auth_mode="test")))
    return TestClient(app), store


def test_default_is_deny_with_authoritative_group_options(environment):
    client, _ = environment
    result = client.get(PATH, headers=ADMIN)
    assert result.status_code == 200
    data = result.json()
    assert data["owner_principal_id"] == "owner"
    assert data["default_effect"] == "DENY"
    assert data["available_groups"] == ["user", "admin"]
    assert data["allowed_principals"] == data["allowed_groups"] == []


@pytest.mark.parametrize("headers", [ADMIN, OWNER])
def test_owner_and_admin_add_and_revoke_without_changing_owner(environment, headers):
    client, store = environment
    base = AgentInvokeAuthorization(agent_id="agent", owner_principal_id="owner",
        permission_group="ReadWrite", permission_group_justification="original reason")
    store.put_agent_invoke_authorization(base)
    response = client.put(PATH, headers=headers, json={
        "allowed_principals": ["person", "person"], "allowed_groups": ["user"]})
    assert response.status_code == 200
    saved = store.get_agent_invoke_authorization("agent")
    assert saved.allowed_principals == ("person",)
    assert saved.owner_principal_id == "owner" and saved.default_effect == InvokeEffect.DENY
    assert saved.permission_group == "ReadWrite"
    assert saved.permission_group_justification == "original reason"
    assert client.put(PATH, headers=headers, json={"allowed_principals": [], "allowed_groups": []}).status_code == 200
    assert store.get_agent_invoke_authorization("agent").allowed_principals == ()


def test_other_user_cannot_read_or_write(environment):
    client, _ = environment
    assert client.get(PATH, headers=OTHER).status_code == 403
    assert client.put(PATH, headers=OTHER, json={"allowed_groups": ["admin"]}).status_code == 403


def test_new_unknown_group_is_rejected_without_deleting_historical_grants(environment):
    client, store = environment
    before = AgentInvokeAuthorization(agent_id="agent", owner_principal_id="owner", allowed_groups=("legacy",))
    store.put_agent_invoke_authorization(before)
    assert client.put(PATH, headers=ADMIN, json={"allowed_groups": ["legacy", "department-new"]}).status_code == 422
    assert store.get_agent_invoke_authorization("agent") == before
    assert client.put(PATH, headers=ADMIN, json={"allowed_principals": ["person"], "allowed_groups": ["legacy", "user"]}).status_code == 200
    assert set(store.get_agent_invoke_authorization("agent").allowed_groups) == {"legacy", "user"}


def test_removed_management_routes_are_not_registered_but_call_audit_remains(monkeypatch):
    monkeypatch.setenv("AGORA_ROLE", "local")
    monkeypatch.setenv("AGORA_STAGE", "dev")
    monkeypatch.setenv("AGORA_AUTH_MODE", "test")
    monkeypatch.setenv("AGORA_TABLE_NAME", "fixture")
    monkeypatch.setenv("AGORA_BUCKET_NAME", "fixture")
    from agora.server import app
    paths = app.openapi()["paths"]
    assert "/api/governance/decisions" not in paths
    assert not any("/domain-policies" in path for path in paths)
    assert "/api/admin/access/audit" in paths
    assert "/api/assets/{agent_id}/invoke-authorization" in paths
    client = TestClient(app)
    assert client.get("/api/governance/decisions", headers=ADMIN).status_code == 404
    assert client.get("/api/admin/identity/domain-policies", headers=ADMIN).status_code == 404
