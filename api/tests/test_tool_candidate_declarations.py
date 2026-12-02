"""Candidate checklists must match the deployment-fixed binding boundary."""
from types import SimpleNamespace

import pytest

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.identity import access_router as routes
from agora.domains.identity.store import InMemoryIdentityStore


READ_OPERATIONS = ("get_user", "list_users", "get_user_by_email")


@pytest.fixture
def candidates(monkeypatch):
    declaration = {
        "assetId": "user-table",
        "version": "1.0.1",
        "operations": list(READ_OPERATIONS),
    }
    agent = SimpleNamespace(descriptors={
        "agent": {"agoraDependencies": {"mcpAssets": [declaration]}},
    })
    asset = SimpleNamespace(
        record_id="user-table", name="user-table-mcp", version="1.0.1",
        descriptor_type=DescriptorType.MCP, status=RecordStatus.APPROVED,
    )
    store = InMemoryIdentityStore()
    monkeypatch.setattr(routes, "_require_agent_owner_or_admin", lambda *_: (agent, None))
    monkeypatch.setattr(routes, "get_identity_store", lambda: store)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")

    def get_record(registry_id, asset_id):
        assert registry_id == "registry"
        assert asset_id == "user-table"
        return asset

    monkeypatch.setattr(
        routes, "get_registry", lambda: SimpleNamespace(get_record=get_record),
    )
    monkeypatch.setattr(routes, "_mcp_gateway_targets", lambda _: SimpleNamespace(
        split=True, targets=("read-target", "create-target"),
        target_name=lambda op: "create-target" if op == "create_user" else "read-target",
    ))
    operations = {*READ_OPERATIONS, "create_user"}
    monkeypatch.setattr(routes, "_mcp_operation_ids", lambda _: operations)
    monkeypatch.setattr(routes, "_mcp_operation_sensitivities", lambda _: SimpleNamespace(
        status="observed", reason="",
        sensitivities={op: "CREATE" if op == "create_user" else "READ" for op in operations},
        states=dict.fromkeys(operations, "ACTIVE"),
        sources=dict.fromkeys(operations, "explicit"),
    ))

    def read():
        before = store.get_agent_authorization_ledger_snapshot()
        result = routes.get_agent_tool_candidates("agent", None)
        assert store.get_agent_authorization_ledger_snapshot() == before
        return result["mcpAssets"][0]["operations"]

    return declaration, read


def test_read_declaration_does_not_offer_undeclared_create(candidates):
    _, read = candidates
    operations = read()
    assert {op["operationId"] for op in operations} == set(READ_OPERATIONS)
    assert all(op["ready"] for op in operations)


def test_current_mcp_version_must_match_deployed_declaration(candidates):
    declaration, read = candidates
    declaration["version"] = "1.0.0"
    assert read() == []


def test_explicit_create_declaration_makes_create_a_candidate(candidates):
    declaration, read = candidates
    declaration["operations"].append("create_user")
    operations = read()
    assert {op["operationId"] for op in operations} == {*READ_OPERATIONS, "create_user"}
    assert all(op["ready"] for op in operations)


@pytest.mark.parametrize("operations", [None, []])
def test_missing_or_empty_operation_subset_offers_no_candidates(candidates, operations):
    declaration, read = candidates
    if operations is None:
        declaration.pop("operations")
    else:
        declaration["operations"] = operations
    assert read() == []
