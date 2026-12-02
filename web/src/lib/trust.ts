import type { ApprovalBlock, TrustSummary } from "./api/types.ts";

export type TrustTone = "neutral" | "progress" | "success" | "warning" | "danger";

/**
 * 이 모듈은 컴포넌트가 아니라 `useTranslations` 도 `getTranslations` 도 쓸 수 없어요.
 * 그래서 문구를 «만드는» 함수는 호출부(렌더 지점)의 `t` 를 인자로 받아요
 * (`src/i18n/AGENTS.md` 규칙 3 의 첫째 선택지 — 이 함수들이 aria 문장을 조립하므로
 * 키만 돌려주면 조립이 호출부로 흩어져요).
 *
 * 키는 `catalog` namespace 기준 상대 경로예요. 호출부가 `useTranslations("catalog")` 의
 * `t` 를 넘기면 그대로 풀려요.
 */
export type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export const TONE_CLASSES: Record<TrustTone, string> = {
  neutral: "border-slate-300 bg-slate-100 text-slate-700",
  progress: "border-blue-300 bg-blue-50 text-blue-800",
  success: "border-emerald-300 bg-emerald-50 text-emerald-800",
  warning: "border-amber-300 bg-amber-50 text-amber-900",
  danger: "border-red-300 bg-red-50 text-red-800",
};

export type TrustPresentation = {
  statusLabel: string;
  riskLabel: string | null;
  tierLabel: string;
  tone: TrustTone;
  animated: boolean;
  ariaLabel: string;
};

export type OverlapPresentation = {
  statusLabel: string;
  tone: TrustTone;
  animated: boolean;
  ariaLabel: string;
};

export type OverlapSummary = Pick<
  TrustSummary,
  "overlap_state" | "overlap_count" | "overlap_band"
>;

// ⚠️ 아래 세 맵의 «키» 는 서버가 내려주는 값(tier·scan_risk·verdict)이에요 — 데이터라
// 번역 대상이 아니고, 값 쪽만 메시지 키로 바꿨어요.
const TIER_LABEL_KEYS: Record<string, string> = {
  minimal: "trust.tier.minimal",
  standard: "trust.tier.standard",
  strong: "trust.tier.strong",
};

const RISK_LABEL_KEYS: Record<string, string> = {
  none: "trust.risk.none",
  low: "trust.risk.low",
  medium: "trust.risk.medium",
  high: "trust.risk.high",
};

const VERDICT_LABEL_KEYS: Record<string, string> = {
  none: "trust.verdict.none",
  pending: "trust.verdict.pending",
  "auto-approve": "trust.verdict.autoApprove",
  "auto-reject": "trust.verdict.autoReject",
  approved: "trust.verdict.approved",
  "approved-override": "trust.verdict.approvedOverride",
  rejected: "trust.verdict.rejected",
  deprecated: "trust.verdict.deprecated",
};

function completedTone(verdict: string | null, risk: string | null): TrustTone {
  if (risk === "high" || verdict === "auto-reject" || verdict === "rejected") {
    return "danger";
  }
  if (
    risk === "low" ||
    risk === "medium" ||
    verdict === "approved-override" ||
    verdict === "pending" ||
    verdict === null
  ) {
    return "warning";
  }
  if (risk === "none" && (verdict === "approved" || verdict === "auto-approve")) {
    return "success";
  }
  return "neutral";
}

