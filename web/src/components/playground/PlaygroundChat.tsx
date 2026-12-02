// web/src/components/playground/PlaygroundChat.tsx
"use client";

/**
 * Playground — 왼쪽 대화, 오른쪽 「이 agent 상태」 + 「실행 기록」.
 *
 * 시안: `docs/design/playground-nonexpert-ui-mockup.html` (MO-50).
 *
 * 오른쪽 패널이 답하는 질문은 네 개예요.
 * ① 어떤 **모델**로 도는지 ② 어떤 **도구**(MCP operation·내장 도구)를 쓰는지
 * ③ **기억**을 쓰는지 ④ 이 턴에 무슨 일이 있었는지(실행 기록).
 *
 * 주 사용자가 비개발자라, 선언·실체 대조를 행으로 나열하지 않고 **카드 상태 태그 하나**로
 * 접어요. 접는 것과 없애는 것은 달라서 관측하지 못한 축은 `확인 중` 으로 남아요(ADR-0037 §4).
 * 활동은 중첩 트리 대신 **축 라벨 + 명사형 한 줄**로 그려요.
 *
 * 가운데 손잡이를 끌면 좌우 폭이 바뀌고, 그 폭은 새로고침 후에도 유지돼요.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Markdown } from "@/components/ui/Markdown";
import { markdownPreview } from "@/lib/markdown";
import {
  ApiError,
  getAgentRunConfig,
  invokeAgent,
  type DeployedAgent,
} from "@/lib/api";
import {
  type ActivityTurn,
  activitySummary,
  gateFromStatus,
} from "@/lib/playground/activityTree";
import { pendingApprovalToolCount } from "@/lib/playground/agentStatus";
import {
  explainInvokeFailure,
  type InvokeFailureExplanation,
  invokeFailureRawLabel,
  invokeFailureShowsRawSeparately,
  invokeFailureText,
} from "@/lib/playground/invokeErrorMessage";
import { invokeFailureObservation } from "@/lib/playground/invokeFailureObservation";
import {
  type AgentRunConfig,
  observationRequestAction,
  observationRetryAfter,
  requestGenerationMatches,
  mergeToolAuthorization,
  type RequestGeneration,
} from "@/lib/playground/runConfig";
import { buildRunRecord } from "@/lib/playground/runRecord";
import { ROWS_SPLIT } from "@/lib/playground/splitPane";
import { cn } from "@/lib/ui";
import { AgentPicker } from "./AgentPicker";
import { AgentStatusCards } from "./AgentStatusCards";
import { RunRecord } from "./RunRecord";
import { SplitPane } from "./SplitPane";
import { useRuntimeLogs } from "./useRuntimeLogs";
import { useToolSpanObservations } from "./useToolSpanObservations";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

// 채팅 한 줄. agent 메시지는 준비중(pending)→타이핑(streaming) 단계를 거쳐요.
type ChatMsg = {
  role: "user" | "agent";
  text: string;        // 화면에 보이는 텍스트(타이핑 중엔 부분 문자열)
  pending?: boolean;   // 응답 대기 중 — 점 인디케이터 표시
  /**
   * 아직 글자를 흘리는 중인가.
   *
   * 마크다운은 **다 도착한 뒤에** 그려요. 부분 문자열을 매 tick 마다 파싱하면 표가 절반만 만들어진
   * 상태로 다시 그려지면서 행이 튀어요(12ms/글자 × 표 한 장이면 수백 번). 흘리는 동안은 원문을
   * `pre-wrap` 으로 보여주고, 끝나는 순간 한 번만 마크다운으로 바꿔요.
   */
  streaming?: boolean;
  /**
   * 호출이 실패한 경우의 사람 말 설명 + 원문. 있으면 `text` 대신 이걸 그려요.
   *
   * 원문을 «지우지» 않아요 — 접힌 블록으로 항상 도달할 수 있어요.
   */
  failure?: InvokeFailureExplanation;
};

// 응답 글자를 흘리는 속도(ms/글자). 빠르게 채워 긴 답변도 답답하지 않게.
const TYPING_MS = 12;
const OBSERVATION_CACHE_MS = 60_000;
// 실패 config를 사실로 재사용하지 않고 timestamp만 남겨요. runtime probe는 세션을 하나
// 소비하므로 반복 선택은 60초간 억제하되, 일시 장애 복구를 오래 막지 않고 수동 재조회는 열어요.
const OBSERVATION_RETRY_COOLDOWN_MS = 60_000;

