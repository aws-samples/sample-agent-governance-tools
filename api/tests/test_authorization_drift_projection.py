"""Authorization projections need committed tools, not admin change history."""
import json
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agora.domains.catalog.mcp.drift_models import (
    AssetDriftLedger, DriftCheckStatus, ToolDriftState, ToolLedgerEntry,
)
from agora.domains.catalog.mcp.drift_service import McpDriftService
from agora.domains.catalog.registry.models import DescriptorType
from agora.domains.identity import access_router as routes
from agora.shared import deps


@pytest.fixture
def environment(monkeypatch):
    record = SimpleNamespace(
        record_id="mcp-record", name="mcp-name", registered_at="2026-11-17",
        descriptor_type=DescriptorType.MCP, descriptors={"mcp": {
            "sourcePrefix": "mcp/owner/name/1.0.0/",
            "tools": {"inlineContent": json.dumps({"tools": [{"name": "create_user"}]})},
        }},
    )
    ledger = AssetDriftLedger(
        asset_key="mcp-name", check_status=DriftCheckStatus.OK,
        entries=(ToolLedgerEntry("create_user", ToolDriftState.ACTIVE,
                                sensitivity="CREATE", sensitivity_source="explicit"),),
    )
    registry = SimpleNamespace(get_record=Mock(return_value=record))
    store = SimpleNamespace(
        get=Mock(return_value=ledger), list_changes=Mock(return_value=[]),
        discard_obsolete_missing_changes=Mock(return_value=[]),
    )
    service = McpDriftService(registry=registry, registry_id="registry", store=store)
    monkeypatch.setattr(deps, "get_mcp_drift_service", lambda: service)
    monkeypatch.setattr(routes, "observe_mcp_tool_drift", deps.observe_mcp_tool_drift)
    return record, ledger, registry, store, service


def test_existing_registry_record_is_reused_without_admin_queries(environment):
    record, _, registry, store, _ = environment
    result = routes._mcp_operation_sensitivities(record)
    assert result.sensitivities == {"create_user": "CREATE"}
    registry.get_record.assert_not_called()
    store.get.assert_called_once()
    store.list_changes.assert_not_called()
    store.discard_obsolete_missing_changes.assert_not_called()


@pytest.mark.parametrize("state", list(ToolDriftState))
@pytest.mark.parametrize("deployed", [True, False])
def test_committed_tool_states_match_full_snapshot(environment, state, deployed):
    record, ledger, _, store, _ = environment
    if not deployed:
        record.descriptors["mcp"].pop("sourcePrefix")
    store.get.return_value = replace(ledger, entries=(
        replace(ledger.entries[0], state=state, reappeared=True),
    ))
    expected = deps.observe_mcp_tool_drift(record.record_id)
    actual = deps.observe_mcp_tool_drift(record.record_id, record=record)
    assert actual == expected


@pytest.mark.parametrize("status", list(DriftCheckStatus))
@pytest.mark.parametrize("deployed", [True, False])
def test_observation_status_matches_full_snapshot(environment, status, deployed):
    record, ledger, _, store, _ = environment
    if not deployed:
        record.descriptors["mcp"].pop("sourcePrefix")
    store.get.return_value = replace(ledger, check_status=status)
    expected = deps.observe_mcp_tool_drift(record.record_id)
    assert deps.observe_mcp_tool_drift(record.record_id, record=record) == expected


def test_ledger_read_error_remains_unknown(environment):
    record, _, _, store, _ = environment
    store.get.side_effect = TimeoutError("ledger unavailable")
    result = routes._mcp_operation_sensitivities(record)
    assert result.status == "unknown"
    assert result.sensitivities == {}


def test_empty_ledger_preserves_existing_seed_path(environment):
    record, ledger, _, store, service = environment
    store.get.return_value = replace(ledger, entries=())
    service._seed = Mock(return_value=ledger)
    result = routes._mcp_operation_sensitivities(record)
    assert result.sensitivities == {"create_user": "CREATE"}
    service._seed.assert_called_once_with(record)
