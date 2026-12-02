import type {
  AuthorizationGateApprovalHistoryItem,
  AuthorizationGateAssessment,
  AuthorizationInventory,
  AuthorizationReclaimCandidate,
} from "./api/authorizationInventory";

// 이 모듈은 컴포넌트가 아니라 순수 함수 모음이라 `useTranslations` 를 부를 수 없어요.
// 그래서 문구를 만드는 함수는 «호출부의 `t` 를 인자로 받아요» (i18n AGENTS.md §3).
// 키만 돌려주지 않는 이유는 이 함수들이 «문장» 을 조립하기 때문이에요 — 어느 분기의 어느
// 사유 문구를 쓰는지가 한 군데(여기)에 남아야 관측 상태 구분이 흩어지지 않아요.
export type Translate = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type GatePresentation = {
  label: string;
  detail: string;
  tone: "neutral" | "warning" | "danger";
};

export function gatePresentation(
  t: Translate,
  gate: AuthorizationGateAssessment,
): GatePresentation {
  if (gate.reason === "ih48_negative_control_unqualified") {
    return {
      label: t("authorization.gate.unqualified.label"),
      detail: t("authorization.gate.unqualified.detail"),
      tone: "warning",
    };
  }
  if (gate.state === "unknown") {
    if (gate.reason === "registry_agent_inventory_incomplete") {
      return {
        label: t("authorization.gate.registryIncomplete.label"),
        detail: t("authorization.gate.registryIncomplete.detail"),
        tone: "warning",
      };
    }
    return {
      label: t("authorization.gate.unobservable.label"),
      detail: t("authorization.gate.unobservable.detail"),
      tone: "warning",
    };
  }
  if (gate.state === "not_applicable") {
    return {
      label: t("authorization.gate.notApplicable.label"),
      detail:
        gate.reason === "authorization_target_agents_empty"
          ? t("authorization.gate.notApplicable.detailTargetsEmpty")
          : t("authorization.gate.notApplicable.detail"),
      tone: "neutral",
    };
  }

  const affected = gate.affected_agent_count ?? 0;
  const evaluated = gate.evaluated_agent_count ?? 0;
  return {
    label: t("authorization.gate.impact.label", { count: affected }),
    detail: t("authorization.gate.impact.detail", { evaluated, affected }),
    tone: affected > 0 ? "danger" : "neutral",
  };
}

export function approvalHistoryPresentation(
  t: Translate,
  item: AuthorizationGateApprovalHistoryItem,
) {
  if (item.state === "unknown") {
    return {
      label: t("authorization.approvalHistory.unreadableLabel"),
      detail:
        `${item.approved_by} · ${item.approved_at} · `
        + (item.reason
          || t("authorization.approvalHistory.unreadableReasonFallback")),
      tone: "warning" as const,
    };
  }
  return {
    label: t("authorization.approvalHistory.observedLabel"),
    detail: `${item.approved_by} · ${item.approved_at}`,
    tone: "neutral" as const,
  };
}

export function inventoryDetailPresentation(
  t: Translate,
  status: AuthorizationInventory["status"],
  reason: string,
) {
  if (status === "observed") return null;
  return {
    title: t("authorization.detailsUnavailable.title"),
    detail: reason || t("authorization.detailsUnavailable.reasonFallback"),
  };
}

export function approvalCurrencyLabel(t: Translate, approved: boolean) {
  return approved
    ? t("authorization.approvalCurrency.current")
    : t("authorization.approvalCurrency.stale");
}

export function cleanupCandidatePresentation(
  t: Translate,
  candidate: AuthorizationReclaimCandidate,
) {
  const resources = [
    candidate.client_id ? `client ${candidate.client_id}` : "",
    candidate.policy_ids.length
      ? t("authorization.cleanup.resourcePolicy", {
        count: candidate.policy_ids.length,
      })
      : "",
  ].filter(Boolean);
  return {
    mode: "report_only" as const,
    title: candidate.record_id,
    detail:
      resources.join(" · ")
      || t("authorization.cleanup.resourceFallback"),
    reason:
      candidate.reason === "catalog_record_missing"
        ? t("authorization.cleanup.reasonCatalogRecordMissing")
        : candidate.reason,
  };
}
