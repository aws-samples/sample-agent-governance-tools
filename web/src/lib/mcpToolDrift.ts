import type {
  AssetToolDrift,
  SensitivityChangeRequest,
  SensitivityChangePlan,
  SensitivityChangeStatus,
  SensitivityHistoryEvent,
  SensitivityImpact,
  SensitivitySource,
  ToolDriftEntry,
  ToolDriftState,
  ToolSchemaDiff,
} from "./api/mcpToolDrift";
import type { GatewayTargetQuota } from "./api/governance";

/**
 * 드리프트 화면의 문구·색을 만드는 순수 함수들 (LC-03).
 *
 * 이 프로젝트의 반복 결함은 "조용히 막힘"이에요. 그래서 못 부르는 상태는 반드시
 * **못 부른다고 쓰여 있어야** 해요 — 빈 칸이나 회색 배지로 넘기지 않아요.
 *
 * ⚠️ 순수 모듈이라 `useTranslations` 도 `getTranslations` 도 쓸 수 없어요. 문장을 조립하는
 * 함수는 렌더 지점에서 번역 함수 `t` 를 **첫 인자로 받고**, 단순 조회표는 문구가 아니라
 * `adminTools` namespace 의 **메시지 키**를 담아요 (`src/i18n/AGENTS.md` §3).
 */

/** 렌더 지점이 넘겨주는 번역 함수 (`useTranslations("adminTools")` 의 반환값). */
export type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export const DRIFT_STATE_LABEL: Record<ToolDriftState, string> = {
  DISCOVERED: "DISCOVERED",
  ACTIVE: "ACTIVE",
  CHANGED: "CHANGED",
  MISSING: "MISSING",
  RETIRED: "RETIRED",
};

/** 상태 배지 색. 닫힌 상태(빨강)와 확인 대기(주황)를 눈으로 구분해요. */
export const DRIFT_STATE_TONE: Record<ToolDriftState, string> = {
  DISCOVERED: "bg-amber-100 text-amber-900",
  ACTIVE: "bg-emerald-100 text-emerald-800",
  CHANGED: "bg-orange-100 text-orange-900",
  MISSING: "bg-red-100 text-red-800",
  RETIRED: "bg-slate-100 text-slate-600",
};

/** 상태의 뜻 — 표 헤더 툴팁·범례에 쓰는 한 줄. 값은 메시지 «키» 예요. */
export const DRIFT_STATE_MEANING_KEY: Record<ToolDriftState, string> = {
  DISCOVERED: "drift.stateMeaning.DISCOVERED",
  ACTIVE: "drift.stateMeaning.ACTIVE",
  CHANGED: "drift.stateMeaning.CHANGED",
  MISSING: "drift.stateMeaning.MISSING",
  RETIRED: "drift.stateMeaning.RETIRED",
};

/** "부를 수 있나" 열. 못 부르는 이유를 문장으로 말해요. */
export function callabilityText(
  t: Translate,
  entry: ToolDriftEntry,
  targetMode?: AssetToolDrift["target_mode"],
): string {
  if (entry.reappeared && entry.callable_now === null) {
    return t("drift.callability.reappearedUnverified");
  }
  if (
    targetMode === "connected"
    && entry.state === "DISCOVERED"
    && entry.callable_now === null
  ) {
    return t("drift.callability.discoveredUnverified");
  }
  if (entry.state === "MISSING") {
    return targetMode === "connected"
      ? t("drift.callability.missingConnected")
      : t("drift.callability.missingDeployed");
  }
  if (entry.callable_now === null) {
    return t("drift.callability.unverified");
  }
  if (entry.callable_now) {
    // 등급 이름(ReadOnly·FullAccess…)은 식별자라 번역하지 않아요.
    return entry.callable_groups && entry.callable_groups.length > 0
      ? entry.callable_groups.join(" · ")
      : t("drift.callability.callable");
  }
  switch (entry.state) {
    case "DISCOVERED":
      return t("drift.callability.nobodyDiscovered");
    case "RETIRED":
      return t("drift.callability.nobodyRetired");
    default:
      return t("drift.callability.nobodyUntagged");
  }
}

export type TargetPresentation = {
  label: string;
  detail: string;
};

