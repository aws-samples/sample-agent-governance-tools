"""Admin deployment metadata and tool reconciliation, without metric aggregation."""
from typing import Any
from fastapi import APIRouter, Depends, HTTPException, Request
from ...shared.deps import get_deploy_service, get_registry, get_registry_id
from ..catalog.registry.models import RecordNotFound
from ..identity.context import current_principal
from .schemas import Reconciliation

router = APIRouter(tags=["monitoring"])
def _require_monitoring_admin(request: Request):
    if not current_principal(request).is_admin:
        raise HTTPException(403, "Admin access required")

def _value(value: Any) -> str:
    return value.value if hasattr(value, "value") else str(value or "")

def _reconciliation(record, job) -> Reconciliation:
    expected = record.declared_tool_names
    if job is None:
        return Reconciliation(
            expected=list(expected) if expected is not None else None,
            observed=None,
            verdict="unknown",
            expected_source="deployment_ledger",
            observed_source="runtime_selfcheck",
            reason="verify_missing",
        )
    expected_source = "deployment_ledger"
    observed_source = job.observed_source
    observed = job.observed_tools
    reason = job.reason
    verdict = "unknown"
    if expected is None:
        reason = "declaration_unresolvable"
    elif job.source_version != record.version:
        reason = "deployment_version_mismatch"
    elif expected_source == observed_source:
        reason = "self_validation"
    elif reason is None and observed is not None:
        recomputed = "coherent" if tuple(expected) == tuple(observed) else "diverged"
        if job.verify_verdict != recomputed:
            reason = "verdict_conflict"
        else:
            verdict = recomputed
    return Reconciliation(
        expected=list(expected) if expected is not None else None,
        observed=list(observed) if observed is not None else None,
        verdict=verdict,
        reason=reason,
        expected_source=expected_source,
        observed_source=observed_source,
    )


def _agent(record, job):
    return {"record_id": record.record_id, "name": record.name, "version": record.version,
            "registry_status": _value(record.status),
            "owner": getattr(record, "owner_user", "") or "",
            "deployment": {"phase": _value(job.phase) if job else None,
                           "updated_at": getattr(job, "updated_at", None) if job else None},
            "reconciliation": _reconciliation(record, job).model_dump()}

@router.get("/api/admin/agents/monitoring", dependencies=[Depends(_require_monitoring_admin)])
def list_agent_monitoring():
    page = get_registry().list_agent_monitoring_records(get_registry_id())
    records = list(page.records)
    jobs = get_deploy_service().batch_agent_monitoring_jobs([r.record_id for r in records])
    return {"agents": [_agent(r, jobs.get(r.record_id)) for r in records],
            "observed_population": page.observed_population, "truncated": page.truncated}

@router.get("/api/admin/agents/{record_id}/monitoring", dependencies=[Depends(_require_monitoring_admin)])
def get_agent_monitoring(record_id: str):
    try:
        record = get_registry().get_agent_monitoring_record(get_registry_id(), record_id)
    except RecordNotFound:
        raise HTTPException(404, "Agent not found")
    return _agent(record, get_deploy_service().get_agent_monitoring_job(record_id))

@router.get(
    "/api/admin/monitoring/retention-policy",
    dependencies=[Depends(_require_monitoring_admin)],
)
def retention_policy() -> dict:
    """원본 telemetry 보존 경계 — 화면의 '원본 보기' 활성 여부 판단에 써요(MO-14).

    보존 상수는 `retention.py` 단일 출처예요. 공개 구성은 장기 archive를 제공하지 않아요.
    """
    from .retention import (
        RAW_TELEMETRY_RETENTION_DAYS,
        raw_telemetry_availability,
    )

    return {
        "raw_telemetry_retention_days": RAW_TELEMETRY_RETENTION_DAYS,
        "archive_supported": False,
        "policy": {
            "boundary": "observed_at_plus_retention",
            "before_boundary": "cloudwatch_retention_window",
            "at_or_after_boundary": "outside_retention_window",
        },
        # Time alone is not evidence that CloudWatch retained the logs.
        "observed_availability": raw_telemetry_availability(),
    }
