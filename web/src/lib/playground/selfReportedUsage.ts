/**
 * agent 자기보고 **토큰·지연** 사용량 — Playground 턴이 읽는 두 번째 자기보고 축이에요.
 *
 * `POST /api/playground/invoke` 응답의 `usage.metrics` 에 토큰 5종과 `latency_ms`,
 * `cycle_count` 가 실려 와요(`invoke_service._sanitize_agent_usage`). 도구 쪽은 이미
 * `selfReportedTools.ts` 가 읽고 있었고, 토큰 쪽만 읽는 코드가 없었어요.
 *
 * ⚠️ **이건 Agora 가 관측한 값이 아니에요.** 생성 agent 가 스스로 보고해요
 * (`source=agent_report`). span 경로의 집계와 **같은 칸에 넣지 않아요** — span 도 값을 만드는
 * 주체가 agent 프로세스지만 배달 채널이 다르고 샘플링이 걸려 있어서 합계가 어긋나요
 * (ADR-0037 §4, ADR-0123 결정 1·2).
 *
 * 지키는 규율 셋이에요.
 *
 * ① **키가 없는 필드는 「미관측」이고 0 이 아니에요.** 서버가 `_non_negative_number` 를
 *    통과한 값만 담으므로 누락은 관측 실패예요. 0 으로 접으면 MO-15 가 막으려던 오판이에요.
 * ② **합계를 지어내지 않아요.** `total_tokens` 가 없으면 input+output 으로 계산하지 않고
 *    미관측으로 남겨요. 계산하지 않은 숫자를 인쇄하지 않는 규율이에요.
 * ③ **「자기보고 없음」과 「값이 0인 보고」를 갈라요.** 캐시 토큰이 `0` 인 것은 관측된 사실
 *    (캐시 미사용)이고, 키가 없는 것은 미관측이에요.
 */

import { toolUsageReasonMessage } from "../auditCalls.ts";
import type { InvocationUsage } from "../api/playground.ts";
import type { Translate } from "./selfReportedTools.ts";

/** 토큰 칸의 출처 각주 키. 도구 칸과 같은 규약이에요(자기보고임을 화면이 밝혀요). */
export const SELF_REPORTED_USAGE_FOOTNOTE_KEY = "usage.selfReportedFootnote";

/**
 * 관측된 값 하나. `value` 가 `null` 이면 그 칸은 미관측이고, 화면은 **0 을 그리지 않아요.**
 */
export type UsageCounter = {
  value: number | null;
};

type CacheReportingStatus = "reported" | "partial" | "unreported";
type ReasonReportingStatus =
  | "reported"
  | "unreported"
  | "unknown"
  | "dropped_in_transit";
type ContextWindowManager =
  | "sliding_window_default"
  | "sliding_window_configured"
  | "disabled";
type ContextWindowCountStatus =
  | "reported"
  | "counter_decreased"
  | "not_applicable"
  | "unreported";
type ContextWindowRecoveryStatus = "recovered" | "not_triggered";

export type SelfReportedUsage = {
  /**
   * - `not_reported` — 응답에 `usage` 자체가 없어요(옛 scaffold·harness 경로).
   * - `unknown` — `usage` 는 왔는데 `status !== "observed"` 예요. 사유가 `reasonText` 에 있어요.
   * - `no_metrics` — `status` 는 `observed` 인데 `metrics` 가 `null` 이에요.
   * - `observed` — 카운터를 하나 이상 읽었어요.
   */
  status: "not_reported" | "unknown" | "no_metrics" | "observed";
  /** 화면에 그대로 실을 사유 문구. `observed` 면 빈 문자열이에요. */
  reasonText: string;
  /** `source` 원문(`agent_report`). 서버가 안 주면 빈 문자열. */
  source: string;
  inputTokens: UsageCounter;
  outputTokens: UsageCounter;
  totalTokens: UsageCounter;
  cacheReadInputTokens: UsageCounter;
  cacheWriteInputTokens: UsageCounter;
  cacheReadInputTokensReportingStatus: CacheReportingStatus | null;
  cacheWriteInputTokensReportingStatus: CacheReportingStatus | null;
  latencyMs: UsageCounter;
  cycleCount: UsageCounter;
  /**
   * 화면에 그릴 중단 사유 문구. 아는 slug 가 없으면 빈 문자열이에요 — **모르는 slug 를
   * 원문으로 그리지 않아요**(ADR-0113).
   */
  stopReasonText: string;
  limitHitText: string;
  stopReasonReportingStatus: ReasonReportingStatus | null;
  limitHitReportingStatus: ReasonReportingStatus | null;
  /** slug 는 왔는데 우리 표에 없어요. 「없음」과 다른 사실이라 갈라 둬요. */
  stopReasonUnknown: boolean;
  limitHitUnknown: boolean;
  contextWindowContractPresent: boolean;
  contextWindowManager: ContextWindowManager | null;
  contextWindowRemovedMessageCountDelta: number | null;
  contextWindowRemovedMessageCountReportingStatus:
    | ContextWindowCountStatus
    | null;
  contextWindowOverflowRecoveryStatus: ContextWindowRecoveryStatus | null;
};