/** Target 열은 태그 기반 예상값이지 실제 Gateway 관측 결과가 아니에요. */
export function targetPresentation(
  t: Translate,
  entry: ToolDriftEntry,
  targetMode?: AssetToolDrift["target_mode"],
): TargetPresentation {
  if (entry.state === "MISSING" && targetMode === "connected") {
    return {
      label: t("drift.target.syncPendingLabel"),
      detail: t("drift.target.syncPendingDetail"),
    };
  }
  if (entry.state === "MISSING") {
    return {
      label: entry.previous_sensitivity
        ? t("drift.target.previousSensitivityLabel", {
            sensitivity: entry.previous_sensitivity,
          })
        : t("drift.target.previousSensitivityUnknownLabel"),
      detail: t("drift.target.missingDeployedDetail"),
    };
  }
  if (entry.target.kind === "connected") {
    return {
      label: t("drift.target.connectedLabel"),
      detail: entry.state === "RETIRED"
        ? t("drift.target.connectedRetiredDetail")
        : t("drift.target.connectedDetail"),
    };
  }
  if (entry.target.basis === "unknown_sensitivity") {
    return {
      label: t("drift.target.unknownLabel"),
      detail: t("drift.target.unknownDetail"),
    };
  }
  if (entry.target.kind === "none" || !entry.target.name) {
    return {
      label: t("drift.target.noneLabel"),
      detail: t("drift.target.noneDetail"),
    };
  }
  return {
    // Target 이름은 Gateway 식별자예요 — 번역하지 않아요.
    label: entry.target.name,
    detail: t("drift.target.derivedDetail"),
  };
}

export function sensitivityChangeFromError(
  error: unknown,
): SensitivityChangeRequest | null {
  const apiError = (
    error && typeof error === "object"
      ? error as {
          status?: unknown;
          detail?: { code?: unknown; change?: unknown };
        }
      : null
  );
  const carriesChange = (
    apiError?.status === 502
    && apiError.detail?.code === "sensitivity_propagation_failed"
  ) || (
    apiError?.status === 409
    && apiError.detail?.code === "impact_changed"
  );
  if (!carriesChange) {
    return null;
  }
  const change = apiError?.detail?.change;
  if (!change || typeof change !== "object") return null;
  const candidate = change as Record<string, unknown>;
  if (
    typeof candidate.request_id !== "string"
    || ![
      "PENDING_APPROVAL",
      "APPROVED_PENDING_PROPAGATION",
      "APPLYING",
      "APPLIED",
      "FAILED",
    ].includes(
      String(candidate.status),
    )
    || !Array.isArray(candidate.impact)
    || !candidate.movement
    || typeof candidate.movement !== "object"
  ) {
    return null;
  }
  return change as SensitivityChangeRequest;
}

export type QuotaPresentation = {
  tone: "ok" | "warning" | "unknown";
  label: string;
  detail: string;
};

export function quotaPresentation(
  t: Translate,
  quota: GatewayTargetQuota,
): QuotaPresentation {
  if (
    quota.status !== "ok"
    || quota.current === null
    || quota.quota === null
    || quota.usage_ratio === null
    || quota.threshold_reached === null
  ) {
    return {
      tone: "unknown",
      label: t("drift.quota.unknownLabel"),
      // `quota.reason` 은 백엔드가 만든 문장이라 여기서 번역할 수 없어요.
      detail: quota.reason || t("drift.quota.unknownDetail"),
    };
  }
  const percent = Math.round(quota.usage_ratio * 100);
  const threshold = Math.round(quota.threshold_ratio * 100);
  return {
    tone: quota.threshold_reached ? "warning" : "ok",
    label: t("drift.quota.label", {
      current: quota.current,
      quota: quota.quota,
      percent,
    }),
    detail: quota.threshold_reached
      ? t("drift.quota.thresholdReached", { threshold })
      : t("drift.quota.thresholdNotReached", { threshold }),
  };
}

