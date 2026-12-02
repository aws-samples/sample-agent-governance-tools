"""Two workers cannot interleave manual rejection with automatic approval."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import boto3
from moto import mock_aws

from agora.domains.catalog.registry.models import RecordStatus
from agora.domains.governance.decisions import apply_audited_decision
from agora.domains.governance.dynamo_store import DynamoGovStore
from agora.domains.governance.models import DecisionRecord
from agora.domains.governance.store import GovStore


def make_environment():
    state = {"status": RecordStatus.PENDING_APPROVAL}
    registry = Mock()
    registry.get_record.side_effect = lambda *_: SimpleNamespace(status=state["status"])
    registry.update_status.side_effect = lambda _reg, _rid, status, **_: state.update(status=status)
    return state, registry, GovStore()


def decide(registry, store, decision, *, automatic=False):
    return apply_audited_decision(
        registry=registry, registry_id="r", record_id="record",
        record=registry.get_record("r", "record"), store=store,
        decision=DecisionRecord("2026-11-17", "system:auto" if automatic else "reviewer",
                                decision, reason="fixture"),
        responsibility=Mock(), automatic=automatic,
    )


@pytest.mark.parametrize("first_automatic", [True, False])
def test_manual_and_automatic_decisions_are_serialized(first_automatic):
    state, registry, store = make_environment()
    entered, finish = Event(), Event()
    first = "APPROVE" if first_automatic else "REJECT"
    second = "REJECT" if first_automatic else "APPROVE"
    target = RecordStatus.APPROVED if first_automatic else RecordStatus.REJECTED

    def paused_update(_reg, _rid, status, **_):
        if status is target:
            entered.set()
            assert finish.wait(3), "Test did not release the first worker"
        state["status"] = status

    registry.update_status.side_effect = paused_update
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(decide, registry, store, first, automatic=first_automatic)
        try:
            assert entered.wait(3)
            with pytest.raises(RuntimeError, match="decision is in progress"):
                decide(registry, store, second, automatic=not first_automatic)
        finally:
            finish.set()
        assert pending.result(timeout=3)
    assert state["status"] is target
    registry.update_status.assert_called_once()
    assert len(store.list_decisions("record")) == 1
    assert store.get_decision_claim("record") is None
    if first_automatic:
        assert decide(registry, store, "REJECT")
        assert state["status"] is RecordStatus.REJECTED


def test_unknown_write_holds_claim_until_explicit_retry_observes_target():
    state, registry, store = make_environment()

    def lost_response(*_args, **_kwargs):
        raise TimeoutError("response lost")

    registry.update_status.side_effect = lost_response
    with pytest.raises(RuntimeError):
        decide(registry, store, "APPROVE")
    assert store.get_decision_claim("record")["state"] == "unconfirmed"
    with pytest.raises(RuntimeError, match="remains unconfirmed"):
        decide(registry, store, "REJECT")
    registry.update_status.assert_called_once()
    # A later observation confirms the original operation; retry never replays it.
    state["status"] = RecordStatus.APPROVED
    assert decide(registry, store, "APPROVE")
    registry.update_status.assert_called_once()
    assert len(store.list_decisions("record")) == 1
    assert store.get_decision_claim("record") is None


def test_distinct_decision_after_reconciliation_reads_latest_state():
    state, registry, store = make_environment()
    store.claim_decision("record", {
        "token": "previous", "target": "APPROVED", "state": "unconfirmed",
    })
    state["status"] = RecordStatus.APPROVED
    assert decide(registry, store, "REJECT")
    assert state["status"] is RecordStatus.REJECTED
    registry.update_status.assert_called_once()
    assert store.get_decision_claim("record") is None


def test_in_progress_is_never_stolen_even_if_target_already_visible():
    state, registry, store = make_environment()
    store.claim_decision("record", {
        "token": "still-running", "target": "APPROVED", "state": "in_progress",
        "created_at": "2000-01-01",
    })
    state["status"] = RecordStatus.APPROVED
    with pytest.raises(RuntimeError, match="operator-verified recovery"):
        decide(registry, store, "REJECT")
    registry.update_status.assert_not_called()
    assert store.get_decision_claim("record")["token"] == "still-running"


def test_duplicate_auto_intent_releases_its_decision_claim():
    _state, registry, store = make_environment()
    store.reserve_auto_approval("record", DecisionRecord("old", "system:auto", "APPROVE"))
    assert not decide(registry, store, "APPROVE", automatic=True)
    assert store.get_decision_claim("record") is None
    registry.update_status.assert_not_called()


def test_pre_write_failure_releases_claim():
    _state, registry, store = make_environment()
    store.add_decision = Mock(side_effect=RuntimeError("audit unavailable"))
    with pytest.raises(RuntimeError):
        decide(registry, store, "APPROVE")
    assert store.get_decision_claim("record") is None
    registry.update_status.assert_not_called()


def test_cancellation_during_write_retains_uncertain_claim():
    _state, registry, store = make_environment()
    registry.update_status.side_effect = KeyboardInterrupt()
    with pytest.raises(KeyboardInterrupt):
        decide(registry, store, "APPROVE")
    assert store.get_decision_claim("record")["state"] == "unconfirmed"


def test_uncertain_claim_survives_local_restart(tmp_path):
    path = tmp_path / "gov.json"
    first = GovStore(path)
    claim = {"token": "first", "target": "REJECTED", "state": "in_progress"}
    assert first.claim_decision("record", claim)
    assert first.mark_decision_unconfirmed("record", "first")
    second = GovStore(path)
    assert second.get_decision_claim("record")["state"] == "unconfirmed"
    assert not second.claim_decision("record", {**claim, "token": "second"})
    assert not second.release_decision_claim("record", "second")
    assert second.release_decision_claim("record", "first")
    assert GovStore(path).get_decision_claim("record") is None


@mock_aws
def test_dynamo_claims_serialize_independent_workers_and_recover_without_replay():
    table = boto3.resource("dynamodb", region_name="us-east-1").create_table(
        TableName="gov",
        KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"},
                   {"AttributeName": "SK", "KeyType": "RANGE"}],
        AttributeDefinitions=[{"AttributeName": k, "AttributeType": "S"} for k in ("PK", "SK")],
        BillingMode="PAY_PER_REQUEST",
    )
    first = DynamoGovStore(table_name="gov", region="us-east-1", client=table)
    second = DynamoGovStore(table_name="gov", region="us-east-1", client=table)
    claim = {"token": "first", "target": "APPROVED", "state": "in_progress"}
    assert first.claim_decision("record", claim)
    assert not second.claim_decision("record", {**claim, "token": "second"})
    assert not second.mark_decision_unconfirmed("record", "second")
    assert not second.release_decision_claim("record", "second")
    assert first.mark_decision_unconfirmed("record", "first")
    state, registry, _ = make_environment()
    with pytest.raises(RuntimeError, match="remains unconfirmed"):
        decide(registry, second, "APPROVE")
    state["status"] = RecordStatus.APPROVED
    assert decide(registry, second, "APPROVE")
    registry.update_status.assert_not_called()
    assert first.get_decision_claim("record") is None
