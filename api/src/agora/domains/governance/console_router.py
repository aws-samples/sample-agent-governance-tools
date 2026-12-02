"""Manual review settings and duplicate checks."""
from __future__ import annotations
import datetime as dt
from fastapi import APIRouter, Depends, Request, HTTPException
from pydantic import BaseModel, ConfigDict, StrictBool, model_validator
from ...shared.deps import backend_mode, get_gov_store
from ..identity.context import current_principal
from .authz import ADMIN_ONLY, CONSOLE_ROLES, get_current_roles, require_role

router = APIRouter(tags=["governance-console"])

@router.get("/api/governance/me")
def whoami(request: Request):
    roles = get_current_roles(request)
    admin = "admin" in roles
    return {"principal": current_principal(request).principal_id, "roles": list(roles),
            "can": {"tools_write": False, "tier_write": False, "review": admin, "settings_write": admin},
            "mode": backend_mode()}

def settings_view(settings):
    return {"auto_overlap_review": settings.auto_overlap_review,
            "auto_approve_mcp_registration": settings.auto_approve_mcp_registration,
            "auto_approve_initializr_agents": settings.auto_approve_initializr_agents,
            "review_mode": (
                "mcp_and_initializr_auto" if settings.auto_approve_mcp_registration is True
                and settings.auto_approve_initializr_agents is True
                else "mcp_auto" if settings.auto_approve_mcp_registration is True
                else "initializr_auto" if settings.auto_approve_initializr_agents is True
                else "manual"),
            "updated_by": settings.updated_by, "updated_at": settings.updated_at}

class SettingsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    auto_overlap_review: StrictBool = False
    auto_approve_mcp_registration: StrictBool = False
    auto_approve_initializr_agents: StrictBool = True

    @model_validator(mode="after")
    def require_change(self):
        if not self.model_fields_set:
            raise ValueError("At least one setting is required")
        return self

@router.get("/api/governance/settings", dependencies=[Depends(require_role(*CONSOLE_ROLES))])
def get_settings():
    return settings_view(get_gov_store().get_settings())

@router.put("/api/governance/settings", dependencies=[Depends(require_role(*ADMIN_ONLY))])
def put_settings(body: SettingsRequest, request: Request):
    store = get_gov_store()
    updated = store.patch_settings({
        **body.model_dump(exclude_unset=True),
        "updated_by": current_principal(request).principal_id,
        "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    })
    return settings_view(updated)

@router.post("/api/governance/queue/{record_id}/overlap-review",
             dependencies=[Depends(require_role(*CONSOLE_ROLES))])
def run_overlap_review_now(record_id: str, request: Request):
    """중복검토를 즉시 수행해요(관리자 수동 트리거).

    스캔과 달리 동기예요 — Registry 읽기 + 순수 계산이라 수 초 안에 끝나고 백그라운드
    상태 전이를 폴링할 이유가 없어요. 자동 실행(등록 훅)과 같은 함수를 쓰므로 결과 형태도
    같아요.

    대상 레코드를 읽지 못하면 함수가 `status="failed"` 레코드를 남기고 그걸 그대로 돌려줘요
    (미검토와 구분되도록). 그 저장까지 실패한 경우만 None이라 404로 알려요.
    """
    from .overlap_review import overlap_view, run_overlap_review

    principal = current_principal(request).principal_id
    record = run_overlap_review(record_id, trigger="manual", principal=principal)
    if record is None:
        raise HTTPException(404, "중복검토 결과를 남기지 못했어요. 자산을 확인해 주세요.")
    return overlap_view(record_id)
