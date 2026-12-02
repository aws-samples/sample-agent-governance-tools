"""Run registration policy only after deployment completes and verification succeeds."""
from __future__ import annotations
import logging
_log = logging.getLogger(__name__)


def process_deploy_governance(job) -> bool:
    phase = getattr(job, "phase", None)
    if getattr(phase, "value", phase) != "READY":
        return False
    from .post_registration import run_post_registration
    _run_registration_hook(job)
    _seed_mcp_tool_drift(job)
    run_post_registration(job.record_id, for_version=(
        job.source_ref.version if getattr(job, "is_redeploy", False) else ""
    ))
    return False  # Callers must observe Registry status; deployment alone is not approval.


def _seed_mcp_tool_drift(job) -> None:
    """배포·재배포로 등재된 MCP 의 도구 드리프트 원장을 맞춰요 (LC-03, 트리거 ②).

    재배포는 `record_id`를 유지하지만 도구 목록은 바뀔 수 있어요. 원장은 이름 기반이라
    통째로 덮이지 않고 대조돼요 — 관리자가 남긴 상태가 재배포로 사라지지 않아요(IH-22).
    등록 hook 처럼 이 경로는 HTTP 응답이 없으니 실패를 예외로 올리지 않아요.
    """
    if getattr(job, "asset_type", "") != "mcp":
        return
    record_id = getattr(job, "record_id", "")
    if not record_id:
        return
    try:
        from ...shared.deps import get_mcp_drift_service

        get_mcp_drift_service().seed_from_record(record_id)
    except Exception:
        _log.warning(
            "MCP 도구 드리프트 원장 seed에 실패했어요(배포 경로).",
            extra={"record_id": record_id}, exc_info=True,
        )


def _run_registration_hook(job) -> None:
    """배포 등재 경로의 등록 hook. HTTP 응답이 없는 경로라 반려도 예외로 올리지 않아요.

    여기서 예외를 던지면 이미 만들어진 AWS 리소스를 남기고 배포 폴링만 깨져요. 반려는
    hook 구현이 Registry에 REJECTED로 남기므로 감사와 검토 큐에서 그대로 보여요.
    """
    from ...shared.deps import (
        get_mcp_reregistration_cleanup,
        get_registration_gate,
    )
    from ...shared.governance import RegistrationRequest, RegistrationTrigger

    if (
        getattr(job, "asset_type", "") == "mcp"
        and not getattr(job, "is_redeploy", False)
    ):
        # 정상 재등록의 승인 회수는 exact old record를 가진 purge가 소유해요.
        # 여기서는 legacy/race Target 충돌을 unknown으로 관측만 합니다.
        try:
            report = get_mcp_reregistration_cleanup().reconcile(
                job.record_id,
                actor=getattr(job, "principal", "") or "system",
            )
            if report.unknown:
                _log.warning(
                    "MCP re-registration approval cleanup is unknown; "
                    "replacement_record_id=%s coordinates=%s",
                    job.record_id,
                    report.unknown,
                )
        except Exception:  # noqa: BLE001 - cleanup never blocks registration.
            _log.exception(
                "MCP re-registration approval cleanup failed; "
                "replacement_record_id=%s actor=%s",
                job.record_id,
                getattr(job, "principal", "") or "system",
            )

    try:
        get_registration_gate().on_registered(RegistrationRequest(
            record_id=job.record_id,
            principal=getattr(job, "principal", "") or "system",
            trigger=RegistrationTrigger.DEPLOY_REGISTER,
            deployment_job_id=getattr(job, "job_id", ""),
        ))
    except Exception:
        # 다음 poll/poller 순회가 같은 멱등 hook을 재시도해요.
        return


