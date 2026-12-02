"""Submit new records; configured registration approval uses audited decisions.

Registry read/submission errors remain pending; they must never imply approval.
"""
from __future__ import annotations

import logging
import time
import datetime as dt

from ...shared.governance import (
    GovernanceDecision,
    RegistrationOutcome,
    RegistrationRequest,
)


_log = logging.getLogger(__name__)

# 등록 응답 안에서 끝나야 하므로 재시도는 짧게만 해요.
#
# **이 예산은 재시도 횟수의 상한이지 wall-clock 상한이 아니에요.** 명시적 sleep 합계는
# 0.3초이고, deadline은 "다음 시도를 시작할지"만 판단해요 — 이미 시작된 boto3 호출을
# 중단시키지는 못해요(botocore 내부 retry·socket timeout은 클라이언트 설정 소관). 그래서
# control plane이 매우 느리면 등록 응답도 그만큼 느려질 수 있어요. 진짜 wall-clock 상한이
# 필요하면 registry 클라이언트에 connect/read timeout을 설정해야 하고, 그건 이 게이트만의
# 결정이 아니라 공용 어댑터 계약이라 별도 작업으로 남겼어요.
_SUBMIT_ATTEMPTS = 3
_SUBMIT_BACKOFF_SECONDS = 0.05
_SUBMIT_DEADLINE_SECONDS = 5.0
_AUTO_APPROVAL_UNCONFIRMED = object()


