"""Reserved identity contracts come from current schemas, never caller arguments."""
import json
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import boto3
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from moto import mock_aws

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.identity import access_router as routes
from agora.domains.identity.dynamo_store import DynamoIdentityStore
from agora.domains.identity.models import AssetVersionRecord, Principal
from agora.domains.identity.store import InMemoryIdentityStore, IdentityRecordNotFound, IdentityVersionConflict
from agora.domains.identity.tool_context import tool_context_contracts
from agora.shared import deps


def schema(name="lookup", properties=None):
    return {"name": name, "inputSchema": {"type": "object", "properties": properties or {}}}


def inline():
    return json.dumps({"tools": [
        schema(properties={"agora_user_id": {"type": "string"}, "user_id": {"type": "string"}}),
        schema("public_lookup"),
    ]})


def test_optional_context_is_detected_and_other_business_fields_remain_untrusted():
    assert tool_context_contracts(inline()) == {"lookup": True, "public_lookup": False}


@pytest.mark.parametrize("document", [
    {}, {"tools": [{}]}, {"tools": [schema(), schema()]},
    {"tools": [{"name": "lookup"}]},
    {"tools": [schema(properties={"agora_user_id": {"type": "object"}})]},
])
def test_missing_ambiguous_or_invalid_schema_is_not_an_opt_out(document):
    with pytest.raises(ValueError):
        tool_context_contracts(json.dumps(document))


@pytest.fixture(params=["memory", "dynamo"])
def store(request):
    with mock_aws():
        if request.param == "memory":
            yield InMemoryIdentityStore()
        else:
            table = boto3.resource("dynamodb", region_name="us-east-1").create_table(
                TableName="identity", BillingMode="PAY_PER_REQUEST",
                KeySchema=[{"AttributeName": k, "KeyType": t} for k, t in [("PK", "HASH"), ("SK", "RANGE")]],
                AttributeDefinitions=[{"AttributeName": k, "AttributeType": "S"} for k in ["PK", "SK"]],
            )
            yield DynamoIdentityStore(table_name="identity", region="us-east-1", table=table)


def version():
    return AssetVersionRecord("asset", "1", "asset", "now", "registrant")


def test_conditional_context_reconciliation_cannot_restore_redeploy_invalidated_version(store):
    current = version()
    store.put_asset_version(current)
    store.patch_asset_tool_context("asset", "1", {"lookup": True}, updated_by="admin", updated_at="later",
                                  expected_updated_at="now", expected_record_id="asset")
    assert store.get_asset_tool_context("asset").contracts == {"lookup": True}
    # Older strict VERSION readers see exactly their old schema; the new contract
    # lives at a separate key and cannot cause IdentitySchemaTooNew during rollout.
    assert store.get_asset_version("asset") == current
    if isinstance(store, DynamoIdentityStore):
        raw = store._tbl().get_item(Key={"PK": "ASSET#asset", "SK": "VERSION"})["Item"]["data"]
        assert AssetVersionRecord(**raw) == current
    # An older writer knows only VERSION and may reuse the semantic version.
    # A stale reconciler cannot bind its earlier schema to that newer write.
    store.put_asset_version(replace(current, updated_at="new-write"))
    with pytest.raises(IdentityVersionConflict):
        store.patch_asset_tool_context(
            "asset", "1", {"lookup": False}, updated_by="admin", updated_at="later",
            expected_updated_at="now", expected_record_id="asset",
        )
    assert store.get_asset_tool_context("asset").asset_version_updated_at == "now"
    store.put_asset_version(replace(current, asset_version="2"))
    with pytest.raises(IdentityVersionConflict):
        store.patch_asset_tool_context("asset", "1", {"lookup": False}, updated_by="admin", updated_at="later",
                                  expected_updated_at="now", expected_record_id="asset")
    assert store.get_asset_version("asset").asset_version == "2"
    store.delete_asset_version("asset")
    with pytest.raises((IdentityVersionConflict, IdentityRecordNotFound)):
        store.patch_asset_tool_context("asset", "2", {"lookup": False}, updated_by="admin", updated_at="later",
                                  expected_updated_at="now", expected_record_id="asset")
    with pytest.raises(IdentityRecordNotFound):
        store.get_asset_version("asset")


def test_registration_writer_publishes_build_tool_schema_contract(monkeypatch):
    identity = InMemoryIdentityStore()
    monkeypatch.setattr(deps, "get_identity_store", lambda: identity)
    job = SimpleNamespace(source_ref=SimpleNamespace(version="1"), tools_inline=inline())
    assert deps._record_asset_version(job, "asset") == "written"
    assert identity.get_asset_tool_context("asset").contracts == {"lookup": True, "public_lookup": False}


@pytest.fixture
def env(monkeypatch):
    store = InMemoryIdentityStore()
    store.put_asset_version(version())
    principal = [Principal("reviewer", ("admin",), "test")]
    record = SimpleNamespace(
        version="1", descriptor_type=DescriptorType.MCP, status=RecordStatus.APPROVED,
        descriptors={"mcp": {"tools": {"inlineContent": inline()}}},
    )
    registry = SimpleNamespace(get_record=Mock(return_value=record))
    monkeypatch.setattr(routes, "current_principal", lambda _: principal[0])
    monkeypatch.setattr(routes, "get_registry", lambda: registry)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "get_identity_store", lambda: store)
    app = FastAPI()
    app.include_router(routes.router)
    return SimpleNamespace(store=store, principal=principal, record=record, registry=registry,
                           client=TestClient(app))


PATH = "/api/admin/assets/asset/tool-context/reconcile"


def test_admin_reconciles_current_schema_without_changing_bindings_or_grants(env):
    result = env.client.post(PATH, json={"expected_version": "1"})
    assert result.status_code == 200, result.text
    assert result.json()["tool_context"] == {"lookup": True, "public_lookup": False}
    assert env.store.get_asset_tool_context("asset").contracts == result.json()["tool_context"]
    assert env.store.list_agent_tool_bindings("agent") == []


def test_nonadmin_cannot_publish_tool_context(env):
    env.principal[0] = Principal("member", ("user",), "test")
    assert env.client.post(PATH, json={"expected_version": "1"}).status_code == 403
    env.registry.get_record.assert_not_called()


@pytest.mark.parametrize("change", ["wrong_version", "pending", "changed_registry", "audit_outage"])
def test_stale_unapproved_or_unaudited_context_is_not_published(env, change):
    expected = "1"
    if change == "wrong_version":
        expected = "2"
    elif change == "pending":
        env.record.status = RecordStatus.PENDING_APPROVAL
    elif change == "changed_registry":
        env.record.version = "2"
    else:
        env.store.append_audit = Mock(side_effect=RuntimeError("unavailable"))
    response = env.client.post(PATH, json={"expected_version": expected})
    assert response.status_code in (409, 503)
    with pytest.raises(IdentityRecordNotFound):
        env.store.get_asset_tool_context("asset")