/**
 * 중단 사유 slug → 우리 카탈로그 키 (MO-39 · ADR-0113).
 *
 * ⚠️ **문장을 여기 쓰지 않아요.** slug 를 키로 옮기고 문장은 `messages/{ko,en}/playground.json`
 * 이 소유해요. 그리고 **exact match 만** 통과해요 — 서버도 거르지만 클라이언트 게이트만으로는
 * 게이트가 아니고(ADR-0111), 반대로 서버만 믿으면 새 slug 가 문장 없이 그대로 노출돼요.
 *
 * 값의 소유자는 strands 예요(`StopReason` Literal 12개). Agora 가 늘리는 축은 아래
 * `LIMIT_HIT_KEYS` 로 갈라 뒀어요.
 */
const STOP_REASON_KEYS: Record<string, string> = {
  end_turn: "usage.stopReason.endTurn",
  tool_use: "usage.stopReason.toolUse",
  max_tokens: "usage.stopReason.maxTokens",
  limit_output_tokens: "usage.stopReason.limitOutputTokens",
  limit_total_tokens: "usage.stopReason.limitTotalTokens",
  limit_turns: "usage.stopReason.limitTurns",
  stop_sequence: "usage.stopReason.stopSequence",
  content_filtered: "usage.stopReason.contentFiltered",
  guardrail_intervened: "usage.stopReason.guardrailIntervened",
  cancelled: "usage.stopReason.cancelled",
  interrupt: "usage.stopReason.interrupt",
  checkpoint: "usage.stopReason.checkpoint",
};

/** Agora 가 소유한 한도 도달 사유. iteration 한도는 **오류가 아니라 정상 종료**예요. */
const LIMIT_HIT_KEYS: Record<string, string> = {
  iteration_limit: "usage.limitHit.iterationLimit",
};

const UNOBSERVED: UsageCounter = { value: null };

function counter(raw: unknown): UsageCounter {
  // 서버가 이미 음수·비유한값을 걸러내지만, 브라우저는 서버를 신뢰하지 않아요.
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return UNOBSERVED;
  return { value: raw };
}

function signedInteger(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null;
}

function empty(
  status: SelfReportedUsage["status"],
  reasonText: string,
  source: string,
): SelfReportedUsage {
  return {
    status,
    reasonText,
    source,
    inputTokens: UNOBSERVED,
    outputTokens: UNOBSERVED,
    totalTokens: UNOBSERVED,
    cacheReadInputTokens: UNOBSERVED,
    cacheWriteInputTokens: UNOBSERVED,
    cacheReadInputTokensReportingStatus: null,
    cacheWriteInputTokensReportingStatus: null,
    latencyMs: UNOBSERVED,
    cycleCount: UNOBSERVED,
    stopReasonText: "",
    limitHitText: "",
    stopReasonReportingStatus: null,
    limitHitReportingStatus: null,
    stopReasonUnknown: false,
    limitHitUnknown: false,
    contextWindowContractPresent: false,
    contextWindowManager: null,
    contextWindowRemovedMessageCountDelta: null,
    contextWindowRemovedMessageCountReportingStatus: null,
    contextWindowOverflowRecoveryStatus: null,
  };
}

