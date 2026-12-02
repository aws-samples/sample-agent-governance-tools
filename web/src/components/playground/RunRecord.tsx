"use client";

/**
 * 「실행 기록」 — 비개발자용 턴별 활동 (MO-50). 활동 트리를 대신해 렌더돼요.
 *
 * 시안: `docs/design/playground-nonexpert-ui-mockup.html` §2.
 *
 * 남긴 것과 뺀 것의 근거는 그 시안 §4 예요. 요약표 5칸은 **그대로 유지**하고(헤일리님 지시,
 * 2026-09-12), 그 아래 중첩 트리를 축 라벨 + 명사형 한 줄로 바꿨어요.
 *
 * ⚠️ 지우면 안 되는 세 가지.
 * ① 요약표 `도구 호출` 칸은 **자기보고**예요(IH-184). 로그 관측 수와 합치지 않고, 출처는 호버
 *    `title` 에 남겨요.
 * ② `activityMetricValue` — 「자기보고 없음」·「로그 미관측」이 `0` 으로 그려지지 않게 하는 자리예요.
 * ③ `logObservationMessage` — 서버가 밝힌 사유를 화면이 말해야 해요(IH-186). 「못 찾음」이
 *    「활동 없음」으로 읽히면 안 돼요.
 */

import { useTranslations } from "next-intl";
import {
  activityMetricValue,
  type ActivitySummary,
  logObservedToolsSourceLabel,
  type RuntimeLogPollingState,
  runtimeLogPollingPresentation,
  runtimeLogReasonMessage,
  selfReportedToolsSourceLabel,
} from "@/lib/playground/activityTree";
import type { RunRecordAlert, RunRecordTurn } from "@/lib/playground/runRecord";
import { spanObservationReasonKey } from "@/lib/playground/toolSpanObservation";
import { cn } from "@/lib/ui";

const AXIS_CLASS: Record<string, string> = {
  memory: "bg-cyan-50 text-cyan-700",
  tool: "bg-violet-50 text-violet-700",
  usage: "bg-muted text-muted-foreground",
  stop: "bg-emerald-50 text-emerald-700",
};

const TONE_CLASS: Record<string, string> = {
  error: "border-red-200 bg-red-50 text-red-800",
  warn: "border-amber-200 bg-amber-50 text-amber-800",
  info: "border-slate-200 bg-slate-50 text-slate-700",
};

function AlertCard({ alert }: { alert: RunRecordAlert }) {
  const t = useTranslations("playground");
  return (
    <div className={cn("mx-3 mt-2 rounded-lg border px-3 py-2", TONE_CLASS[alert.tone])}>
      {alert.source && <p className="mb-1 text-[10.5px] opacity-70">{alert.source}</p>}
      <p className="text-[12.5px] font-bold">{alert.title}</p>
      <p className="mt-0.5 text-[11.5px] opacity-90">{alert.why}</p>
      <p className="mt-1 text-[11.5px] font-semibold">{alert.next}</p>
      {/* 원문은 지우지 않아요 — 예외 문구가 진단의 유일한 단서인 경우가 있어요. */}
      {alert.raw && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[10.5px] opacity-70">
            {t("record.span.rawLabel")}
          </summary>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-white/70 p-1.5 text-[10.5px] leading-relaxed">
            {alert.raw}
          </pre>
        </details>
      )}
    </div>
  );
}