/** "다음 행동" 열 — 관리자가 실제로 무엇을 해야 하는지. */
export function nextActionText(
  t: Translate,
  entry: ToolDriftEntry,
  targetMode?: AssetToolDrift["target_mode"],
): string {
  if (
    entry.pending_change?.status === "APPROVED_PENDING_PROPAGATION"
  ) {
    return t("drift.nextAction.awaitPropagation");
  }
  switch (entry.state) {
    case "DISCOVERED":
      return entry.reappeared
        ? t("drift.nextAction.reassignSensitivity")
        : t("drift.nextAction.assignSensitivity");
    case "CHANGED":
      return t("drift.nextAction.recheckAuthorization");
    case "MISSING":
      return targetMode === "connected"
        ? t("drift.nextAction.recheckTargetSync")
        : t("drift.nextAction.cutoverThenRemove");
    case "RETIRED":
    case "ACTIVE":
    default:
      return t("drift.nextAction.none");
  }
}

const SENSITIVITY_CHANGE_STATUS_KEY: Record<
  SensitivityChangeStatus,
  string
> = {
  PENDING_APPROVAL: "drift.changeStatus.PENDING_APPROVAL",
  APPROVED_PENDING_PROPAGATION: "drift.changeStatus.APPROVED_PENDING_PROPAGATION",
  APPLYING: "drift.changeStatus.APPLYING",
  APPLIED: "drift.changeStatus.APPLIED",
  FAILED: "drift.changeStatus.FAILED",
};

export function sensitivityChangeStatusText(
  t: Translate,
  change: SensitivityChangeRequest,
): string {
  if (change.status === "APPLYING" && change.retryable) {
    return t("drift.changeStatus.recoveryNeeded");
  }
  return t(SENSITIVITY_CHANGE_STATUS_KEY[change.status]);
}

/** 무엇이 바뀌었나 — `user_id → owner_id` 같은 사람이 읽는 줄들. */
export function describeDiff(t: Translate, diff: ToolSchemaDiff | null): string[] {
  if (!diff) return [];
  const lines: string[] = [];
  for (const [before, after] of diff.renamed) {
    lines.push(`${before} → ${after}`);
  }
  for (const [field, before, after] of diff.type_changed) {
    lines.push(`${field}: ${before} → ${after}`);
  }
  if (diff.added.length > 0) {
    lines.push(t("drift.diff.added", { fields: diff.added.join(", ") }));
  }
  if (diff.removed.length > 0) {
    lines.push(t("drift.diff.removed", { fields: diff.removed.join(", ") }));
  }
  if (diff.required_added.length > 0) {
    lines.push(
      t("drift.diff.requiredAdded", { fields: diff.required_added.join(", ") }),
    );
  }
  if (diff.required_removed.length > 0) {
    lines.push(
      t("drift.diff.requiredRemoved", {
        fields: diff.required_removed.join(", "),
      }),
    );
  }
  return lines;
}