export function trustPresentation(
  t: Translate,
  trust: TrustSummary | null | undefined,
): TrustPresentation | null {
  if (!trust) return null;

  const tierKey = TIER_LABEL_KEYS[trust.tier];
  // 알 수 없는 tier 는 서버 값을 원문 그대로 노출해요(옛 `?? trust.tier` 와 같은 계약).
  const tierLabel = tierKey ? t(tierKey) : trust.tier;
  let statusLabel: string;
  let riskLabel: string | null = null;
  let tone: TrustTone;
  let animated = false;

  switch (trust.scan_state) {
    case "removed":
      statusLabel = trust.verdict === "approved" ? t("trust.verdict.approved") : t("trust.verdict.pending");
      tone = "neutral";
      break;
    case "not_scanned":
      statusLabel = t("trust.scanState.notScanned");
      tone = "warning";
      break;
    case "scanning":
      statusLabel = t("trust.scanState.scanning");
      tone = "progress";
      animated = true;
      break;
    case "failed":
      statusLabel = t("trust.scanState.failed");
      tone = "danger";
      break;
    case "exempt":
      // 스캔 면제 — 플랫폼이 만든 표준 scaffold(Initializr 자동 생성 agent)라 보안 스캔을
      // 돌리지 않고 자동 승인했어요. `미검토`와 달리 정당화된 상태라 중립 톤으로 명시해요.
      statusLabel = t("trust.scanState.exempt");
      riskLabel = t("trust.exemptRisk");
      tone = "neutral";
      break;
    case "scanned": {
      const verdictKey = trust.verdict
        ? VERDICT_LABEL_KEYS[trust.verdict]
        : undefined;
      statusLabel = trust.verdict
        ? (verdictKey
          ? t(verdictKey)
          : t("trust.verdictFallback", { verdict: trust.verdict }))
        : t("trust.scanState.pendingVerdict");
      const riskKey = trust.scan_risk
        ? RISK_LABEL_KEYS[trust.scan_risk]
        : undefined;
      riskLabel = trust.scan_risk
        ? (riskKey
          ? t(riskKey)
          : t("trust.riskFallback", { risk: trust.scan_risk }))
        : t("trust.riskUnknown");
      tone = completedTone(trust.verdict, trust.scan_risk);
      break;
    }
  }

  const ariaParts = [
    t("trust.aria.status", { status: statusLabel }),
    riskLabel,
    t("trust.aria.tier", { tier: tierLabel }),
  ].filter((part): part is string => Boolean(part));

  return {
    statusLabel,
    riskLabel,
    tierLabel,
    tone,
    animated,
    ariaLabel: ariaParts.join(", "),
  };
}

/** 자동승인 차단 사유의 화면 표현. `audience`에 따라 "할 일" 문구가 달라요. */
export type ApprovalBlockPresentation = {
  /** 짧은 사유 제목. 목록·배지에 써요. */
  title: string;
  /** 서버가 관측한 사실(무엇이 비었는지·어느 단계가 미완인지). */
  detail: string;
  /** 이 화면을 보는 사람이 할 수 있는 행동. */
  action: string;
  tone: TrustTone;
  ariaLabel: string;
};

export type ApprovalBlockAudience = "owner" | "admin";

const APPROVAL_BLOCK_TITLE_KEYS: Record<ApprovalBlock["reason"], string> = {
  responsibility_incomplete: "approvalBlock.title.responsibilityIncomplete",
  responsibility_unobservable: "approvalBlock.title.responsibilityUnobservable",
  gate_pending: "approvalBlock.title.gatePending",
  gate_rejected: "approvalBlock.title.gateRejected",
  status_transition_failed: "approvalBlock.title.statusTransitionFailed",
  block_unobservable: "approvalBlock.title.blockUnobservable",
};

const APPROVAL_BLOCK_TONES: Record<ApprovalBlock["reason"], TrustTone> = {
  responsibility_incomplete: "warning",
  // 관측 실패는 "값이 비었다"보다 심각해요 — 무엇이 필요한지조차 모르는 상태예요.
  responsibility_unobservable: "danger",
  gate_pending: "progress",
  gate_rejected: "danger",
  status_transition_failed: "danger",
  // store 읽기 실패 — 차단 여부 자체를 알 수 없는 관측 붕괴예요.
  block_unobservable: "danger",
};

// audience별 "할 일". 등록자는 자기가 고칠 수 있는 것만, 관리자는 큐에서 할 수 있는 것을 봐요.
const APPROVAL_BLOCK_ACTION_KEYS: Record<ApprovalBlock["reason"], string> = {
  responsibility_incomplete: "approvalBlock.action.responsibilityIncomplete",
  responsibility_unobservable: "approvalBlock.action.responsibilityUnobservable",
  gate_pending: "approvalBlock.action.gatePending",
  gate_rejected: "approvalBlock.action.gateRejected",
  status_transition_failed: "approvalBlock.action.statusTransitionFailed",
  block_unobservable: "approvalBlock.action.blockUnobservable",
};