/** slug 를 우리 표에서 문장으로. 모르는 slug 는 아무것도 그리지 않아요. */
function slugText(
  t: Translate,
  table: Record<string, string>,
  slug: unknown,
  statusFlag: unknown,
): { text: string; unknown: boolean } {
  if (
    statusFlag === "unknown"
    || statusFlag === "dropped_in_transit"
  ) {
    return { text: "", unknown: true };
  }
  if (typeof slug === "string" && slug in table) {
    if (statusFlag === "unreported") {
      return { text: "", unknown: true };
    }
    return { text: t(table[slug]), unknown: false };
  }
  // 서버가 모르는 값을 떨어뜨렸거나, 우리 표에만 없는 새 slug 예요. 둘 다 「미확인」이에요.
  const unknown =
    statusFlag === "reported"
    || (typeof slug === "string" && slug.length > 0);
  return { text: "", unknown };
}

function cacheReportingStatus(raw: unknown): CacheReportingStatus | null {
  return raw === "reported" || raw === "partial" || raw === "unreported"
    ? raw
    : null;
}

function reasonReportingStatus(
  raw: unknown,
  present: boolean,
): ReasonReportingStatus | null {
  return raw === "reported"
    || raw === "unreported"
    || raw === "unknown"
    || raw === "dropped_in_transit"
    ? raw
    : present
      ? "unknown"
      : null;
}

function contextWindowManager(raw: unknown): ContextWindowManager | null {
  return raw === "sliding_window_default"
    || raw === "sliding_window_configured"
    || raw === "disabled"
    ? raw
    : null;
}

function contextWindowCountStatus(
  raw: unknown,
): ContextWindowCountStatus | null {
  return raw === "reported"
    || raw === "counter_decreased"
    || raw === "not_applicable"
    || raw === "unreported"
    ? raw
    : null;
}

function contextWindowRecoveryStatus(
  raw: unknown,
): ContextWindowRecoveryStatus | null {
  return raw === "recovered" || raw === "not_triggered" ? raw : null;
}

/**
 * invoke 응답의 `usage` 를 화면용 토큰 요약으로 바꿔요.
 *
 * `turnFailed` 는 실패한 턴을 구분하려고 받아요 — 오류 응답은 본문이 `detail` 뿐이라
 * `usage` 가 아예 안 실려요. 그 경우를 「agent 가 보고를 안 했다」로 적으면 거짓이에요.
 */
