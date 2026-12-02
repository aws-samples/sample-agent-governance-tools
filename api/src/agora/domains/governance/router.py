"""거버넌스 도메인 라우터 — 승인 워크플로우.

오너: 거버넌스 도메인. 자산 상태 전이(APPROVED/REJECTED/DEPRECATED)는 거버넌스의
배포 게이트예요. 카탈로그 SoT는 shared.deps 접근자로만 접근해요.

"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from ...shared.deps import get_current_principal
from ..catalog.schemas import StatusUpdateRequest
from .categories_router import router as _categories_router
from .console_router import router as _console_router
from .inventory_router import router as _inventory_router
from .queue_router import _decide, router as _queue_router

router = APIRouter(tags=["governance"])


@router.patch("/api/assets/{record_id}/status")
def update_asset_status(
    record_id: str,
    req: StatusUpdateRequest,
    request: Request,
):
    """Admin이 자산 상태를 변경해요 (APPROVED/REJECTED/DEPRECATED)."""
    if not get_current_principal(request).is_admin:
        raise HTTPException(403, "자산 상태 변경은 admin 전용이에요.")
    decision = {
        "APPROVED": "APPROVE", "REJECTED": "REJECT", "DEPRECATED": "DEPRECATE",
    }.get(req.status)
    if decision is None:
        raise HTTPException(400, f"Invalid status: {req.status}")
    # Preserve the legacy response, but use the same actor, contacts, audit,
    # durable decision claim and confirmed readback as the approval queue.
    _decide(record_id, decision, {"reason": req.reason}, request)
    return {"record_id": record_id, "status": req.status, "message": "상태가 변경됐어요."}

router.include_router(_console_router)
router.include_router(_queue_router)
router.include_router(_inventory_router)
router.include_router(_categories_router)
