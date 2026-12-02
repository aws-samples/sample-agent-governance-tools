/**
 * 「실행 기록」 — 비개발자가 읽는 한 턴의 활동 (MO-50).
 *
 * 기존 활동 트리는 노드 16종·턴 상세 최대 14행에, 값이 없는 `authz · Cedar (Gateway) 미관측`
 * 노드가 도구 호출 수만큼 반복됐어요. 이 모듈은 같은 재료로 **축 라벨 + 명사형 한 줄**만 만들어요.
 *
 * 지키는 규율 넷이에요.
 *
 * 1. **관측한 것만 줄로 만들어요.** 값이 없는 줄을 자리표시자로 세우지 않아요. 대신 화면
 *    상단이 「왜 전부가 아닌가」를 한 문장으로 밝혀요(`runtimeLogReasonMessage`).
 * 2. **무엇을 했는지 특정되지 않는 행위는 줄이 아니에요.** `model.invoke` 는 「생각했어요」로
 *    그렸는데 무엇을 생각했는지가 없어서 줄에서 뺐어요. 회수는 요약표 `model 호출` 칸에
 *    그대로 남아요 — 관측 사실을 지운 게 아니라 표시 자리를 옮긴 거예요.
 * 3. **두 출처를 한 숫자로 합치지 않아요.** 도구 줄은 **자기보고**(`tool_calls`, 구형은
 *    `tool_metrics`)에서 오고, 요약표의 `도구 호출` 칸은 기존 `tool_metrics` 자기보고예요.
 *    로그 관측 축(`Tool #N:`)은 이 화면에서 세지
 *    않아요 — 어드민 감사 화면이 그 축의 주인이에요. 두 값을 더하는 코드는 없어요.
 * 4. **사건 판정은 라벨이 아니라 `subject` 로 해요.** 라벨은 카탈로그가 소유해서 문구를
 *    다듬으면 조용히 어긋나요.
 * 5. **오류 카드는 턴마다 한 장이에요** (헤일리님 지시, 2026-09-12). 한 번의 실패가 자기보고
 *    `errorCount` 와 런타임 ERROR 로그에 «둘 다» 남아서 같은 사건이 두 장으로 그려졌어요. 우선순위
 *    하나를 골라 그리고, 런타임 로그 원문은 그 한 장에 접어서 붙여요 — 진단 단서는 안 버려요.
 *
 * 판정 규칙과 출처는 `docs/design/playground-nonexpert-ui-mockup.html` §3.3·§3.4 가 단일 출처예요.
 */

import {
  type ActivityTurn,
  type ClassifiedSubject,
  classifyLogLine,
  type Translate,
} from "./activityTree.ts";
import type { InvocationToolCall } from "../api/playground.ts";
import {
  hasUsableSpanDenial,
  needsToolSpanObservation,
  type ToolSpanObservation,
} from "./toolSpanObservation.ts";
import { splitGatewayToolName } from "../auditCalls.ts";
import type { DeclaredTool } from "./runConfig.ts";
import { prerequisiteNotSatisfied, selfReportedToolCalls } from "./selfReportedToolCalls.ts";
import { selfReportedTools } from "./selfReportedTools.ts";
import { selfReportedUsage } from "./selfReportedUsage.ts";

/**
 * 줄의 축. `model`·`memory`·`tool` 은 기존 트리의 kind 이름을 그대로 쓰고, kind 가 없는 두 축만
 * 한국어 문구를 카탈로그에서 읽어요(`사용량`·`종료`).
 */
export type RunRecordAxis = "memory" | "tool" | "usage" | "stop";

export type RunRecordLine = {
  id: string;
  axis: RunRecordAxis;
  /** 축 라벨. 영어 kind 이름 또는 카탈로그 문구. */
  axisLabel: string;
  /** 명사형 요약 한 줄. */
  text: string;
  /** 부제 — 도구가 어디서 왔는지. 없으면 빈 문자열. */
  sub: string;
};

export type RunRecordAlertTone = "error" | "warn" | "info";

/** 오류·복구 카드 — 무슨 일 / 왜 / 후속 조치나 이후 호출 결과. */
export type RunRecordAlert = {
  id: string;
  tone: RunRecordAlertTone;
  title: string;
  why: string;
  next: string;
  /** 원문. 진단의 유일한 단서인 경우가 있어 접힌 블록으로 남겨요. 없으면 빈 문자열. */
  raw: string;
  source?: string;
};

export type RunRecordTurn = {
  id: string;
  index: number;
  prompt: string;
  /** 「3.2초」. 아직 안 끝났으면 null. */
  elapsed: string | null;
  running: boolean;
  failed: boolean;
  /** Source and ordering limits of the tool rows. Empty while the turn is running. */
  toolCallsNote: string;
  /** Agent-reported guard/cancellation context, separate from the span diagnosis card. */
  toolReport: RunRecordAlert | null;
  spanObservation: ToolSpanObservation | null;
  invocationId?: string;
  lines: RunRecordLine[];
  alerts: RunRecordAlert[];
};

