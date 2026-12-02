"""Automatic registration approval stays scoped, audited, and conservative on failures."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import boto3
import pytest
from moto import mock_aws

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.governance.dynamo_store import DynamoGovStore
from agora.domains.governance.models import ConsoleSettings, DecisionRecord
from agora.domains.governance.registration_gate import GovernanceRegistrationGate
from agora.domains.governance.store import GovStore
from agora.shared.governance import GovernanceDecision, RegistrationRequest, RegistrationTrigger
from agora.shared.responsibility import ResponsibilityIncomplete


@pytest.fixture
def setup_gate(monkeypatch):
    from agora.domains.governance import decisions
    monkeypatch.setattr(decisions, "_hide_sibling_versions", Mock())
    record = SimpleNamespace(status=RecordStatus.DRAFT, descriptor_type=DescriptorType.MCP)
    registry = Mock()
    registry.get_record.side_effect = lambda *_: record

    def submit(*_):
        record.status = RecordStatus.PENDING_APPROVAL
        return record.status

    def update(_reg, _rid, status, **_kwargs):
        record.status = status
        return status

    registry.submit_for_approval.side_effect = submit
    registry.update_status.side_effect = update
    store = GovStore()
    responsibility = Mock()
    gate = GovernanceRegistrationGate(
        registry, "registry", store, responsibility=responsibility, sleep=lambda _: None)
    request = RegistrationRequest("record", "registrant", RegistrationTrigger.MCP_CONNECT)
    return gate, request, registry, record, store, responsibility


def enable(store):
    store.put_settings(ConsoleSettings(auto_approve_mcp_registration=True,
                                       updated_by="admin", updated_at="2026-11-17"))


def test_default_disabled_and_legacy_settings_do_not_approve(setup_gate):
    gate, request, registry, _, store, responsibility = setup_gate
    store._settings = {"auto_scan": True, "auto_overlap_review": True}
    assert not store.get_settings().auto_approve_mcp_registration
    assert gate.on_registered(request).status == "PENDING_APPROVAL"
    registry.update_status.assert_not_called()
    responsibility.require_for_approval.assert_not_called()
    assert store.list_decisions("record") == []


@pytest.mark.parametrize("trigger", list(RegistrationTrigger))
def test_new_mcp_approval_is_audited_and_read_back(setup_gate, trigger):
    gate, request, registry, record, store, responsibility = setup_gate
    enable(store)
    outcome = gate.on_registered(replace(request, trigger=trigger))
    assert outcome.decision is GovernanceDecision.APPROVED
    assert record.status is RecordStatus.APPROVED
    responsibility.require_for_approval.assert_called_once_with("record")
    audit = store.list_decisions("record")
    assert len(audit) == 1
    assert audit[0].principal == "system:mcp-registration-auto-approval"
    assert "setting updated by admin" in audit[0].reason
    assert "registrant=registrant" in audit[0].reason
    assert registry.get_record.call_count >= 4
    gate.on_registered(request)
    registry.update_status.assert_called_once()


@pytest.mark.parametrize("dtype", [DescriptorType.AGENT, DescriptorType.SKILL, DescriptorType.APP])
def test_setting_never_approves_other_asset_types(setup_gate, dtype):
    gate, request, registry, record, store, _ = setup_gate
    enable(store)
    record.descriptor_type = dtype
    assert gate.on_registered(request).status == "PENDING_APPROVAL"
    registry.update_status.assert_not_called()


@pytest.mark.parametrize("status", [RecordStatus.PENDING_APPROVAL, RecordStatus.REJECTED,
                                  RecordStatus.APPROVED])
def test_existing_pending_and_human_decisions_are_not_reprocessed(setup_gate, status):
    gate, request, registry, record, store, _ = setup_gate
    enable(store)
    record.status = status
    assert gate.on_registered(request).status == status.value
    registry.submit_for_approval.assert_not_called()
    registry.update_status.assert_not_called()


def test_missing_owner_remains_pending_without_approval_intent(setup_gate):
    gate, request, registry, _, store, responsibility = setup_gate
    enable(store)
    responsibility.require_for_approval.side_effect = ResponsibilityIncomplete(
        SimpleNamespace(blocking_reasons=("owner_contact_required",)))
    assert gate.on_registered(request).status == "PENDING_APPROVAL"
    registry.update_status.assert_not_called()
    assert store.list_decisions("record") == []
    assert store.get_approval_block("record").reason == "responsibility_incomplete"


def test_reviewer_decision_during_contact_check_is_preserved(setup_gate):
    gate, request, registry, record, store, responsibility = setup_gate
    enable(store)
    responsibility.require_for_approval.side_effect = lambda _: setattr(
        record, "status", RecordStatus.REJECTED)
    assert gate.on_registered(request).decision is GovernanceDecision.REJECTED
    registry.update_status.assert_not_called()


@pytest.mark.parametrize("write_applied", [False, True])
def test_ambiguous_approval_keeps_audit_and_is_never_retried(setup_gate, write_applied):
    gate, request, registry, record, store, _ = setup_gate
    enable(store)

    def lose_response(*_args, **_kwargs):
        if write_applied:
            record.status = RecordStatus.APPROVED
        raise TimeoutError("response lost")

    registry.update_status.side_effect = lose_response
    outcome = gate.on_registered(request)
    assert outcome.decision is GovernanceDecision.PENDING_REVIEW
    assert outcome.status == ""
    assert len(store.list_decisions("record")) == 1
    assert store.get_approval_block("record").reason == "status_transition_failed"
    outcome = gate.on_registered(request)
    assert outcome.status == ("APPROVED" if write_applied else "PENDING_APPROVAL")
    registry.update_status.assert_called_once()


def test_missing_approval_readback_is_unconfirmed(setup_gate):
    gate, request, registry, _, store, _ = setup_gate
    enable(store)
    registry.update_status.side_effect = lambda *_args, **_kwargs: RecordStatus.APPROVED
    assert gate.on_registered(request).status == ""
    gate.on_registered(request)
    registry.update_status.assert_called_once()


def test_failed_audit_never_writes_approval(setup_gate):
    gate, request, registry, _, store, _ = setup_gate
    enable(store)
    store.reserve_auto_approval = Mock(side_effect=TimeoutError("audit unavailable"))
    assert gate.on_registered(request).status == ""
    registry.update_status.assert_not_called()


def test_failed_block_storage_cannot_turn_unknown_into_approval(setup_gate):
    gate, request, registry, _, store, _ = setup_gate
    enable(store)
    registry.update_status.side_effect = TimeoutError("response lost")
    store.put_approval_block = Mock(side_effect=TimeoutError("block storage unavailable"))
    assert gate.on_registered(request).status == ""
    gate.on_registered(request)
    registry.update_status.assert_called_once()


def test_local_reservation_is_once_and_survives_reload(tmp_path):
    path = tmp_path / "gov.json"
    store = GovStore(path)
    intent = DecisionRecord("2026-11-17", "system:mcp-registration-auto-approval", "APPROVE")
    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sum(pool.map(lambda _: store.reserve_auto_approval("r", intent), range(8))) == 1
    assert not GovStore(path).reserve_auto_approval("r", intent)
    assert len(store.list_decisions("r")) == 1


@mock_aws
def test_dynamo_reservation_is_conditional_and_audited():
    table = boto3.resource("dynamodb", region_name="us-east-1").create_table(
        TableName="gov",
        KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"},
                   {"AttributeName": "SK", "KeyType": "RANGE"}],
        AttributeDefinitions=[{"AttributeName": key, "AttributeType": "S"} for key in ("PK", "SK")],
        BillingMode="PAY_PER_REQUEST",
    )
    first = DynamoGovStore(table_name="gov", region="us-east-1", client=table)
    second = DynamoGovStore(table_name="gov", region="us-east-1", client=table)
    intent = DecisionRecord("2026-11-17", "system:mcp-registration-auto-approval", "APPROVE")
    assert first.reserve_auto_approval("r", intent)
    assert not second.reserve_auto_approval("r", intent)
    assert second.list_decisions("r") == [intent]
    assert not second.get_settings().auto_approve_mcp_registration
    enable(first)
    assert second.get_settings().auto_approve_mcp_registration
