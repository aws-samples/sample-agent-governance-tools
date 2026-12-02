from __future__ import annotations

from dataclasses import dataclass, field

ALLOWED_LICENSES = ("MIT", "Apache-2.0", "LGPL-2.1", "LGPL-3.0", "BSD-3-Clause")










@dataclass
class ConsoleSettings:
    auto_overlap_review: bool = True
    auto_approve_mcp_registration: bool = False
    auto_approve_initializr_agents: bool = True
    updated_by: str = ""
    updated_at: str = ""


AUTO_APPROVAL_SETTINGS = ("auto_approve_mcp_registration", "auto_approve_initializr_agents")


@dataclass
class OverlapCandidate:
    """중복검토가 찾은 유사 자산 1건.

    `record_id`는 후보 자산의 Registry record_id예요. 후보가 나중에 삭제될 수 있으니
    `name`·`asset_type`을 스냅샷으로 함께 남겨요(조회 실패해도 무엇과 겹쳤는지 남아야 감사가 돼요).
    """

    record_id: str
    name: str
    asset_type: str = ""
    version: str = ""
    score: int = 0            # 0~100
    band: str = "low"         # high(>=70) | medium(40-69) | low(<40)
    # 점수에 기여한 근거. "무엇이 겹쳤는지"를 사람이 읽을 수 있어야 검토가 가능해요.
    reasons: list = field(default_factory=list)


@dataclass
class OverlapRecord:
    """중복검토 결과 1회분 (OVERLAP#{record_id} / TS#{ts}).

    ScanRecord와 같은 append 규약이에요. `status`가 `done`이어도 `candidates`가 비어 있을 수
    있어요 — 그건 "검토했고 중복 없음"이고, 레코드 자체가 없는 건 "아직 검토 안 함"이에요.
    이 둘을 구분해야 미검토를 "중복 없음"으로 오인하지 않아요(ScanRecord의 scan_state 4-enum과 같은 취지).
    """

    ts: str
    status: str = "done"      # running | done | failed
    trigger: str = "auto"     # auto | manual
    principal: str = ""
    candidates: list = field(default_factory=list)
    # 이 검토가 본 자산 버전. 재배포로 내용이 바뀌면 다시 검토해야 하는 근거예요
    # (ScanRecord.version과 같은 이유).
    version: str = ""
    # 비교 대상 모집단 크기. 0이면 "비교할 자산이 없었다"라서 후보 0건의 의미가 달라요.
    compared: int = 0
    error: str = ""

    @property
    def top_band(self) -> str:
        """가장 높은 후보의 band. 후보가 없으면 "none"."""
        for band in ("high", "medium", "low"):
            if any(c.get("band") == band if isinstance(c, dict) else c.band == band
                   for c in self.candidates):
                return band
        return "none"


@dataclass
class DecisionRecord:
    """승인/반려 판정 감사 기록 (§3-M2 F8, AUX#{id}/DECISION#{ts})."""
    ts: str
    principal: str
    decision: str             # APPROVE | REJECT | DEPRECATE
    reason: str = ""
    override: bool = False    # 게이트 미통과인데 승인(soft override)이면 True


@dataclass
class ApprovalBlockRecord:
    """자동승인이 진행되지 않은 사유 1건 (GOV#APPROVALBLOCK / REC#{id}).

    자산마다 **최신 1건만** 남겨요 — "지금 무엇 때문에 대기 중인가"를 답하는 값이라
    이력이 아니라 현재 상태예요(판정 이력은 DecisionRecord가 append-only로 담당).
    자동승인이 성공하면 지워요. 기록이 없다는 건 "막힌 적 없음"이고, 승인됐다는
    뜻이 아니에요 — 승인 여부는 Registry status가 정본이에요.

    `reason`은 `shared.trust.ApprovalBlockReason` 값 문자열이에요. 문자열로 저장하는
    이유는 원장이 enum 정의보다 오래 살아서, 나중에 코드에서 사유를 지워도 옛 기록을
    읽을 수 있어야 하기 때문이에요.
    """

    ts: str
    reason: str
    detail: str = ""
    remediation: str = ""
    # 비어 있는 담당자 항목(owner_contact_required 등). responsibility 사유에만 채워요.
    missing_contacts: list = field(default_factory=list)
    # 아직 통과하지 않은 게이트 단계 도구 id. gate 사유에만 채워요.
    incomplete_stages: list = field(default_factory=list)
    # 관측 시점의 게이트 verdict. 사유가 왜 그렇게 났는지 되짚는 근거예요.
    verdict: str = ""