// AgentCore runtimeSessionId — 최소 33자 제약이라 UUID 2개를 이어 붙여요.
function newSessionId() {
  return "agora-" + crypto.randomUUID() + crypto.randomUUID();
}

// 배포 완료 agent를 카탈로그에서 골라 대화로 테스트해요. ARN은 서버가 자동 조회해요.
export function PlaygroundChat() {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("playground");
  // 호출 실패 문구의 표는 `errors` namespace 가 소유해요(`lib/playground/invokeErrorMessage`).
  // 그 표를 여기서 베끼지 않고 그 namespace 번역기를 그대로 넘겨요 — 베끼면 두 화면이 갈라져요.
  const tErrors = useTranslations("errors");
  const [recordId, setRecordId] = useState("");
  const [selectedAgent, setSelectedAgent] = useState<DeployedAgent | null>(null);
  // 대화별 세션 ID — 최소 33자. 같은 대화 내내 유지해 컨텍스트·microVM stickiness 확보.
  const [sessionId, setSessionId] = useState(newSessionId);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [turns, setTurns] = useState<ActivityTurn[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [watching, setWatching] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<number | null>(null);

  const ready = recordId.length > 0;

  // ── 실행 구성(선언) ─────────────────────────────────────────────────
  const [config, setConfig] = useState<AgentRunConfig | null>(null);
  const [configError, setConfigError] = useState("");
  const [configLoading, setConfigLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [observedAt, setObservedAt] = useState<number | null>(null);
  const [probeRetryAfter, setProbeRetryAfter] = useState<number | null>(null);
  const observationCache = useRef(new Map<string, {
    config: AgentRunConfig;
    observedAt: number;
  }>());
  const observationRetryAfterByAgent = useRef(new Map<string, number>());

  // 어떤 agent 의 구성을 기다리는지 추적해요. 없으면 느린 A 응답이 이미 B 를 고른 화면을
  // 덮어써요(codex 리뷰). 응답을 받을 때 이 값과 비교해 늦은 응답을 버려요.
  const configGenerationRef = useRef(0);
  const configReadSequence = useRef(0);
  const configForRef = useRef<RequestGeneration>({ recordId: "", generation: 0 });

  const loadConfig = useCallback(async (
    id: string,
    probe: boolean,
    force = false,
    request = configForRef.current,
  ): Promise<boolean> => {
    if (!id) return false;
    const matchesSelection = () => requestGenerationMatches(configForRef.current, request);
    if (!matchesSelection()) return false;
    const sequence = ++configReadSequence.current;
    const isCurrent = () => matchesSelection() && sequence === configReadSequence.current;
    const cached = observationCache.current.get(id);
    const retryAfter = observationRetryAfterByAgent.current.get(id) ?? null;
    const action = observationRequestAction({
      now: Date.now(),
      successfulObservedAt: cached?.observedAt ?? null,
      retryAfter,
      successCacheMs: OBSERVATION_CACHE_MS,
      force,
    });
    if (probe && action === "reuse_success" && cached) {
      if (!isCurrent()) return false;
      setConfig(cached.config);
      setObservedAt(cached.observedAt);
      setProbeRetryAfter(null);
      setConfigError("");
      setProbing(false);
      setConfigLoading(false);
      return true;
    }
    if (probe && action === "cooldown") {
      if (!isCurrent()) return false;
      setObservedAt(null);
      setProbeRetryAfter(retryAfter);
      setConfigError("");
      setProbing(false);
      setConfigLoading(false);
      return true;
    }
    if (probe) setProbeRetryAfter(null);
    if (probe) setProbing(true);
    else setConfigLoading(true);
    try {
      const next = await getAgentRunConfig(id, probe);
      const timestamp = Date.now();
      const nextRetryAfter = probe
        ? observationRetryAfter(
          next.observed.status,
          timestamp,
          OBSERVATION_RETRY_COOLDOWN_MS,
        )
        : null;
      if (!isCurrent()) return false;
      if (probe && nextRetryAfter === null) {
        observationCache.current.set(id, { config: next, observedAt: timestamp });
        observationRetryAfterByAgent.current.delete(id);
      } else if (probe && nextRetryAfter !== null) {
        observationCache.current.delete(id);
        observationRetryAfterByAgent.current.set(id, nextRetryAfter);
      }
      setConfig(next);
      setConfigError("");
      if (probe && next.observed.status === "ok") {
        setObservedAt(timestamp);
        setProbeRetryAfter(null);
      } else if (probe && nextRetryAfter !== null) {
        setObservedAt(null);
        setProbeRetryAfter(nextRetryAfter);
      } else {
        setObservedAt(null);
      }
      return true;
    } catch (e) {
      if (!isCurrent()) return false;
      const retryAt = Date.now() + OBSERVATION_RETRY_COOLDOWN_MS;
      if (probe) {
        observationCache.current.delete(id);
        observationRetryAfterByAgent.current.set(id, retryAt);
      }
      if (probe) setProbeRetryAfter(retryAt);
      setConfigError(apiMessage(e, t("chat.configLoadFailed")));
      return false;
    } finally {
      if (isCurrent()) {
        setProbing(false);
        setConfigLoading(false);
      }
    }
  }, [t, apiMessage]);

  const refreshToolAuthorization = useCallback(async (id: string, request: RequestGeneration) => {
    const matchesSelection = () => requestGenerationMatches(configForRef.current, request);
    if (!matchesSelection()) return;
    const sequence = ++configReadSequence.current;
    const isCurrent = () => matchesSelection() && sequence === configReadSequence.current;
    // A grant/revocation in another tab must not leave a stale permission badge.
    // Cached runtime observations may contain old ledger permissions as well.
    observationCache.current.delete(id);
    setProbing(false);
    setConfigLoading(false);
    setConfig(current => current?.record_id === id ? { ...current, tool_authorization: [] } : current);
    try {
      const latest = await getAgentRunConfig(id, false);
      if (!isCurrent()) return;
      if (latest.record_id !== id) throw new Error("Run config identity mismatch");
      setConfig(current => mergeToolAuthorization(current, latest));
      setConfigError("");
    } catch (error) {
      if (isCurrent()) setConfigError(apiMessage(error, t("chat.configLoadFailed")));
    }
  }, [apiMessage, t]);

  // ── 런타임 로그 → 실행 기록 ────────────────────────────────────────
  // 새로 도착한 줄은 "지금 열려 있는 마지막 턴"에 붙여요. 로그에 턴 경계 표시가 없어서
  // 도착 순서로 배치하는 근사예요 — 정확한 span 계층은 OTEL span 을 읽어야 해요.
  const appendLines = useCallback((lines: string[]) => {
    setTurns((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      const last = next[next.length - 1];
      next[next.length - 1] = { ...last, lines: [...last.lines, ...lines] };
      return next;
    });
  }, []);

  const runtimeLogs = useRuntimeLogs({
    recordId,
    enabled: watching && ready,
    onLines: appendLines,
    // 이 대화의 세션만 읽어요 (IH-186). 안 넘기면 서버가 로그그룹 전체를 읽어서 같은
    // agent 를 동시에 쓴 다른 사용자의 줄과 공용 OTLP span 원문이 섞여 와요.
    sessionId,
  });

  const toolSpans = useToolSpanObservations(
    JSON.stringify([recordId, sessionId]), turns, t,
  );
  const records = useMemo(
    () => buildRunRecord(t, turns, toolSpans.observations, config?.declared.tools),
    [t, turns, toolSpans.observations, config],
  );
  const summary = useMemo(() => activitySummary(t, turns), [t, turns]);
  // 승인 대기 도구가 있으면 실행 기록이 힌트를 띄워요. **인과를 단정하지 않아요** — 도구 인가
  // 거부 사유는 Gateway 가 판정해서 이 화면으로 오지 않아요.
  const pendingApprovals = useMemo(() => pendingApprovalToolCount(config), [config]);

  // agent를 바꾸면 대화를 새로 시작해요 — 이력·입력·세션 ID를 전부 리셋.
  // 세션 ID까지 새로 발급하는 게 핵심이에요. 안 그러면 새 agent가 이전 agent의
  // AgentCore 세션(컨텍스트·microVM)을 물려받아, 화면만 비워도 대화가 이어져요.
  function selectAgent(agent: DeployedAgent) {
    const next = agent.record_id;
    if (next === recordId) return;
    if (typingTimer.current) {              // 타이핑 중이던 이전 응답을 멈춰요.
      clearTimeout(typingTimer.current);
      typingTimer.current = null;
    }
    setRecordId(next);
    setSelectedAgent(agent);
    setChat([]);
    setTurns([]);
    setInput("");
    setSessionId(newSessionId());
    setConfig(null);
    setConfigError("");
    setObservedAt(null);
    setProbeRetryAfter(null);
    const request = {
      recordId: next,
      generation: ++configGenerationRef.current,
    };
    configForRef.current = request;
    // 선언을 먼저 그린 뒤 selfcheck를 이어서 실행해, 느린 probe가 원장값까지 가리지 않아요.
    if (next) {
      const cached = observationCache.current.get(next);
      const action = observationRequestAction({
        now: Date.now(),
        successfulObservedAt: cached?.observedAt ?? null,
        retryAfter: observationRetryAfterByAgent.current.get(next) ?? null,
        successCacheMs: OBSERVATION_CACHE_MS,
      });
      if (action === "reuse_success") {
        void loadConfig(next, true, false, request);
      } else {
        void loadConfig(next, false, false, request).then((loaded) => {
          if (loaded && requestGenerationMatches(configForRef.current, request)) {
            void loadConfig(next, true, false, request);
          }
        });
      }
    }
  }

  // 새 메시지·타이핑 진행 때마다 맨 아래로 스크롤해요.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [chat]);

  // 마지막 agent 메시지에 도착한 full 응답을 글자 단위로 흘려보내요(가짜 스트리밍).
  function streamReply(fullText: string) {
    let i = 0;
    const tick = () => {
      i += 1;
      const done = i >= fullText.length;
      setChat((c) => {
        const next = [...c];
        const last = next[next.length - 1];
        if (last && last.role === "agent") {
          next[next.length - 1] = {
            ...last,
            text: fullText.slice(0, i),
            pending: false,
            // 마지막 tick 에서 꺼요 — 그 순간 마크다운으로 한 번 바뀌어요.
            streaming: !done,
          };
        }
        return next;
      });
      if (!done) {
        typingTimer.current = window.setTimeout(tick, TYPING_MS);
      } else {
        typingTimer.current = null;
      }
    };
    tick();
  }

  useEffect(() => () => { if (typingTimer.current) clearTimeout(typingTimer.current); }, []);

  function finishTurn(patch: Partial<ActivityTurn>) {
    setTurns((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      next[next.length - 1] = { ...next[next.length - 1], ...patch };
      return next;
    });
  }

  async function send() {
    if (!ready || !input.trim() || sending) return;
    const configRequest = { ...configForRef.current };
    const msg = input.trim();
    // user 메시지 + agent 준비중(pending) 버블을 함께 넣어요.
    setChat((c) => [...c, { role: "user", text: msg }, { role: "agent", text: "", pending: true }]);
    setTurns((prev) => [
      ...prev,
      {
        index: prev.length + 1,
        prompt: msg,
        roundTripMs: null,
        state: "running",
        gate: "unknown",
        lines: [],
      },
    ]);
    setInput("");
    setSending(true);
    // 포털 왕복만 측정해요 — 모델 지연이 아니라 브라우저→BFF→Runtime 왕복이에요.
    const startedAt = performance.now();
    try {
      const res = await invokeAgent(recordId, msg, sessionId);
      finishTurn({
        roundTripMs: performance.now() - startedAt,
        state: "done",
        invocationId: res.invocation_id,
        // 200 이면 agent-invoke 게이트를 통과한 거예요(게이트가 Runtime 호출 앞에 있어요).
        gate: gateFromStatus(null),
        // agent 자기보고 사용량 — 실행 기록이 이걸로 「이 턴이 부른 도구」와 분량을 그려요.
        // 로그 관측과 별개 출처라 한 숫자로 합치지 않아요.
        usage: res.usage,
      });
      streamReply(res.result);
    } catch (e) {
      const failure = explainInvokeFailure(tErrors, e);
      const errText = invokeFailureText(tErrors, failure);
      setChat((c) => {
        const next = [...c];
        next[next.length - 1] = {
          role: "agent",
          text: errText,
          pending: false,
          failure,
        };
        return next;
      });
      finishTurn({
        ...invokeFailureObservation(e),
        roundTripMs: performance.now() - startedAt,
        state: "error",
        // 실행 기록의 오류 카드도 원문에 도달해야 해요 — `invokeFailureText` 가 원문을 품어요.
        errorText: errText,
        gate: gateFromStatus(e instanceof ApiError ? e.status : 0),
      });
    } finally {
      setSending(false);
      void refreshToolAuthorization(recordId, configRequest);
    }
  }

  const selectedName = selectedAgent?.name ?? "";

  const chatPane = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card lg:mr-2">
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {chat.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {ready
              // 어느 agent와의 새 대화인지 알려줘요 — agent를 바꿔 대화가 비워진 직후에
              // "왜 비었는지"가 바로 읽혀요.
              ? t("chat.emptyWithAgent", { name: selectedName || t("chat.agentFallback") })
              : t("chat.emptyNoAgent")}
          </p>
        ) : (
          chat.map((m, i) => (
            <div key={i} className={m.role === "user" ? "text-right" : "text-left"}>
              {/* 실패 버블은 목록·접힌 블록을 담아서 `div` 예요(`span` 안에 두면 중첩이 깨져요). */}
              <div className={cn(
                "inline-block rounded-2xl px-4 py-2 text-sm",
                // 마크다운을 그리는 말풍선에는 `whitespace-pre-wrap` 을 걸지 않아요 — 블록 사이
                // 빈 줄이 그대로 남아 표·목록 간격이 벌어져요.
                m.role === "agent" && !m.pending && !m.failure && !m.streaming
                  ? "max-w-[95%]"
                  : "max-w-[85%] whitespace-pre-wrap",
                m.role === "user" ? "bg-blue-600 text-white" : "bg-accent text-foreground",
              )}>
                {m.pending
                  ? <TypingDots />
                  : m.failure
                    ? <InvokeFailureBubble failure={m.failure} />
                    // 사용자 입력은 마크다운으로 «해석하지 않아요» — 사람이 쓴 글자를 그대로 보여줘요.
                    : m.role === "agent" && !m.streaming
                      ? <Markdown text={m.text} />
                      : <>
                        {markdownPreview(m.text).text}
                        {markdownPreview(m.text).truncated && <span role="status" className="mt-2 block text-xs">{t("outputSafety.truncated")}</span>}
                      </>}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="flex gap-2 border-t border-border bg-slate-50/60 p-3">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) send(); }}
          placeholder={
            ready ? t("chat.inputPlaceholder") : t("chat.inputPlaceholderNoAgent")
          }
          disabled={!ready || sending}
        />
        <Button variant="primary" onClick={send} disabled={!ready || sending || !input.trim()}
          className="shrink-0 whitespace-nowrap px-5">
          {sending ? "…" : t("chat.send")}
        </Button>
      </div>
    </div>
  );

  // 상태 카드는 자기 카드에서 스크롤해요 — 실행 기록 카드와 높이를 나눠 쓰고, 가로 손잡이로
  // 그 비율을 바꿔요. 전에는 한 카드 안에 쌓여 있어서 구성이 길면 활동이 눌렸어요.
  const configCard = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card lg:ml-2">
      <div className="shrink-0 border-b border-border px-4 py-2 text-sm font-semibold text-foreground">
        {t("status.title")}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <AgentStatusCards
          config={config}
          loading={configLoading}
          error={configError}
          probing={probing}
          observedAt={observedAt}
          retryAfter={probeRetryAfter}
          onProbe={() => void loadConfig(recordId, true, true)}
        />
      </div>
    </div>
  );

  const recordCard = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card lg:ml-2">
      <div className="min-h-0 flex-1 overflow-hidden">
        <RunRecord
          onRetryObservation={toolSpans.retry}
          turns={records}
          summary={summary}
          pendingApprovalCount={pendingApprovals}
          live={watching && ready && (sending || turns.length > 0)}
          runtimeLogs={{
            ready,
            status: runtimeLogs.status,
            error: runtimeLogs.error,
            permanentlyStopped: runtimeLogs.permanentlyStopped,
            enabled: watching && ready,
            // 서버가 밝힌 「왜 전부가 아닌가」를 화면까지 실어요 (IH-186) — 안 실으면
            // 「못 찾음」이 「활동 없음」으로 읽혀요.
            reason: runtimeLogs.reason,
            moreAvailable: runtimeLogs.moreAvailable,
          }}
        />
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-border bg-slate-50/60 px-4 py-1.5">
        <button
          type="button"
          onClick={() => setWatching((v) => !v)}
          aria-pressed={watching}
          className={cn(
            "rounded px-2 py-1 text-[11px] hover:bg-accent",
            watching ? "text-muted-foreground" : "text-blue-700",
          )}
        >
          {watching ? t("watch.pause") : t("watch.resume")}
        </button>
        <span className="text-[11px] text-slate-400">
          {t("watch.pollingNote")}
        </span>
      </div>

    </div>
  );

  const activityPane = (
    <SplitPane
      spec={ROWS_SPLIT}
      first={configCard}
      second={recordCard}
      firstLabel={t("status.title")}
      secondLabel={t("record.title")}
      className="h-full gap-0"
    />
  );

  return (
    <div className="mx-auto max-w-[1400px] space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Playground</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("page.intro")}
        </p>
      </div>

      <div>
        <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
          {t("page.agentPickerLabel")}
        </label>
        <AgentPicker
          selected={selectedAgent}
          disabled={sending}
          onSelect={selectAgent}
        />
      </div>

      {/* 전체 높이를 여기서 한 번만 정해요 — 안쪽 카드는 전부 h-full 로 이걸 나눠 써요. */}
      <SplitPane
        first={chatPane}
        second={activityPane}
        firstLabel={t("pane.chat")}
        secondLabel={t("pane.rightPanel")}
        className="h-[min(78vh,820px)] min-h-[560px]"
      />
    </div>
  );
}

