"""Manual asset review. Registry status is the sole approval authority."""
from __future__ import annotations
import datetime as dt
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from ...shared import deps
from ...shared.responsibility import ResponsibilityIncomplete
from ..catalog.registry.models import RecordNotFound, RecordStatus
from .authz import CONSOLE_ROLES, require_role
from . import approval_block
from .decisions import (
    DecisionInProgress, DecisionUnconfirmed, _hide_sibling_versions, apply_audited_decision,
    decision_target,
)
from .models import DecisionRecord
from .overlap_review import overlap_view
from .owner_labels import registrant_labels

router = APIRouter(tags=["governance-queue"], dependencies=[Depends(require_role(*CONSOLE_ROLES))])

class DecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(default="", max_length=4000)

def value(item):
    return item.value if hasattr(item, "value") else str(item or "")

def asset_view(record):
    return {
        "record_id": record.record_id, "name": record.name,
        "descriptor_type": value(record.descriptor_type), "status": value(record.status),
        "version": record.version, "description": getattr(record, "description", "") or "",
        "owner_user": getattr(record, "owner_user", "") or "",
        "owner_team": getattr(record, "owner_team", "") or "",
        "updated_at": getattr(record, "updated_at", "") or "",
        "registered_at": getattr(record, "registered_at", "") or "",
    }

@router.get("/api/governance/queue")
def list_queue():
    records = deps.get_registry().list_records(deps.get_registry_id(), max_results=1000)
    labels = registrant_labels(records, deps.get_cognito_user_directory)
    return {"items": sorted([{**asset_view(r), **labels[str(getattr(r, "owner_user", "") or "")]} for r in records], key=lambda r: r["updated_at"], reverse=True),
            "review_mode": "manual", "limit": 1000, "possibly_truncated": len(records) >= 1000}

@router.get("/api/governance/queue/{record_id}")
def get_review(record_id: str):
    try:
        record = deps.get_registry().get_record(deps.get_registry_id(), record_id)
    except RecordNotFound:
        raise HTTPException(404, "Asset not found")
    return {"asset": asset_view(record), "review_mode": "manual",
            "overlap": overlap_view(record_id),
            "decisions": [r.__dict__ for r in deps.get_gov_store().list_decisions(record_id)]}

@router.post("/api/governance/queue/{record_id}/approve")
def approve(record_id: str, body: DecisionRequest, request: Request):
    return _decide(record_id, "APPROVE", body.model_dump(), request)

@router.post("/api/governance/queue/{record_id}/reject")
def reject(record_id: str, body: DecisionRequest, request: Request):
    return _decide(record_id, "REJECT", body.model_dump(), request)

def _decide(record_id: str, decision: str, body: dict, request: Request):
    reason = body.get("reason", "").strip()
    if decision == "REJECT" and not reason:
        raise HTTPException(422, "A rejection reason is required")
    registry, reg_id = deps.get_registry(), deps.get_registry_id()
    try:
        record = registry.get_record(reg_id, record_id)
    except RecordNotFound:
        raise HTTPException(404, "Asset not found")
    target = decision_target(decision)
    store = deps.get_gov_store()
    intent = DecisionRecord(
        ts=dt.datetime.now(dt.timezone.utc).isoformat(),
        principal=deps.get_current_principal(request).principal_id,
        decision=decision, reason=reason, override=False,
    )
    try:
        apply_audited_decision(
            registry=registry, registry_id=reg_id, record_id=record_id, record=record,
            store=store, decision=intent,
            responsibility=deps.get_asset_responsibility_port() if decision == "APPROVE" else None,
        )
    except ResponsibilityIncomplete as exc:
        raise HTTPException(422, {"message": "Responsibility contacts are required",
                                  "blocking_reasons": list(exc.status.blocking_reasons)})
    except DecisionInProgress as exc:
        raise HTTPException(409, {
            "code": "registry_decision_in_progress", "message": str(exc),
            "record_id": record_id, "expected_status": exc.expected_status,
            "recovery_required": True,
        }) from exc
    except DecisionUnconfirmed as exc:
        # Intent is retained; an ambiguous remote write is never retried or called a success.
        raise HTTPException(502, {"code": "registry_decision_unconfirmed",
            "message": str(exc), "record_id": record_id,
            "expected_status": exc.expected_status, "observed_status": exc.observed_status,
            "recovery_required": exc.recovery_required}) from exc
    if target is RecordStatus.APPROVED:
        approval_block.clear(record_id, store=store)
        _hide_sibling_versions(record_id)
    return {"record_id": record_id, "decision": decision, "override": False, "reason": reason}