export function selfReportedUsage(
  t: Translate,
  usage: InvocationUsage | null | undefined,
  options: { turnFailed: boolean },
): SelfReportedUsage {
  if (!usage) {
    return empty(
      "not_reported",
      options.turnFailed
        ? t("usage.failedTurnDetail")
        : t("usage.noUsageReport"),
      "",
    );
  }
  const source = typeof usage.source === "string" ? usage.source : "";
  if (usage.status !== "observed") {
    // ⚠️ 사유 문구는 감사 화면과 **같은 표**(`../auditCalls.ts`)에서 와요. 그 표는 이
    // namespace 소유가 아니라서 여기서 번역하지 않아요 — `selfReportedTools` 와 같은 선택이에요.
    return empty("unknown", toolUsageReasonMessage(usage.reason ?? ""), source);
  }
  const m = usage.metrics;
  if (!m || typeof m !== "object") {
    return empty("no_metrics", t("usage.noMetrics"), source);
  }
  const read = {
    inputTokens: counter(m.input_tokens),
    outputTokens: counter(m.output_tokens),
    totalTokens: counter(m.total_tokens),
    cacheReadInputTokens: counter(m.cache_read_input_tokens),
    cacheWriteInputTokens: counter(m.cache_write_input_tokens),
    latencyMs: counter(m.latency_ms),
    cycleCount: counter(m.cycle_count),
  };
  const cacheReadInputTokensReportingStatus = cacheReportingStatus(
    m.cache_read_input_tokens_reporting_status,
  );
  const cacheWriteInputTokensReportingStatus = cacheReportingStatus(
    m.cache_write_input_tokens_reporting_status,
  );
  const contextFieldNames = [
    "context_window_manager",
    "context_window_removed_message_count_delta",
    "context_window_removed_message_count_reporting_status",
    "context_window_overflow_recovery_status",
    "context_window_failure",
  ] as const;
  const contextWindowContractPresent = contextFieldNames.some((field) =>
    Object.prototype.hasOwnProperty.call(m, field)
  );
  const manager = contextWindowManager(m.context_window_manager);
  const removedDelta = signedInteger(
    m.context_window_removed_message_count_delta,
  );
  const removedStatus = contextWindowCountStatus(
    m.context_window_removed_message_count_reporting_status,
  );
  const recoveryStatus = contextWindowRecoveryStatus(
    m.context_window_overflow_recovery_status,
  );
  const anyObserved =
    Object.values(read).some((c) => c.value !== null)
    || cacheReadInputTokensReportingStatus !== null
    || cacheWriteInputTokensReportingStatus !== null
    || contextWindowContractPresent;
  if (!anyObserved) {
    // `metrics` 는 왔는데 카운터가 하나도 없어요. 「0 토큰」이 아니라 미관측이에요.
    return empty("no_metrics", t("usage.noCounters"), source);
  }
  const stopReasonReportingStatus = reasonReportingStatus(
    m.stop_reason_reporting_status,
    Object.prototype.hasOwnProperty.call(
      m,
      "stop_reason_reporting_status",
    ),
  );
  const limitHitReportingStatus = reasonReportingStatus(
    m.limit_hit_reporting_status,
    Object.prototype.hasOwnProperty.call(
      m,
      "limit_hit_reporting_status",
    ),
  );
  const stop = slugText(
    t,
    STOP_REASON_KEYS,
    m.stop_reason,
    stopReasonReportingStatus ?? m.stop_reason_status,
  );
  const limit = slugText(
    t,
    LIMIT_HIT_KEYS,
    m.limit_hit,
    limitHitReportingStatus ?? m.limit_hit_status,
  );
  return {
    status: "observed",
    reasonText: "",
    source,
    ...read,
    cacheReadInputTokensReportingStatus,
    cacheWriteInputTokensReportingStatus,
    stopReasonText: stop.text,
    limitHitText: limit.text,
    stopReasonReportingStatus,
    limitHitReportingStatus,
    stopReasonUnknown: stop.unknown,
    limitHitUnknown: limit.unknown,
    contextWindowContractPresent,
    contextWindowManager: manager,
    contextWindowRemovedMessageCountDelta: removedDelta,
    contextWindowRemovedMessageCountReportingStatus: removedStatus,
    contextWindowOverflowRecoveryStatus: recoveryStatus,
  };
}

/**
 * 턴 상세에 실을 `{key, value}` 행들. **미관측 칸은 `0` 이 아니라 미관측 문구예요.**
 *
 * 캐시 토큰은 둘 다 미관측이면 행을 아예 만들지 않아요 — 옛 배포본에서 항상 미관측으로
 * 뜨는 두 줄이 상세를 가리는 것보다, 없는 축을 안 그리는 쪽이 정확해요. 한쪽이라도 관측되면
 * 두 줄을 함께 그려서 대비를 남겨요.
 */