function TurnCard({ turn, onRetryObservation }: {
  turn: RunRecordTurn;
  onRetryObservation: (invocationId: string) => void;
}) {
  const t = useTranslations("playground");
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border",
        turn.failed && turn.spanObservation?.phase !== "pending" ? "border-red-200" : "border-border",
      )}
    >
      <div className="flex items-center gap-2 border-b border-border bg-slate-50/70 px-3 py-2">
        <span className="shrink-0 text-[10.5px] font-bold text-muted-foreground">
          {t("record.turnLabel", { index: turn.index })}
        </span>
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-foreground">
          {turn.prompt}
        </span>
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
          {turn.running ? t("value.inProgress") : turn.elapsed}
        </span>
      </div>

      {turn.spanObservation?.phase === "pending" && (
        <div
          role="progressbar"
          aria-label={t("record.span.pending")}
          className="mx-3 mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600"
        >
          <p className="text-[12.5px]">{t("record.span.pending")}</p>
          <div aria-hidden="true" className="mt-2 h-1 overflow-hidden rounded bg-slate-200">
            <div className="h-full w-1/3 animate-pulse rounded bg-blue-500 motion-reduce:animate-none" />
          </div>
        </div>
      )}
      <div aria-live="polite">
        {turn.alerts.map((alert) => <AlertCard key={alert.id} alert={alert} />)}
        {turn.spanObservation?.phase === "unobserved" && (
          <p className="px-3 pt-2 text-[11px] text-muted-foreground">
            {t(spanObservationReasonKey(turn.spanObservation.reason))}
          </p>
        )}
      </div>
      {turn.spanObservation?.phase === "unobserved" && turn.invocationId && (
        <button
          type="button"
          onClick={() => onRetryObservation(turn.invocationId!)}
          className="mx-3 mt-2 text-xs font-medium text-primary underline"
        >
          {t("record.span.retry")}
        </button>
      )}

      {turn.toolCallsNote && (
        <p className="px-3 pt-2 text-[10.5px] text-muted-foreground">
          {turn.toolCallsNote}
        </p>
      )}

      {turn.lines.length > 0 && (
        <ul className="flex flex-col gap-1.5 px-3 py-2">
          {turn.lines.map((line) => (
            <li key={line.id} className="flex items-start gap-2 text-[12.5px]">
              <span
                className={cn(
                  "mt-px w-14 shrink-0 rounded px-1 py-0.5 text-center font-mono text-[10px] font-bold",
                  AXIS_CLASS[line.axis],
                )}
              >
                {line.axisLabel}
              </span>
              <span className="min-w-0 break-words text-slate-700">
                {line.text}
                {line.sub && (
                  <span className="mt-0.5 block break-all font-mono text-[11px] text-muted-foreground">
                    {line.sub}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {turn.toolReport && (
        <p className="px-3 pb-2 text-[11px] text-muted-foreground">
          <span className="font-semibold">{t("record.span.reportSource")}: </span>
          {turn.toolReport.why} {turn.toolReport.next}
        </p>
      )}
    </div>
  );
}

export function RunRecord({
  turns,
  summary,
  live,
  runtimeLogs,
  pendingApprovalCount,
  onRetryObservation,
}: {
  turns: RunRecordTurn[];
  summary: ActivitySummary;
  live: boolean;
  // 타입을 여기서 다시 적지 않고 계약을 그대로 써요 — 인라인으로 베끼면 서버가 새로 밝힌
  // 필드(IH-186 의 `reason`·`moreAvailable`)가 화면에 도달하지 못해요.
  runtimeLogs: RuntimeLogPollingState;
  /** 승인 대기 도구 수. 0 이면 힌트 카드를 그리지 않아요. */
  pendingApprovalCount: number;
  onRetryObservation: (invocationId: string) => void;
}) {
  const t = useTranslations("playground");
  const polling = runtimeLogPollingPresentation(t, runtimeLogs);
  const runtimeLogsObservable = (
    !runtimeLogs.error
    && (runtimeLogs.status === "ok" || runtimeLogs.status === "empty")
  );
  const logObservationMessage = runtimeLogs.permanentlyStopped
    ? t("tree.log.stopped", { error: runtimeLogs.error })
    : runtimeLogs.error
      ? t("tree.log.retrying", { error: runtimeLogs.error })
      : !runtimeLogs.enabled
        ? t("tree.log.paused")
        : runtimeLogs.status === "unavailable"
          ? t("tree.log.unavailable")
          : runtimeLogs.status === "not_deployed"
            ? t("tree.log.notDeployed")
            : runtimeLogReasonMessage(t, runtimeLogs.reason)
              // 서버가 사유를 실어 보냈으면 「관측 가능」이라고 말하면 안 돼요 —
              // `empty` + `session_stream_not_found` 를 그렇게 그리고 있었어요.
              || (runtimeLogsObservable
                ? t("tree.log.observable")
                : t("tree.log.checking"));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <span className="text-sm font-semibold text-foreground">{t("record.title")}</span>
        <span
          className={cn(
            "flex items-center gap-1.5 text-[11px]",
            polling.active ? "text-blue-700" : "text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              polling.active ? "animate-pulse bg-blue-600" : "bg-slate-300",
            )}
          />
          {live && polling.active ? t("record.live") : polling.badge}
        </span>
      </div>

      {/* 요약표 5칸 — 기존 활동 트리에서 그대로 가져와요(헤일리님 지시, 2026-09-12).
          ⚠️ `도구 호출` 칸만 출처가 달라요(자기보고). 한 숫자로 합치지 않아요. */}
      <dl className="grid grid-cols-5 border-b border-border text-center">
        {[
          { label: t("tree.tile.turns"), value: summary.turnCount, title: "" },
          {
            label: t("tree.tile.modelInvokes"),
            value: activityMetricValue(summary.modelInvokes, runtimeLogsObservable),
            title: "",
          },
          {
            label: t("tree.tile.toolCalls"),
            value: activityMetricValue(
              summary.selfReportedToolCalls,
              summary.selfReportedAvailable,
            ),
            title: t("tree.tile.toolCallsTitle", {
              selfSource: selfReportedToolsSourceLabel(t),
              logSource: logObservedToolsSourceLabel(t),
            }),
          },
          {
            label: t("tree.tile.memory"),
            value: activityMetricValue(summary.memoryHits, runtimeLogsObservable),
            title: "",
          },
          {
            label: t("tree.tile.errors"),
            value: activityMetricValue(summary.errors, runtimeLogsObservable),
            title: "",
          },
        ].map((tile) => (
          <div
            key={tile.label}
            className="border-r border-border px-1.5 py-2 last:border-r-0"
            title={tile.title || undefined}
          >
            <dd className="font-mono text-sm font-semibold text-foreground">{tile.value}</dd>
            <dt className="text-[10px] leading-tight text-muted-foreground">{tile.label}</dt>
          </div>
        ))}
      </dl>

      <div
        className={cn(
          "border-b border-border px-4 py-1.5 text-[10px]",
          runtimeLogs.error || runtimeLogs.status === "unavailable"
            ? "text-amber-700"
            : "text-slate-500",
        )}
      >
        {logObservationMessage}
        {/* 도구마다 반복되던 「Cedar 판정 미관측」 노드를 문장 하나로 압축했어요. 노드를 지우면서
            공시까지 지우면 「판정이 없었다」로 오독돼요. */}
        {" · "}{t("record.decisionAudit")}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
        {pendingApprovalCount > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
            <p className="text-[12.5px] font-bold">
              {t("record.pendingHint.title", { count: pendingApprovalCount })}
            </p>
            {/* 「그래서 이번 턴이 막혔다」고 단정하지 않아요 — 거부 사유가 이 화면에 오지 않아요. */}
            <p className="mt-0.5 text-[11.5px] opacity-90">{t("record.pendingHint.why")}</p>
            <p className="mt-1 text-[11.5px] font-semibold">{t("record.pendingHint.next")}</p>
          </div>
        )}
        {turns.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">
            {t("record.empty")}
            <br />
            <span className="text-slate-400">{polling.hint}</span>
          </p>
        ) : (
          turns.map((turn) => (
            <TurnCard key={turn.id} turn={turn} onRetryObservation={onRetryObservation} />
          ))
        )}
      </div>
    </div>
  );
}
