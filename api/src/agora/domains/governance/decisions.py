"""Audited approval decisions serialized across application workers."""
import logging
from dataclasses import asdict
from uuid import uuid4

from ..catalog.registry.models import RecordStatus
from ...shared.responsibility import ResponsibilityIncomplete

_log = logging.getLogger(__name__)


class DecisionUnconfirmed(RuntimeError):
    """The Registry write may have happened. Do not retry automatically."""

    def __init__(self, message="Registry decision could not be confirmed", *,
                 expected_status="", observed_status="", recovery_required=False):
        super().__init__(message)
        self.expected_status = expected_status
        self.observed_status = observed_status
        self.recovery_required = recovery_required


class DecisionInProgress(DecisionUnconfirmed):
    """Another worker owns the record; time alone never permits taking its claim."""


def decision_target(decision: str) -> RecordStatus:
    """Only reviewer decisions may enter the audited status-write contract."""
    return {
        "APPROVE": RecordStatus.APPROVED,
        "REJECT": RecordStatus.REJECTED,
        "DEPRECATE": RecordStatus.DEPRECATED,
    }[decision]


def _claim_decision(store, registry, registry_id, record_id, target, decision):
    claim = {"token": uuid4().hex, "target": target.value, "state": "in_progress",
             "intent": asdict(decision)}
    for _ in range(2):
        if store.claim_decision(record_id, claim):
            return claim["token"]
        previous = store.get_decision_claim(record_id)
        if previous is None:
            continue  # The preceding worker finished; acquiring a fresh claim is safe.
        if previous["state"] != "unconfirmed":
            raise DecisionInProgress(
                "Registry decision is in progress. Retry after it completes. "
                "A crashed worker requires operator-verified recovery.",
                expected_status=previous["target"], recovery_required=True)
        observed = registry.get_record(registry_id, record_id).status
        if observed.value != previous["target"]:
            raise DecisionUnconfirmed(
                "The previous Registry decision remains unconfirmed. "
                "Its intended status has not been observed; no mutation was retried.",
                expected_status=previous["target"], observed_status=observed.value,
                recovery_required=True)
        if not store.release_decision_claim(record_id, previous["token"]):
            raise DecisionInProgress(
                "Registry decision recovery changed concurrently. Refresh before retrying.",
                recovery_required=True)
        if target.value == previous["target"]:
            return None  # Explicit retry confirms original intent, without replay or extra audit.
        # A distinct new reviewer decision acquires its own claim and rereads the record.
    raise DecisionInProgress("Registry decision is in progress. Refresh before retrying.",
                             recovery_required=True)


def _retain_unconfirmed(store, record_id, token):
    try:
        if not store.mark_decision_unconfirmed(record_id, token):
            _log.warning("decision claim ownership changed: record_id=%s", record_id)
    except Exception:
        # No expiry or deletion. Failed state persistence requires operator investigation.
        _log.exception("could not mark decision claim unconfirmed: record_id=%s", record_id)


def apply_audited_decision(
    *, registry, registry_id, record_id, record, store, decision, responsibility,
    automatic=False, approval_setting=None,
) -> bool:
    """Serialize status read, contacts, audit, mutation and confirmed readback for all decisions."""
    target = decision_target(decision.decision)
    try:
        token = _claim_decision(store, registry, registry_id, record_id, target, decision)
    except DecisionUnconfirmed:
        raise
    except Exception as exc:
        raise DecisionUnconfirmed(expected_status=target.value, recovery_required=True) from exc
    if token is None:
        return True
    mutation_started = False
    mutation_confirmed = False
    retain_claim = False
    try:
        record = registry.get_record(registry_id, record_id)
        if record.status is target:
            return True
        if automatic and record.status is not RecordStatus.PENDING_APPROVAL:
            return False
        if target is RecordStatus.APPROVED:
            responsibility.require_for_approval(record_id)
        if automatic:
            current = registry.get_record(registry_id, record_id)
            if current.status is not RecordStatus.PENDING_APPROVAL:
                return False
            reservation_args = {"approval_setting": approval_setting} if approval_setting else {}
            if not store.reserve_auto_approval(record_id, decision, **reservation_args):
                return False
        else:
            store.add_decision(record_id, decision)
        if record.status is RecordStatus.DRAFT and target is not RecordStatus.DEPRECATED:
            mutation_started = True
            registry.submit_for_approval(registry_id, record_id)
        mutation_started = True
        registry.update_status(registry_id, record_id, target,
                               reason=decision.reason or f"reviewer {decision.decision}")
        observed = registry.get_record(registry_id, record_id).status
        if observed is not target:
            raise DecisionUnconfirmed(expected_status=target.value,
                                      observed_status=observed.value, recovery_required=True)
        mutation_confirmed = True
        return True
    except ResponsibilityIncomplete:
        raise
    except Exception as exc:
        if mutation_started:
            retain_claim = True
            _retain_unconfirmed(store, record_id, token)
        if isinstance(exc, DecisionUnconfirmed):
            raise
        raise DecisionUnconfirmed(expected_status=target.value,
                                  recovery_required=retain_claim) from exc
    finally:
        if mutation_started and not mutation_confirmed and not retain_claim:
            # Cancellation/SystemExit can skip Exception handling while an upstream write
            # is in flight. A hard process crash leaves the durable in_progress claim.
            retain_claim = True
            _retain_unconfirmed(store, record_id, token)
        if not retain_claim:
            try:
                if not store.release_decision_claim(record_id, token):
                    raise RuntimeError("Decision claim ownership changed")
            except Exception as exc:
                _retain_unconfirmed(store, record_id, token)
                raise DecisionUnconfirmed(expected_status=target.value,
                                          recovery_required=True) from exc


def _hide_sibling_versions(record_id: str) -> None:
    """record_id가 APPROVED됐을 때 같은 소스 자산의 다른 버전을 숨겨요(catalog 공백 방지).

    auto(sync)·수동(_decide) 승인 양쪽에서 재사용해요. best-effort — 조회/전이 실패는 흡수.
    """
    from ...shared.deps import get_registry, get_registry_id

    registry, reg_id = get_registry(), get_registry_id()
    try:
        approved = registry.get_record(reg_id, record_id)
        asset_id = _source_asset_id_of(approved)
        if not asset_id:
            return
        for sib in registry.find_by_source_asset_id(reg_id, asset_id):
            if sib.record_id != record_id and sib.search_visible:
                try:
                    registry.set_search_visible(reg_id, sib.record_id, False)
                except Exception:
                    pass
    except Exception:
        pass


def _source_asset_id_of(record) -> str:
    """RegistryRecord의 source_prefix(`{type}/{owner}/{name}/{version}/`)에서 `owner/name` 추출."""
    parts = [p for p in (record.source_prefix or "").split("/") if p]
    return f"{parts[1]}/{parts[2]}" if len(parts) >= 3 else ""