/** "마지막 확인 N분 전". 확인한 적이 없거나 관측 실패면 그렇게 말해요. */
export function lastCheckedText(
  t: Translate,
  asset: AssetToolDrift,
  now: Date = new Date(),
): string {
  if (asset.check_status === "never_checked" || !asset.last_checked_at) {
    return t("drift.lastChecked.never");
  }
  const then = Date.parse(asset.last_checked_at);
  if (Number.isNaN(then)) return t("drift.lastChecked.unreadable");
  const minutes = Math.max(0, Math.floor((now.getTime() - then) / 60000));
  if (minutes < 1) return t("drift.lastChecked.justNow");
  if (minutes < 60) return t("drift.lastChecked.minutes", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("drift.lastChecked.hours", { hours });
  return t("drift.lastChecked.days", { days: Math.floor(hours / 24) });
}

export type DriftBanner = {
  /** "ok" = 드리프트 없음, "drift" = 어긋남, "unknown" = 확인 못 했어요. */
  tone: "ok" | "drift" | "unknown";
  headline: string;
  detail: string;
};

/**
 * 자산별 드리프트 배너.
 *
 * `unknown`은 "드리프트 없음"과 절대 합치지 않아요 — 관측하지 못한 걸 통과로 보여주면
 * 화면이 거짓말을 해요(ADR-0037 §4).
 */
export function driftBanner(
  t: Translate,
  asset: AssetToolDrift,
  now?: Date,
): DriftBanner {
  const checked = lastCheckedText(t, asset, now);
  const summary = t("drift.banner.summary", {
    discovered: asset.counts.DISCOVERED,
    changed: asset.counts.CHANGED,
    missing: asset.counts.MISSING,
  });

  if (asset.check_status === "unknown") {
    return {
      tone: "unknown",
      headline: t("drift.banner.unknownHeadline", { asset: asset.asset_name }),
      detail: t("drift.banner.unknownDetail", {
        checked,
        // `check_error` 는 백엔드가 만든 문장이라 여기서 번역할 수 없어요.
        reason: asset.check_error ?? t("drift.banner.checkFailed"),
      }),
    };
  }
  if (asset.check_status === "never_checked") {
    return {
      tone: "unknown",
      headline: t("drift.banner.neverCheckedHeadline", { asset: asset.asset_name }),
      detail: t("drift.banner.neverCheckedDetail", { checked, summary }),
    };
  }
  if (asset.has_drift) {
    return {
      tone: "drift",
      headline: t("drift.banner.driftHeadline", { asset: asset.asset_name }),
      detail: t("drift.banner.driftDetail", { checked, summary }),
    };
  }
  return {
    tone: "ok",
    headline: t("drift.banner.okHeadline", { asset: asset.asset_name }),
    detail: t("drift.banner.okDetail", { checked, count: asset.tools.length }),
  };
}

// --- 민감도 태그 편집 (티켓 A) ------------------------------------------------

/**
 * 출처 라벨. "MCP 가 선언한 값"과 "우리가 짐작한 값"이 같아 보이면 안 돼요.
 * 값은 메시지 «키» 예요.
 */
export const SENSITIVITY_SOURCE_LABEL_KEY: Record<SensitivitySource, string> = {
  descriptor: "drift.source.label.descriptor",
  name_guess: "drift.source.label.name_guess",
  auto: "drift.source.label.auto",
  admin: "drift.source.label.admin",
  unknown: "drift.source.label.unknown",
};

/** 출처를 얼마나 믿을 수 있나 — 배지 색으로 구분해요. */
export const SENSITIVITY_SOURCE_TONE: Record<SensitivitySource, string> = {
  descriptor: "bg-sky-100 text-sky-900",
  name_guess: "bg-amber-100 text-amber-900",
  auto: "bg-amber-100 text-amber-900",
  admin: "bg-emerald-100 text-emerald-800",
  unknown: "bg-slate-100 text-slate-600",
};

/**
 * 출처 한 줄 설명 — 관리자가 무엇을 먼저 확인해야 하는지 알려줘요.
 * 값은 메시지 «키» 예요.
 */
export const SENSITIVITY_SOURCE_MEANING_KEY: Record<SensitivitySource, string> = {
  descriptor: "drift.source.meaning.descriptor",
  name_guess: "drift.source.meaning.name_guess",
  auto: "drift.source.meaning.auto",
  admin: "drift.source.meaning.admin",
  unknown: "drift.source.meaning.unknown",
};

/** 출처 표시. 미분류면 태그가 없으니 출처도 없어요. */
export function sourceLabel(t: Translate, entry: ToolDriftEntry): string {
  if (!entry.sensitivity) return t("drift.source.none");
  return t(SENSITIVITY_SOURCE_LABEL_KEY[entry.sensitivity_source ?? "unknown"]);
}

/** 관리자가 확정한 값인가 — 추정값에는 확인 표시를 붙여요. */
export function isConfirmedByAdmin(entry: ToolDriftEntry): boolean {
  return entry.sensitivity_source === "admin" && Boolean(entry.sensitivity);
}

/**
 * 태그를 바꿀 수 있나. 못 바꾸면 **왜 못 바꾸는지**를 함께 돌려줘요 —
 * 버튼만 비활성화하면 화면이 다시 조용히 막혀요.
 */
export function editability(t: Translate, entry: ToolDriftEntry): {
  editable: boolean;
  reason: string;
} {
  if (entry.state === "MISSING") {
    return {
      editable: false,
      reason: t("drift.editability.missing"),
    };
  }
  if (entry.state === "RETIRED") {
    return { editable: false, reason: t("drift.editability.retired") };
  }
  return { editable: true, reason: "" };
}

/** 계획서를 사람이 읽는 한 줄로. "FullAccess 만 → 전체 등급" 같은 문장이에요. */
export function callabilityShift(t: Translate, plan: SensitivityChangePlan): string {
  return `${groupsPhrase(t, plan.groups_before)} → ${groupsPhrase(t, plan.groups_after)}`;
}

/** 등급 목록을 문구로. 전체를 덮으면 "전체 등급", 비면 "아무도 못 불러요". */
export function groupsPhrase(t: Translate, groups: string[]): string {
  if (groups.length === 0) return t("drift.groups.nobody");
  if (groups.length >= 4) return t("drift.groups.all");
  if (groups.length === 1) return t("drift.groups.only", { group: groups[0] });
  // 등급 이름은 식별자라 그대로 이어 붙여요.
  return groups.join(" · ");
}

/** 영향 범위 한 줄. **모르는 건 숫자로 쓰지 않아요.** */
export function impactText(t: Translate, item: SensitivityImpact): string {
  // `item.reason` 은 백엔드가 만든 문장이라 여기서 번역할 수 없어요.
  if (!item.known) return t("drift.impact.unknown", { reason: item.reason });
  const count = item.count ?? 0;
  if (count === 0) return t("drift.impact.none");
  const names = item.names.slice(0, 3).join(", ");
  const more = item.names.length > 3
    ? t("drift.impact.more", { count: item.names.length - 3 })
    : "";
  return names
    ? t("drift.impact.withNames", { count, names, more })
    : t("drift.impact.countOnly", { count });
}

/**
 * 저장 버튼을 눌러도 되는지. 서버가 최종 판정을 하지만, 화면에서도 같은 이유로
 * 막아 관리자가 사유를 놓친 채 실패를 겪지 않게 해요.
 */
export function saveBlockedReason(
  t: Translate,
  plan: SensitivityChangePlan | null,
  reason: string,
): string {
  if (!plan) return t("drift.saveBlocked.computing");
  if (plan.no_op) return t("drift.saveBlocked.noOp");
  if (plan.reason_required && reason.trim().length < 5) {
    return t("drift.saveBlocked.reasonRequired");
  }
  return "";
}

/** 승인에는 Target 이름이 바뀌는 agent 영향 관측이 필요해요. */
export function approvalBlockedReason(
  t: Translate,
  plan: SensitivityChangePlan | null,
): string {
  if (!plan) return t("drift.approvalBlocked.computing");
  // ⚠️ `item.label` 은 백엔드(`drift_service.py`)가 만든 한국어 문장이에요. 여기서 접미사로
  // 판별하는 건 «데이터» 판정이라 번역 대상이 아니에요 — 바꾸면 조용히 매칭이 깨져요.
  const agents = plan.impact.find((item) => item.label.endsWith("agent"));
  if (!agents || !agents.known) {
    const reason = agents?.reason || t("drift.approvalBlocked.agentsUnknownFallback");
    return t("drift.approvalBlocked.agentsUnknown", { reason });
  }
  return "";
}

/** 이력 한 줄 — "DELETE → READ (관리자 지정)". 미분류는 그렇게 써요. */
export function historyChangeText(
  t: Translate,
  event: SensitivityHistoryEvent,
): string {
  const untagged = t("drift.history.untagged");
  const before = event.before ?? untagged;
  const after = event.after ?? untagged;
  return `${before} → ${after}`;
}

const HISTORY_STAGE_KEY: Record<SensitivityHistoryEvent["stage"], string> = {
  requested: "drift.history.stage.requested",
  impact_changed: "drift.history.stage.impact_changed",
  approved: "drift.history.stage.approved",
  retrying: "drift.history.stage.retrying",
  moved: "drift.history.stage.moved",
  failed: "drift.history.stage.failed",
};

export function historyStageText(
  t: Translate,
  event: SensitivityHistoryEvent,
): string {
  if (
    event.stage === "approved"
    && event.change_status === "APPROVED_PENDING_PROPAGATION"
  ) {
    return t("drift.history.stage.approvedPendingPropagation");
  }
  return t(HISTORY_STAGE_KEY[event.stage]);
}

/** 어긋난 자산이 위로 오게 정렬해요 — 급한 건 스크롤 없이 보여야 해요. */
export function sortByUrgency(assets: AssetToolDrift[]): AssetToolDrift[] {
  const rank = (asset: AssetToolDrift): number => {
    if (asset.counts.MISSING > 0) return 0;
    if (asset.check_status === "unknown") return 1;
    if (asset.has_drift) return 2;
    if (asset.check_status === "never_checked") return 3;
    return 4;
  };
  return [...assets].sort(
    (a, b) => rank(a) - rank(b) || a.asset_name.localeCompare(b.asset_name),
  );
}