export function selfReportedUsageRows(
  t: Translate,
  u: SelfReportedUsage,
): { key: string; value: string }[] {
  const unobserved = t("value.unobserved");
  const num = (c: UsageCounter) =>
    c.value === null ? unobserved : c.value.toLocaleString();
  const cacheValue = (
    counterValue: UsageCounter,
    reportingStatus: CacheReportingStatus | null,
  ) => {
    if (counterValue.value !== null) return num(counterValue);
    if (reportingStatus === "partial") return t("usage.value.partial");
    if (reportingStatus === "unreported") {
      return t("usage.value.unreported");
    }
    return unobserved;
  };

  if (u.status !== "observed") {
    return [{ key: t("usage.detailKey.tokens"), value: u.reasonText }];
  }
  const rows = [
    { key: t("usage.detailKey.inputTokens"), value: num(u.inputTokens) },
    { key: t("usage.detailKey.outputTokens"), value: num(u.outputTokens) },
    { key: t("usage.detailKey.totalTokens"), value: num(u.totalTokens) },
  ];
  if (
    u.cacheReadInputTokens.value !== null ||
    u.cacheWriteInputTokens.value !== null ||
    u.cacheReadInputTokensReportingStatus !== null ||
    u.cacheWriteInputTokensReportingStatus !== null
  ) {
    rows.push({
      key: t("usage.detailKey.cacheTokens"),
      value: t("usage.value.cachePair", {
        read: cacheValue(
          u.cacheReadInputTokens,
          u.cacheReadInputTokensReportingStatus,
        ),
        write: cacheValue(
          u.cacheWriteInputTokens,
          u.cacheWriteInputTokensReportingStatus,
        ),
      }),
    });
  }
  if (u.cycleCount.value !== null) {
    rows.push({ key: t("usage.detailKey.cycles"), value: num(u.cycleCount) });
  }
  if (!u.contextWindowContractPresent) {
    rows.push({
      key: t("usage.detailKey.contextWindowManager"),
      value: t("usage.contextWindow.legacyUnobserved"),
    });
  } else {
    const managerValue = (
      u.contextWindowManager === "sliding_window_default"
        ? t("usage.contextWindow.manager.slidingWindowDefault")
        : u.contextWindowManager === "sliding_window_configured"
          ? t("usage.contextWindow.manager.slidingWindowConfigured")
          : u.contextWindowManager === "disabled"
            ? t("usage.contextWindow.manager.disabled")
            : t("usage.contextWindow.manager.unrecognized")
    );
    rows.push({
      key: t("usage.detailKey.contextWindowManager"),
      value: managerValue,
    });
    if (u.contextWindowManager !== "disabled") {
      let trimValue = unobserved;
      const delta = u.contextWindowRemovedMessageCountDelta;
      if (
        u.contextWindowRemovedMessageCountReportingStatus === "reported"
        && delta !== null
        && delta >= 0
      ) {
        trimValue = t("usage.contextWindow.removedMessages", {
          count: delta,
        });
      } else if (
        u.contextWindowRemovedMessageCountReportingStatus
          === "counter_decreased"
        && delta !== null
        && delta < 0
      ) {
        trimValue = t("usage.contextWindow.counterDecreased", {
          count: Math.abs(delta),
        });
      }
      rows.push({
        key: t("usage.detailKey.contextWindowTrim"),
        value: trimValue,
      });
    }
    rows.push({
      key: t("usage.detailKey.contextWindowOverflowRecovery"),
      value:
        u.contextWindowOverflowRecoveryStatus === "recovered"
          ? t("usage.contextWindow.recovery.recovered")
          : u.contextWindowOverflowRecoveryStatus === "not_triggered"
            ? t("usage.contextWindow.recovery.notTriggered")
            : unobserved,
    });
  }
  // 중단 사유. **`end_turn` 은 안 그려요** — 정상 종료라 매 턴에 뜨면 신호가 아니라 소음이에요.
  // 나머지 사유는 「왜 답이 여기서 끊겼나」에 답하니 그려요.
  if (
    u.stopReasonReportingStatus === "dropped_in_transit"
    || u.limitHitReportingStatus === "dropped_in_transit"
  ) {
    rows.push({
      key: t("usage.detailKey.stopReason"),
      value: t("usage.stopReason.droppedInTransit"),
    });
  } else if (u.limitHitText) {
    rows.push({ key: t("usage.detailKey.stopReason"), value: u.limitHitText });
  } else if (u.stopReasonText && u.stopReasonText !== t("usage.stopReason.endTurn")) {
    rows.push({ key: t("usage.detailKey.stopReason"), value: u.stopReasonText });
  } else if (u.stopReasonUnknown || u.limitHitUnknown) {
    // slug 가 왔는데 우리 표에 없어요. 원문을 그리지 않고 미확인이라고만 말해요.
    rows.push({
      key: t("usage.detailKey.stopReason"),
      value: t("usage.stopReason.unrecognized"),
    });
  }
  if (u.latencyMs.value !== null) {
    // 모델 지연이 아니라 **agent 가 보고한 자기 실행 시간**이에요. 포털 왕복과 다른 사실이라
    // 라벨로 구분해요(같은 그래프에 섞으면 의미가 뒤섞여요).
    rows.push({
      key: t("usage.detailKey.agentLatency"),
      value: t("usage.value.seconds", {
        seconds: (u.latencyMs.value / 1000).toFixed(1),
      }),
    });
  }
  return rows;
}
