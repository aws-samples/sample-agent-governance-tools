"""Project manual Registry decisions and independent duplicate-review metadata."""
from __future__ import annotations

from ...shared.trust import (
    RECORD_NOT_PROVIDED,
    OverlapState,
    ScanState,
    TrustSummary,
)




def _enum_value(v) -> str:
    return v.value if hasattr(v, "value") else str(v)


class GovernanceTrustAdapter:
    def __init__(self, store, registry, registry_id) -> None:
        self._store = store
        self._registry = registry
        self._registry_id = registry_id

    def _get_record(self, record_id: str):
        # 조회 실패(RecordNotFound 등)는 안전 폴백 — trust 요약은 읽기라 절대 예외로 안 깨요.
        try:
            return self._registry.get_record(self._registry_id, record_id)
        except Exception:
            return None

    def summarize(
        self,
        record_id: str,
        *,
        record: object | None = RECORD_NOT_PROVIDED,
    ) -> TrustSummary:
        rec = self._get_record(record_id) if record is RECORD_NOT_PROVIDED else record
        tier = ""
        scan_state, risk = ScanState.REMOVED, None
        verdict = {"APPROVED": "approved", "REJECTED": "rejected",
                   "DEPRECATED": "deprecated"}.get(_enum_value(getattr(rec, "status", "")), "pending")
        overlap_state, overlap_count, overlap_band = self._overlap_axis(record_id)
        return TrustSummary(
            record_id, tier, scan_state, risk, verdict,
            overlap_state=overlap_state, overlap_count=overlap_count,
            overlap_band=overlap_band,
            approval_block=None,
        )


    def _overlap_axis(self, record_id):
        """(overlap_state, count, top_band). GovStore가 overlap을 모르면 미검토로 degrade해요."""
        getter = getattr(self._store, "latest_overlap", None)
        if getter is None:
            return OverlapState.NOT_REVIEWED, 0, None
        try:
            overlap = getter(record_id)
        except Exception:
            return OverlapState.NOT_REVIEWED, 0, None
        if overlap is None:
            return OverlapState.NOT_REVIEWED, 0, None
        if overlap.status == "failed":
            return OverlapState.FAILED, 0, None
        if overlap.status != "done":
            return OverlapState.REVIEWING, 0, None
        count = len(overlap.candidates or [])
        band = overlap.top_band if count else None
        return OverlapState.REVIEWED, count, band