function countSubjects(t: Translate, lines: string[]): Map<ClassifiedSubject, number> {
  const counts = new Map<ClassifiedSubject, number>();
  for (const line of lines) {
    const subject = classifyLogLine(t, line).subject;
    counts.set(subject, (counts.get(subject) ?? 0) + 1);
  }
  return counts;
}

/** 장기 기억 주입 건수 합 — 같은 턴에 여러 줄이 올 수 있어요. */
function retrievedTotal(t: Translate, lines: string[]): number {
  let total = 0;
  for (const line of lines) {
    const classified = classifyLogLine(t, line);
    if (classified.subject === "memory.retrieved" && classified.value !== undefined) {
      total += classified.value;
    }
  }
  return total;
}

/** 첫 오류 줄의 원문 — 카드의 접힌 블록에 넣어요. */
function firstErrorRaw(t: Translate, lines: string[]): string {
  for (const line of lines) {
    const classified = classifyLogLine(t, line);
    if (classified.subject === "error.eventLoop" || classified.subject === "error.runtime") {
      return classified.detail?.[0]?.value ?? line.trim();
    }
  }
  return "";
}

export function buildRunRecordTurn(
  t: Translate,
  turn: ActivityTurn,
  observation?: ToolSpanObservation,
  declaredTools: readonly DeclaredTool[] = [],
): RunRecordTurn {
  const toolLabel = (fullName: string): string => {
    const declaration = declaredTools.find((tool) => (
      tool.kind === "agent" && tool.expected_tool_names.includes(fullName)
    ));
    return declaration?.label.trim() || splitGatewayToolName(fullName).toolName;
  };
  const id = `record-${turn.index}`;
  const counts = countSubjects(t, turn.lines);
  const lines: RunRecordLine[] = [];

  // ① 장기 기억 주입. 줄이 없는 턴은 「0건」일 수도, 관측하지 못한 것일 수도 있어서
  //    아무 줄도 만들지 않아요 — SDK 가 0건에는 로그를 남기지 않거든요.
  const retrieved = retrievedTotal(t, turn.lines);
  if (retrieved > 0) {
    lines.push({
      id: `${id}-memory-retrieved`,
      axis: "memory",
      axisLabel: "memory",
      text: t("record.line.memoryRetrieved", { count: retrieved }),
      sub: "",
    });
  }

  // ② 도구 사용 — agent 자기보고. 진행 중인 턴은 응답이 없어서 「안 썼다」고 말할 수 없어요.
  const reported = turn.state === "running"
    ? null
    : selfReportedTools(t, turn.usage, { turnFailed: turn.state === "error" });
  const callReport = turn.state === "running" ? null : selfReportedToolCalls(turn.usage);
  const calls = callReport?.calls ?? [];
  const toolCallsNote = turn.state === "running"
    ? ""
    : calls.length > 0
      ? t("record.toolCall.order")
      : reported?.kind === "tools"
        ? t("record.toolCall.summary")
        : callReport?.status === "reported"
          ? t("record.toolCall.empty")
          : t("record.toolCall.unreported");
  const toolCallsNotes = [toolCallsNote];
  if (callReport?.status === "partial" || callReport?.status === "unknown") {
    toolCallsNotes.push(t(`record.toolCall.${callReport.status}`));
  }
  if (callReport && callReport.discardedCount > 0) {
    toolCallsNotes.push(t("record.toolCall.discarded", { count: callReport.discardedCount }));
  }
  if (calls.length > 0) {
    for (const call of calls) {
      const { targetName } = splitGatewayToolName(call.tool_name);
      lines.push({
        id: `${id}-tool-call-${turn.invocationId ?? turn.index}-${call.event_id}`,
        axis: "tool",
        axisLabel: "tool",
        text: t("record.line.toolAttempt", {
          sequence: call.sequence,
          tool: toolLabel(call.tool_name),
          status: t(`record.toolCall.status.${prerequisiteNotSatisfied(call) ? "blocked" : call.status}`),
        }),
        sub: targetName,
      });
    }
  } else if (reported?.kind === "tools") {
    for (const tool of reported.tools) {
      lines.push({
        id: `${id}-tool-${tool.fullName}`,
        axis: "tool",
        axisLabel: t("record.axis.toolSummary"),
        text: tool.errorCount > 0
          ? t("record.line.toolWithErrors", {
            tool: toolLabel(tool.fullName),
            success: tool.successCount,
            errors: tool.errorCount,
          })
          : t("record.line.tool", { tool: toolLabel(tool.fullName), success: tool.successCount }),
        sub: tool.targetName,
      });
    }
  }

  // ③ 대화 저장. 같은 턴에 여러 건이 정상이라 묶어서 한 줄로 세요.
  const events = counts.get("memory.event") ?? 0;
  if (events > 0) {
    lines.push({
      id: `${id}-memory-event`,
      axis: "memory",
      axisLabel: "memory",
      text: events > 1
        ? t("record.line.memorySavedMany", { count: events })
        : t("record.line.memorySaved"),
      sub: "",
    });
  }

  // ④ 분량 — 자기보고 전체 토큰. 없으면 줄을 만들지 않아요(0 으로 그리지 않기).
  const usage = turn.state === "running"
    ? null
    : selfReportedUsage(t, turn.usage, { turnFailed: turn.state === "error" });
  if (usage?.totalTokens.value !== null && usage?.totalTokens.value !== undefined) {
    lines.push({
      id: `${id}-usage`,
      axis: "usage",
      axisLabel: t("record.axis.usage"),
      // 자리 구분을 넣어요 — 카탈로그 치환은 문자열 교체라 숫자를 그대로 두면 `16156` 로 붙어요.
      text: t("record.line.tokens", { tokens: usage.totalTokens.value.toLocaleString() }),
      sub: "",
    });
  }

  // ⑤ 종료 사유 — 정상 종료(`end_turn`)는 줄을 만들지 않아요. 비정상만 말해요.
  const stopText = usage?.limitHitText || (
    usage?.stopReasonText && usage.stopReasonText !== t("usage.stopReason.endTurn")
      ? usage.stopReasonText
      : ""
  );
  if (stopText) {
    lines.push({
      id: `${id}-stop`,
      axis: "stop",
      axisLabel: t("record.axis.stop"),
      text: stopText,
      sub: "",
    });
  }

  // ── 오류 카드는 한 장 ────────────────────────────────────────────────────────
  //
  // 한 번의 실패가 여러 흔적을 남겨요(자기보고 `errorCount` · 런타임 ERROR 로그). 우선순위대로
  // 하나만 그리고 나머지 흔적은 그 카드에 «원문» 으로 접어 붙여요.
  const errorLines = (counts.get("error.runtime") ?? 0) + (counts.get("error.eventLoop") ?? 0);
  const raw = [...new Set([
    turn.state === "error" ? turn.errorText ?? "" : "",
    errorLines > 0 ? firstErrorRaw(t, turn.lines) : "",
  ].filter(Boolean))].join("\n\n");
  const failedTools = reported?.kind === "tools"
    ? reported.tools.filter((tool) => tool.errorCount > 0)
    : [];
  const failedCalls = calls.filter((call) => call.status === "error" || call.status === "cancelled");
  const hasLaterSuccess = (attempt: InvocationToolCall) => calls.some((call) =>
    call.tool_name === attempt.tool_name
    && call.sequence > attempt.sequence
    && call.status === "success",
  );
  const prerequisites = calls.filter(prerequisiteNotSatisfied);
  const prerequisite = prerequisites.find((call) => !hasLaterSuccess(call)) ?? prerequisites[0];
  const prerequisiteRecovered = prerequisite !== undefined && hasLaterSuccess(prerequisite);
  const otherToolFailures = failedCalls.some((call) => !prerequisiteNotSatisfied(call));
  // Aggregate errors may outnumber the retained failures, including on the same tool.
  // Compare the two reports; never add their counts or infer missing attempt order.
  const aggregateOnlyFailures = failedTools.filter((tool) =>
    tool.errorCount > failedCalls.filter((call) => call.tool_name === tool.fullName).length,
  );
  const onlyRecoveredPrerequisites = prerequisiteRecovered
    && !otherToolFailures && aggregateOnlyFailures.length === 0 && turn.state !== "error";

  const alerts: RunRecordAlert[] = [];
  let toolReport: RunRecordAlert | null = null;
  const spanObservation = needsToolSpanObservation(t, turn)
    ? (observation?.phase === "observed" && !hasUsableSpanDenial(observation.response)
      ? undefined : observation) ?? (turn.invocationId
      ? { phase: "pending" } as const
      : { phase: "unobserved", reason: "invocation_scope_missing" } as const)
    : null;
  const alert = (
    id_: string,
    tone: RunRecordAlertTone,
    title: string,
    why: string,
    next: string,
  ) => { alerts.push({ id: id_, tone, title, why, next, raw }); };

  if (prerequisite !== undefined) {
    // Keep the producer's PRECEDES explanation alongside its rows, never as span evidence.
    const tool = toolLabel(prerequisite.tool_name);
    const requiredTools = (prerequisite.required_tools ?? [])
      .map(toolLabel)
      .join(", ");
    toolReport = {
      id: `${id}-report-prerequisite`,
      tone: onlyRecoveredPrerequisites ? "warn" : "error",
      title: t("record.alert.prerequisite.title"),
      why: t("record.alert.prerequisite.why", { tool, requiredTools }),
      next: [
        prerequisiteRecovered
          ? t("record.alert.prerequisite.laterSuccess", { tool })
          : t("record.alert.prerequisite.next", { requiredTools }),
        otherToolFailures ? t("record.alert.prerequisite.otherFailures") : "",
        aggregateOnlyFailures.length > 0
          ? t("record.alert.prerequisite.aggregateFailures", {
            failures: aggregateOnlyFailures.map((failedTool) =>
              t("record.alert.prerequisite.aggregateFailureCount", {
                tool: toolLabel(failedTool.fullName), errors: failedTool.errorCount,
              }),
            ).join(", "),
          })
          : "",
        turn.state === "error" ? t("record.alert.prerequisite.invocationFailed") : "",
      ].filter(Boolean).join(" "),
      raw: "",
    };
  }

  if (turn.gate === "deny") {
    alert(
      `${id}-alert-gate`, "error",
      t("record.alert.gate.title"), t("record.alert.gate.why"), t("record.alert.gate.next"),
    );
    alerts[0].source = t("record.span.gateSource");
  } else if (turn.state === "error") {
    // A transport failure is already observed, even if no runtime span can exist.
    alert(
      `${id}-alert-invoke`, "error",
      t("record.alert.invoke.title"), t("record.alert.invoke.why"), t("record.alert.invoke.next"),
    );
    alerts[0].source = t("record.span.invokeSource");
  }

  // A usable span diagnosis replaces the one card, keeping actual invocation
  // failure context. Missing spans never turn the agent's report into a span fact.
  if (spanObservation?.phase === "observed") {
    const causes: Record<string, string> = {
      human_grant_missing: "human_grant_missing",
      tool_pending_approval: "pending_approval",
      tool_not_approved: "not_requested",
    };
    const observedDenials = spanObservation.response.denials.filter((denial) =>
      denial.tool_name && denial.denial_reason,
    );
    const denial = observedDenials.find((item) => Object.hasOwn(causes, item.denial_reason));
    const cause = denial ? causes[denial.denial_reason] : null;
    alerts.splice(0);
    alert(
      `${id}-alert-span`, "warn",
      t(cause ? `record.alert.toolCause.${cause}.title` : "record.span.unconfirmedTitle"),
      [...new Set(observedDenials.map((item) => {
        const itemCause = Object.hasOwn(causes, item.denial_reason) ? causes[item.denial_reason] : null;
        return t(itemCause
          ? `record.span.cause.${itemCause}`
          : "record.span.unconfirmedWhy", { tool: toolLabel(item.tool_name) });
      }))].join(" "),
      [...new Set(observedDenials.map((item) => {
        const itemCause = Object.hasOwn(causes, item.denial_reason) ? causes[item.denial_reason] : null;
        return t(itemCause
          ? `record.alert.toolCause.${itemCause}.next`
          : "record.span.unconfirmedNext");
      }))].join(" "),
    );
    alerts[0].source = t("record.span.source");
    if (spanObservation.response.more_available) {
      alerts[0].why += ` ${t("record.span.partial")}`;
    }
    if (turn.state === "error") {
      alerts[0].next += ` ${t("record.alert.prerequisite.invocationFailed")}`;
    }
  } else if (spanObservation?.phase === "unobserved" && alerts.length === 0) {
    alert(
      `${id}-alert-unobserved`, "info",
      t("record.span.unobservedTitle"),
      t("record.span.unobservedWhy"),
      t("record.span.unobservedNext"),
    );
  }

  return {
    id,
    index: turn.index,
    prompt: turn.prompt,
    elapsed: turn.roundTripMs === null
      ? null
      : t("record.elapsed", { seconds: (turn.roundTripMs / 1000).toFixed(1) }),
    running: turn.state === "running",
    failed: turn.state === "error" || alerts.some((item) => item.tone !== "info")
      || ((!onlyRecoveredPrerequisites) && (failedCalls.length > 0 || failedTools.length > 0)),
    toolCallsNote: toolCallsNotes.filter(Boolean).join(" · "),
    toolReport,
    spanObservation,
    invocationId: turn.invocationId,
    lines,
    alerts,
  };
}

export function buildRunRecord(
  t: Translate,
  turns: ActivityTurn[],
  observations: Readonly<Record<string, ToolSpanObservation>> = {},
  declaredTools: readonly DeclaredTool[] = [],
): RunRecordTurn[] {
  return turns.map((turn) => buildRunRecordTurn(
    t, turn, turn.invocationId ? observations[turn.invocationId] : undefined, declaredTools,
  ));
}