/**
 * 호출 실패 버블 — 사람 말 한 줄 + 처방 목록 + **접힌 원문**.
 *
 * ⚠️ 원문 블록을 지우지 마세요. 예외 문구가 진단의 유일한 단서인 경우가 있고, 이 저장소는
 * 「관측한 것을 숨기지 않는다」가 규율이에요. 모르는 예외는 `headline` 이 곧 원문이라
 * (`invokeFailureShowsRawSeparately` 가 거짓) 두 번 그리지 않아요.
 */
function InvokeFailureBubble({ failure }: { failure: InvokeFailureExplanation }) {
  // 원문 블록 제목도 `errors` namespace 소유예요.
  const tErrors = useTranslations("errors");
  return (
    <div className="text-left">
      <p className="font-medium">{failure.headline}</p>
      {failure.steps.length > 0 && (
        <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[13px] leading-relaxed">
          {failure.steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
      {invokeFailureShowsRawSeparately(failure) && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] text-muted-foreground">
            {invokeFailureRawLabel(tErrors)}
          </summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-100 p-2 text-[11px] leading-relaxed text-slate-700">
            {failure.raw}
          </pre>
        </details>
      )}
    </div>
  );
}

// 응답 준비중 표시 — 점 3개가 순차로 튀어올라 "생각 중" 느낌을 줘요.
function TypingDots() {
  const t = useTranslations("playground");
  return (
    <span className="inline-flex items-center gap-1 py-1" aria-label={t("chat.typingLabel")}>
      <span className="typing-dot" />
      <span className="typing-dot" style={{ animationDelay: "0.15s" }} />
      <span className="typing-dot" style={{ animationDelay: "0.3s" }} />
      <style>{`
        .typing-dot {
          width: 6px;
          height: 6px;
          border-radius: 9999px;
          background-color: currentColor;
          opacity: 0.4;
          animation: agora-typing 1s ease-in-out infinite;
        }
        @keyframes agora-typing {
          0%, 60%, 100% { transform: translateY(0); opacity: 0.4; }
          30% { transform: translateY(-4px); opacity: 1; }
        }
      `}</style>
    </span>
  );
}
