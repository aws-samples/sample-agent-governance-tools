"""Read-only catalog counts; registry state owns registered asset lifecycle."""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request

from ...shared.deps import (
    get_current_principal, get_deploy_service, get_registry, get_registry_id, get_request_log,
)
from .registry.models import DescriptorType, RecordStatus, RegistryRecord
from .requests.models import (
    PUBLICATION_ASSET_TYPES, PublishRequest, RequestKind, RequestStatus, status_from_phase,
)
from .schemas import AssetStatusCount, CatalogSummary

router = APIRouter(tags=["catalog"])
_log = logging.getLogger(__name__)

_ASSET_TYPES = {
    DescriptorType.MCP: "MCP",
    DescriptorType.SKILL: "Skill",
    DescriptorType.AGENT: "Agent",
}
_REVIEW_STATUSES = {RecordStatus.DRAFT, RecordStatus.PENDING_APPROVAL}
_REQUESTED_STATUSES = {
    RecordStatus.CREATING, RecordStatus.DRAFT,
    RecordStatus.PENDING_APPROVAL, RecordStatus.UPDATING,
}
_ACTIVE_REQUESTS = {RequestStatus.PENDING, RequestStatus.RUNNING}


def _unregistered_publications() -> tuple[dict[str, int], int]:
    """Exclude all linked history, including links to absent/deleted records.

    Legacy deployment logs omit the record id for both initial and redeploy jobs.
    Only the runtime's read-only job accessor can distinguish those cases. Never
    poll a job or sync its log to render a count.
    """
    groups: dict[tuple[str, str], list[PublishRequest]] = defaultdict(list)
    for request in get_request_log().list_publications():
        if request.kind in PUBLICATION_ASSET_TYPES:
            key = ("job", request.job_id) if request.job_id else ("request", request.request_id)
            groups[key].append(request)
    counts = dict.fromkeys(_ASSET_TYPES.values(), 0)
    unresolved = 0
    active = []
    for requests in groups.values():
        # A linked/terminal observation supersedes any stale unlinked active row
        # for the same job. Current Registry state was already counted once.
        if any(r.record_id for r in requests):
            continue
        ambiguous = RequestStatus.READBACK_REQUIRED
        if any(r.status not in _ACTIVE_REQUESTS | {ambiguous} for r in requests):
            continue
        if any(r.status is ambiguous for r in requests):
            unresolved += 1
            continue
        request = requests[0]
        if any(r.kind != request.kind or r.principal != request.principal for r in requests):
            raise ValueError("Conflicting publication identities")
        if request.kind in {RequestKind.DEPLOY_MCP, RequestKind.DEPLOY_AGENT}:
            if not request.job_id:
                raise ValueError("Unlinked deployment request has no job")
        active.append(request)
    job_ids = [
        r.job_id for r in active
        if r.kind in {RequestKind.DEPLOY_MCP, RequestKind.DEPLOY_AGENT}
    ]
    jobs = {}
    if job_ids:
        service = get_deploy_service()
        batch = getattr(service, "get_deployments", None)
        jobs = batch(job_ids) if callable(batch) else {
            job_id: service.get_deployment(job_id) for job_id in job_ids
        }
    for request in active:
        asset_type = PUBLICATION_ASSET_TYPES[request.kind]
        if request.kind in {RequestKind.DEPLOY_MCP, RequestKind.DEPLOY_AGENT}:
            job = jobs[request.job_id]
            if job is None:
                # A successful GetItem observed a missing job. Retain this
                # incomplete request separately; it is neither a new asset nor
                # evidence that the independently observed Registry is absent.
                unresolved += 1
                continue
            if (
                job.job_id != request.job_id
                or job.principal != request.principal
                or job.asset_type != asset_type.lower()
            ):
                raise ValueError("Publication job identity unobserved")
            if job.record_id or job.is_redeploy:
                continue
            status = status_from_phase(job.phase)
            if status is RequestStatus.FAILED:
                continue
            if status is RequestStatus.SUCCEEDED:
                raise ValueError("Completed publication has no registry identity")
        counts[asset_type] += 1
    return counts, unresolved


@router.get("/api/admin/catalog-summary", response_model=CatalogSummary)
def catalog_summary(request: Request) -> CatalogSummary:
    """Review count covers all queue asset types; the status graph covers three."""
    if "admin" not in get_current_principal(request).roles:
        raise HTTPException(403, "Admin role required")
    try:
        registry_id = get_registry_id()
        rows = get_registry().list_records(
            registry_id, statuses=tuple(RecordStatus), max_results=None,
        )
        records: dict[str, RegistryRecord] = {}
        for record in rows:
            if (
                not isinstance(record, RegistryRecord)
                or not isinstance(record.record_id, str) or not record.record_id
                or record.registry_id != registry_id
                or not isinstance(record.status, RecordStatus)
                or not isinstance(record.descriptor_type, DescriptorType)
            ):
                raise ValueError("Malformed registry record")
            previous = records.get(record.record_id)
            if previous is not None and (
                previous.status != record.status
                or previous.descriptor_type != record.descriptor_type
            ):
                raise ValueError("Conflicting registry observations")
            records[record.record_id] = record
        counts = {
            asset_type: AssetStatusCount(asset_type=asset_type, requested=0, published=0)
            for asset_type in _ASSET_TYPES.values()
        }
        pending_review = 0
        for record in records.values():
            pending_review += record.status in _REVIEW_STATUSES
            asset_type = _ASSET_TYPES.get(record.descriptor_type)
            if asset_type is not None:
                counts[asset_type].requested += record.status in _REQUESTED_STATUSES
                counts[asset_type].published += record.status is RecordStatus.APPROVED
        unregistered, unresolved = _unregistered_publications()
        for asset_type, count in unregistered.items():
            counts[asset_type].requested += count
    except Exception as exc:
        _log.warning("Catalog summary unavailable: %s", type(exc).__name__)
        raise HTTPException(503, "Catalog summary unavailable") from exc
    return CatalogSummary(
        pending_review=pending_review, asset_status=list(counts.values()),
        unresolved_requests=unresolved,
        observed_at=datetime.now(timezone.utc),
    )