/**
 * 자동승인이 막힌 사유를 화면 문구로. 사유가 없으면 `null`이에요.
 *
 * `null`은 "막힌 기록 없음"일 뿐이라 호출부가 이걸 승인으로 읽으면 안 돼요 — 승인 여부는
 * `trustPresentation`의 verdict가 정본이에요.
 */
export function approvalBlockPresentation(
  t: Translate,
  block: ApprovalBlock | null | undefined,
  audience: ApprovalBlockAudience = "owner",
): ApprovalBlockPresentation | null {
  if (!block) return null;
  const titleKey = APPROVAL_BLOCK_TITLE_KEYS[block.reason];
  const title = titleKey ? t(titleKey) : t("approvalBlock.fallbackTitle");
  const tone = APPROVAL_BLOCK_TONES[block.reason] ?? "warning";
  const actionKey = APPROVAL_BLOCK_ACTION_KEYS[block.reason];
  // 알 수 없는 사유는 서버가 준 안내(`remediation`)로 폴백해요 — 서버 문구는 한국어라
  // 로케일을 따르지 않아요(백엔드 경계 결손).
  const action = actionKey ? t(`${actionKey}.${audience}`) : block.remediation ?? "";
  const detail = block.detail ?? "";
  return {
    title,
    detail,
    action,
    tone,
    ariaLabel: [t("approvalBlock.aria", { title }), detail, action]
      .filter(Boolean)
      .join(", "),
  };
}

/**
 * 중복검토 상태의 화면 표현.
 *
 * ⚠️ `t` 가 «선택» 인 이유: 이 함수는 `catalog` 화면(`TrustSummaryDetails`)과 관리자
 * 심사 화면(`components/admin/queue/ReviewClient.tsx`) 양쪽이 불러요. 관리자 화면은
 * 다른 namespace(`adminQueue`) 소유라 이 작업 범위 밖이고, `t` 를 필수로 만들면 그 파일이
 * 컴파일되지 않아요. 그래서 `t` 가 없으면 «옛 한국어 문구» 를 그대로 돌려줘요 —
 * 관리자 화면은 지금까지와 똑같이 동작하고, 그 화면이 자기 namespace 로 옮겨질 때
 * `t` 를 넘기면 이 폴백 블록을 지울 수 있어요.
 */
export function overlapPresentation(
  trust: OverlapSummary | null | undefined,
  t?: Translate,
): OverlapPresentation | null {
  if (!trust) return null;

  const state = trust.overlap_state ?? "not_reviewed";
  const count = Number.isFinite(trust.overlap_count)
    ? Math.max(0, trust.overlap_count ?? 0)
    : 0;
  let statusLabel: string;
  let tone: TrustTone;
  let animated = false;

  switch (state) {
    case "reviewing":
      statusLabel = t ? t("trust.overlap.reviewing") : "중복검토 중";
      tone = "progress";
      animated = true;
      break;
    case "reviewed":
      if (count === 0) {
        statusLabel = t ? t("trust.overlap.none") : "중복 없음";
        tone = "success";
      } else {
        statusLabel = t
          ? t("trust.overlap.candidates", { count })
          : `중복 후보 ${count}건`;
        tone =
          trust.overlap_band === "high"
            ? "danger"
            : trust.overlap_band === "medium"
              ? "warning"
              : "neutral";
      }
      break;
    case "failed":
      statusLabel = t ? t("trust.overlap.failed") : "중복검토 실패";
      tone = "danger";
      break;
    case "not_reviewed":
    default:
      statusLabel = t ? t("trust.overlap.notReviewed") : "중복검토 안 함";
      tone = "warning";
      break;
  }

  return {
    statusLabel,
    tone,
    animated,
    ariaLabel: t
      ? t("trust.overlap.aria", { status: statusLabel })
      : `중복검토: ${statusLabel}`,
  };
}
