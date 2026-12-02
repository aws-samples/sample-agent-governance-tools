"""Run duplicate checks after durable registration. Approval remains manual."""
from __future__ import annotations


def run_post_registration(record_id: str, *, for_version: str = "") -> dict:
    from .overlap_review import maybe_overlap_review
    return {"overlap_reviewed": _safely(maybe_overlap_review, record_id, for_version, "중복검토")}


def _safely(processor, record_id: str, for_version: str, label: str) -> bool:
    """후처리 하나를 실행하고 예외를 삼켜요. 실패는 False."""
    import logging

    try:
        return processor(record_id, for_version=for_version)
    except Exception:
        logging.getLogger(__name__).warning(
            "등록 후처리(%s)가 실패했어요 — 등록은 유지하고 다음 순회가 재시도해요.",
            label, extra={"record_id": record_id}, exc_info=True)
        return False