class GovernanceRegistrationGate:
    """RegistryPort·GovStore만 통해 상태를 바꾸는 등록 게이트.

    Registry 테이블이나 DynamoDB를 직접 쓰지 않아요 — catalog 상태는 포트로만 바꾼다는
    협업 규칙(`docs/04-collaboration.md`)을 지켜요.
    """

    def __init__(
        self, registry, registry_id: str, store, *, responsibility=None, sleep=None, monotonic=None,
        deployment_lookup=None, source_store=None,
    ) -> None:
        self._registry = registry
        self._registry_id = registry_id
        self._store = store
        self._responsibility = responsibility
        self._deployment_lookup = deployment_lookup
        self._source_store = source_store
        # 테스트가 재시도 대기·deadline을 제어할 수 있게 주입 가능하게 둬요.
        self._sleep = sleep or time.sleep
        self._monotonic = monotonic or time.monotonic

    def on_registered(self, request: RegistrationRequest) -> RegistrationOutcome:
        from ..catalog.registry.models import RecordStatus

        record_id = (request.record_id or "").strip()
        if not record_id:
            # record_id 없이 판정할 방법이 없어요. 통과시키지 않고 검토로 넘겨요.
            return RegistrationOutcome(GovernanceDecision.PENDING_REVIEW)

        status, submitted = self._ensure_pending(record_id)
        if status is None:
            # 조회·전이 실패 — 상태를 확정하지 못했으니 승인으로 접지 않아요.
            return RegistrationOutcome(GovernanceDecision.PENDING_REVIEW)

        # Preserve existing human decisions on idempotent registration retries.
        final = status
        if submitted and status is RecordStatus.PENDING_APPROVAL:
            final = self._auto_approve_registration(request) or status
            if final is _AUTO_APPROVAL_UNCONFIRMED:
                return RegistrationOutcome(GovernanceDecision.PENDING_REVIEW)
        if final is RecordStatus.APPROVED:
            return RegistrationOutcome(GovernanceDecision.APPROVED, final.value)
        if final is RecordStatus.REJECTED:
            return RegistrationOutcome(GovernanceDecision.REJECTED, final.value)
        return RegistrationOutcome(GovernanceDecision.PENDING_REVIEW, final.value)

    # ── 내부 ──────────────────────────────────────────────────────────
    def _verified_initializr(self, request, record) -> bool:
        """Read server-owned job, immutable source and generation receipt; ignore origin labels alone."""
        from ...shared import deps
        from ...shared.governance import RegistrationTrigger
        from ...shared.initializr_provenance import source_digest

        if request.trigger is not RegistrationTrigger.DEPLOY_REGISTER or not request.deployment_job_id:
            return False
        lookup = self._deployment_lookup or deps.get_deploy_service().get_deployment
        job = lookup(request.deployment_job_id)
        if (job is None or job.asset_type != "agent" or job.phase.value != "READY"
                or job.record_id != record.record_id or job.principal != request.principal
                or job.principal != record.owner_user or job.source_ref.version != record.version
                or job.is_redeploy or job.meta.get("deployment_source") != "initializr"
                or not isinstance(job.verify_report, dict) or job.verify_report.get("ok") is not True):
            return False
        source_store = self._source_store or deps.get_source_store()
        manifest = source_store.get_manifest(job.source_ref.asset_id, job.source_ref.version)
        if not job.source_ref.manifest_sha256 or manifest.sha256 != job.source_ref.manifest_sha256:
            return False
        if not job.source_ref.manifest_version_id or manifest.version_id != job.source_ref.manifest_version_id:
            return False
        return self._store.has_initializr_source(job.principal, source_digest(manifest.entries))

    def _auto_approve_registration(self, request):
        """New eligible registrations only. Existing pending records require a reviewer."""
        from ...shared import deps
        from ...shared.responsibility import ResponsibilityIncomplete
        from ...shared.trust import ApprovalBlockReason
        from ..catalog.registry.models import DescriptorType, RecordStatus
        from . import approval_block
        from .decisions import apply_audited_decision, _hide_sibling_versions
        from .models import DecisionRecord

        record_id = request.record_id.strip()
        try:
            settings = self._store.get_settings()
            record = self._registry.get_record(self._registry_id, record_id)
            if record.descriptor_type is DescriptorType.MCP:
                if settings.auto_approve_mcp_registration is not True:
                    return None
                approval_kind = "mcp-registration"
                approval_setting = "auto_approve_mcp_registration"
            elif record.descriptor_type is DescriptorType.AGENT:
                if settings.auto_approve_initializr_agents is not True or not self._verified_initializr(request, record):
                    return None
                approval_kind = "initializr-agent"
                approval_setting = "auto_approve_initializr_agents"
            else:
                return None
            if record.status is not RecordStatus.PENDING_APPROVAL:
                return record.status
            intent = DecisionRecord(
                ts=dt.datetime.now(dt.timezone.utc).isoformat(),
                principal=f"system:{approval_kind}-auto-approval",
                decision="APPROVE",
                reason=(f"Automatic {approval_kind} approval; "
                        f"setting updated by {settings.updated_by or 'unknown'} "
                        f"at {settings.updated_at or 'unknown'}; "
                        f"registrant={request.principal}; trigger={request.trigger.value}"),
            )
            applied = apply_audited_decision(
                registry=self._registry, registry_id=self._registry_id, record_id=record_id,
                record=record, store=self._store, decision=intent, automatic=True,
                approval_setting=approval_setting,
                responsibility=self._responsibility or deps.get_asset_responsibility_port(),
            )
            if not applied:
                return self._registry.get_record(self._registry_id, record_id).status
            approval_block.clear(record_id, store=self._store)
            _hide_sibling_versions(record_id)
            return RecordStatus.APPROVED
        except ResponsibilityIncomplete as exc:
            approval_block.record(
                record_id, ApprovalBlockReason.RESPONSIBILITY_INCOMPLETE,
                detail="Required owner contact is missing or invalid.",
                remediation=approval_block.RESPONSIBILITY_REMEDIATION,
                missing_contacts=list(exc.status.blocking_reasons), store=self._store,
            )
            return None
        except Exception as exc:
            # Audit/store, responsibility lookup, mutation, or readback may be unobservable.
            # Leave the record for manual review; never retry a possibly applied approval.
            approval_block.record(
                record_id, ApprovalBlockReason.STATUS_TRANSITION_FAILED,
                detail="Automatic registration approval could not be confirmed.",
                remediation="Refresh the Registry status before a manual approval decision.",
                store=self._store,
            )
            _log.warning("automatic registration approval unconfirmed: record_id=%s error=%s",
                         record_id, type(exc).__name__)
            return _AUTO_APPROVAL_UNCONFIRMED

    def _ensure_pending(self, record_id: str):
        """Return (confirmed status, submitted here); uncertain submission is (None, False).

        멱등: 이미 PENDING/APPROVED/REJECTED면 전이하지 않고 그 상태를 그대로 돌려줘요.
        등록 경로가 중복 호출돼도(재시도·poller 반복) 상태를 되돌리지 않아요.

        AgentCore control plane의 일시 오류(throttling 등)로 등록이 조용히 DRAFT에
        남지 않도록 제한 재시도를 해요. 등록 요청의 동기 응답 안에서 끝나야 하니 짧게만
        시도하고, 그래도 확정 못 하면 None을 돌려 호출부가 승인으로 접지 않게 해요.
        """
        from ..catalog.registry.models import RecordStatus

        last_error: Exception | None = None
        deadline = self._monotonic() + _SUBMIT_DEADLINE_SECONDS
        for attempt in range(_SUBMIT_ATTEMPTS):
            if attempt and self._monotonic() >= deadline:
                # SDK 호출이 느려 전체 예산을 넘겼어요. 더 기다리면 등록 응답만 늦어져요.
                break
            try:
                current = self._registry.get_record(self._registry_id, record_id).status
            except Exception as exc:
                last_error = exc
                self._sleep(_SUBMIT_BACKOFF_SECONDS * (attempt + 1))
                continue
            if current is not RecordStatus.DRAFT:
                return current, False
            try:
                # 실 AgentCore 제약: DRAFT→PENDING_APPROVAL은 전용 submit API로만 가능해요
                # (`registry/aws_adapter.py`의 update_status 주석 참조).
                return self._registry.submit_for_approval(self._registry_id, record_id), True
            except Exception as exc:
                last_error = exc
                self._sleep(_SUBMIT_BACKOFF_SECONDS * (attempt + 1))
        # 확정 실패를 조용히 넘기지 않아요 — 자산이 DRAFT에 남았다는 사실이 운영에 보여야
        # reviewer 수동 판정(self-heal) 전까지 방치되지 않아요.
        _log.warning(
            "registration hook could not confirm PENDING_APPROVAL: record_id=%s error=%s",
            record_id,
            type(last_error).__name__ if last_error else "unknown",
        )
        return None, False
