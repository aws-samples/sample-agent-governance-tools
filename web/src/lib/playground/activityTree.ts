/**
 * 활동 트리 — 지금 실제로 관측되는 것만으로 한 턴의 활동을 중첩 노드로 만들어요.
 *
 * **대상은 Runtime(Strands) 경로뿐이에요.** 시안에는 `HARNESS` 배지가 있지만 harness
 * 실행모드는 폐기 결정됐어요(2026-08-22). 그래서 harness 축은 넣지 않아요 — 노드 종류도,
 * 로그 분류기도 Strands + AgentCore Memory 가 내보내는 것만 다뤄요.
 *
 * 시안(`docs/design/playground-activity-tree-mockup.html`)은 지연·토큰·비용·span 계층까지
 * 그리지만, 그 값의 출처는 **OTEL span**(runtime 로그그룹의 `spans`·`otel-rt-logs` 스트림)
 * 이고 아직 Agora 가 읽지 않아요. 그래서 여기서는 만들어 채우지 않고 **미관측으로
 * 표시**해요(ADR-0037 §4).
 *
 * 오늘 관측 가능한 재료는 두 개뿐이에요.
 *
 * 1. **invoke 왕복** — 브라우저가 직접 측정한 포털 왕복 시간과 성공·실패. 모델 지연이
 *    아니라 포털→Runtime 왕복이라 라벨도 그렇게 붙여요.
 * 2. **CloudWatch 런타임 로그 라인** — 배포 컨테이너의 stdout. 두 종류가 섞여 있어요.
 *    - Strands `PrintingCallbackHandler` 의 **print** — `Tool #N: <tool_name>`
 *      (`strands/handlers/callback_handler.py:44`). 레벨·logger 접두어가 없어요. 실제
 *      배포 로그에서 확인했어요(2026-08-22, `Tool #1: weather-mcp___get_today_weather`).
 *      **이게 지금 도구 호출의 유일한 관측 경로예요.**
 *    - logging 출구(`"%(levelname)s %(name)s %(message)s"`, IH-96 로 열림). 배포 코드가
 *      레벨을 올린 logger 만 보여요:
 *      · `strands.event_loop.*` (DEBUG) — `model=<...> | streaming messages` 가 model invoke
 *      · `strands.agent.conversation_manager.*` (DEBUG) — context 관리
 *      · `bedrock_agentcore.memory.integrations.strands` (INFO, MANAGED memory 일 때) —
 *        `Retrieved N customer context items` 가 장기 기억 주입
 *      IH-96 이전에 배포된 agent 는 이 출구가 없어서 logging 줄이 아예 안 나와요 —
 *      그래서 "없음"을 "안 했음"으로 읽지 않게 미관측으로 표시해요.
 *
 * **Cedar 판정·도구 인자·도구 결과는 이 경로로 관측되지 않아요.** 그래서 관측된 tool 노드
 * 밑에 Cedar 판정을 **미관측 노드로 명시**해요 — 노드가 없으면 "판정이 없었다" 로
 * 오독되니까요. 응답 텍스트도 같은 stdout 으로 흘러나와서(같은 print 핸들러) 분류되지
 * 않은 줄로 남아요. DEBUG·INFO와 응답 출력은 활동으로 단정하지 않고 트리에서 제외하며,
 * WARNING·ERROR·CRITICAL만 진단 노드로 유지해요.
 *
 * ## authz 는 축이 두 개예요 (헤일리님 지적, 2026-08-22)
 *
 * 처음엔 authz 노드를 tool 자식으로만 뒀는데, 그러면 "Cedar 판정은 도구 호출의 하위 단계"
 * 처럼 읽혀요. 실제로 Agora 에는 **성격이 다른 두 판정**이 있어요.
 *
 * 1. **invocation 인가 — 턴의 자식.** 포털의 `enforce_agent_invoke_gate`(소유자 ·
 *    principal allowlist · group)가 Runtime 을 부르기 **전에** 내려요. Cedar 가 아니고,
 *    도구를 하나도 안 쓰는 턴에도 있어요. 판정 주인이 우리 백엔드라 통과·거부는 관측된
 *    사실이에요(사유 코드는 응답에 없어 미관측).
 * 2. **도구 인가 — tool 의 자식.** Gateway 가 Cedar 로 내려요. Agora 의 Cedar action 이
 *    **정확히 도구 operation 하나**(`AgentCore::Action::"{target}___{operation}"`,
 *    resource=Gateway, principal=agent — `identity/agent_policy_compiler.py`)라서 판정
 *    하나가 도구 호출 하나에 1:1로 대응해요. 그래서 이 자리에 붙는 게 맞아요.
 *
 * 도구 호출을 관측하지 못한 턴에는 Cedar 노드를 만들지 않아요 — 없는 도구 호출 밑에
 * 판정을 매달면 두 축이 다시 뒤섞여요.
 *
 * ## 도구 호출: 타일은 «자기보고», 트리 노드는 «로그 관측» (2026-09-06 IH-184)
 *
 * 하루 안에 두 번 바뀐 축이라 계보를 적어 둬요.
 *
 * - IH-182 (같은 날 오전): 자기보고 축을 걷고 로그 관측 하나만 남겼어요.
 * - IH-184 (같은 날 밤, 헤일리님 지시): **다시 갈랐는데 자리를 바꿨어요** — Playground 는
 *   「agent 가 말하는 것」, 어드민 감사로그는 「실제 로그」예요.
 *
 * 뒤집은 근거는 같은 날 실측이에요. **로그 관측은 구조적으로 과소집계예요** — ⑴ OTel 로그
 * exporter 가 배치 1,048,576 bytes 를 넘으면 HTTP 400 `Upload too large` 로 **그 배치를
 * 버려요**(22:08·22:15 KST 4건, 1,119,397·1,138,594 bytes 실측) ⑵ 로그 API 가 `since_ms`
 * 앞쪽을 못 봐요. 반면 자기보고는 매 턴 invoke 응답에서 와서 **세션 전체가 남아요.**
 *
 * 그래서 이 화면에서는:
 *
 * - **요약 타일 「도구 호출」 = 자기보고** (`usage.metrics.tool_metrics`).
 * - **트리의 `Tool #N:` 노드 = 로그 관측, 그대로 남겨요.** 지우지 않는 이유가 셋이에요 —
 *   ⒜ Agora 자신이 하는 유일한 «관측» 이에요 ⒝ Cedar 판정 노드가 여기 매달려요(자기보고에
 *   매달면 자기보고가 판정 근거처럼 읽혀요) ⒞ 각 노드가 이미 `출처` 상세 행으로 출처를 밝혀요.
 * - **어긋남은 자기보고 노드의 상세 «한 행»** 으로만 말해요. IH-182 가 지운 상단 배너는
 *   되살리지 않아요(항상 켜진 산문을 뺀 게 그 지시의 취지였어요).
 *
 * ⚠️ **어느 쪽도 «총계» 가 아니에요.** 자기보고는 agent 의 주장이고, 로그 관측은 하한이에요.
 * 그래서 「자기보고 없음」이 0 회로 그려지면 안 돼요 — `activityMetricValue` 가 그 자리예요.
 */

import type { InvocationUsage } from "../api/playground.ts";
/**
 * 출처 라벨 둘은 `./selfReportedTools` 가 함께 소유해요 — 한 파일에 두면 갈라질 수 없어요.
 * IH-182 가 자기보고 모듈을 걷으면서 이 상수를 여기로 옮겼는데, IH-184 로 그 모듈이 돌아와서
 * 원래 자리로 되돌렸어요. 여기서는 **재수출만** 해요(기존 import 경로를 깨지 않으려고요).
 */
export {
  LOG_OBSERVED_TOOLS_SOURCE_LABEL_KEY,
  SELF_REPORTED_TOOLS_SOURCE_LABEL_KEY,
  logObservedToolsSourceLabel,
  selfReportedToolsSourceLabel,
} from "./selfReportedTools.ts";
import {
  // `selfReportedToolsSourceLabel` 는 여기서 «쓰지» 않아요 — IH-187 으로 노드 라벨과
  // 자리표시자 문장에서 출처 표기를 걷었어요. 위의 재수출은 남겨 둬요(`ActivityTree.tsx` 의
  // 타일 호버 `title` 과 기존 import 경로가 그걸 읽어요).
  logObservedToolsSourceLabel,
  selfReportedToolLabel,
  selfReportedTools,
  selfReportedToolsFootnote,
  toolObservationDisagreement,
  type SelfReportedTools,
  type Translate,
} from "./selfReportedTools.ts";
/**
 * 토큰 축은 도구 축과 **다른 모듈**이에요. 같은 `usage` 를 읽지만 판정 규칙이 달라서
 * (누락 = 미관측, 합계 지어내지 않기) 한 파일에 섞으면 규칙이 서로를 가려요.
 */
import {
  selfReportedUsage,
  selfReportedUsageRows,
} from "./selfReportedUsage.ts";

export type { Translate };

export type ActivityKind =
  | "turn"
  | "model"
  | "memory"
  | "context"
  | "tool"
  | "authz"
  | "error"
  | "warning"
  | "app"
  | "log";

export type ActivityNode = {
  id: string;
  kind: ActivityKind;
  label: string;
  /** 배지에 찍히는 짧은 종류 표시. */
  tag: string;
  /** 오른쪽 끝 보조 정보(관측된 값만). */
  meta?: string;
  /** 관측 여부. false 면 화면이 흐리게 + "미관측" 으로 표시해요. */
  observed: boolean;
  status?: "ok" | "error" | "unknown";
  /** 노드를 열면 보이는 상세 행. */
  detail?: { key: string; value: string }[];
  /** 왜 이 값이 없는지 / 이 노드가 무슨 뜻인지. */
  note?: string;
  children: ActivityNode[];
};

/**
 * invocation 단위 인가 판정 — 이 턴을 호출할 자격이 있었는지.
 *
 * **도구별 Cedar 판정과 다른 축이에요.** 이건 포털의 agent-invoke 게이트
 * (`enforce_agent_invoke_gate` — 소유자 · principal allowlist · group)가 Runtime 을 부르기
 * **전에** 내리는 판정이고, 도구를 하나도 안 쓰는 턴에도 있어요. Cedar 는 그 뒤 Gateway 가
 * 도구 호출마다 따로 판정해요.
 */
export type InvokeGateDecision = "allow" | "deny" | "unknown";

/** 한 번의 대화 왕복. 로그 라인은 도착한 순서대로 여기 쌓여요. */
export type ActivityTurn = {
  index: number;
  prompt: string;
  /** 브라우저가 측정한 포털 왕복 ms. 아직 안 끝났으면 null. */
  roundTripMs: number | null;
  state: "running" | "done" | "error";
  errorText?: string;
  invocationId?: string;
  /** invoke 게이트 판정. 아직 모르면 `unknown`. */
  gate?: InvokeGateDecision;
  lines: string[];
  /**
   * invoke 응답이 실어 보낸 **agent 자기보고** 사용량. 로그 관측과 별개 출처예요.
   *
   * 성공 응답에만 있어요 — 실패는 `detail` 만 오는 오류 응답이라 여기 안 담겨요.
   */
  usage?: InvocationUsage;
};

/**
 * HTTP 상태로 invoke 게이트 판정을 읽어요.
 *
 * **200 과 403 만 판정을 증명해요.** 200 이면 게이트를 통과했고, 403 이면 게이트가 막았어요.
 * 그 밖의 상태는 전부 `unknown` 이에요.
 *
 * 처음엔 5xx 를 "게이트 뒤에서 깨진 것" 이라 보고 `allow` 로 뒀는데 **틀렸어요**(codex 리뷰,
 * 2026-08-22). 5xx 는 게이트 **안에서**도 날 수 있어요 — 게이트가 읽는 identity store 가
 * 죽으면 `enforce_agent_invoke_gate` 자체가 500 으로 터지고, BFF·프록시 단계의 502·503 은
 * 백엔드에 닿기도 전이에요. 그걸 `allow` 로 표시하면 **관측 불가를 통과로 보여주는**
 * ADR-0037 §4 위반이에요.
 *
 * 대가로 502 로 실패한 턴은 게이트가 미관측으로 남아요. 그걸 되찾으려면 백엔드가 판정을
 * 응답으로 **직접 알려줘야** 해요(추론이 아니라 보고) — 후속으로 분리했어요.
 */
export function gateFromStatus(status: number | null): InvokeGateDecision {
  if (status === null) return "allow"; // 200 — 게이트를 통과했어요.
  if (status === 403) return "deny";
  return "unknown";
}

const LEVELS = new Set(["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]);

/**
 * 줄 **중간**에 붙어버린 로그 레코드를 찾는 패턴.
 *
 * 왜 필요한가: `PrintingCallbackHandler` 가 응답 텍스트를 `print(data, end="")` 로 내보내서
 * 줄바꿈이 없어요. 그래서 다음에 찍히는 로그 레코드가 응답 텍스트 뒤에 그대로 붙은 채
 * CloudWatch 이벤트 하나가 돼요 — 실측(2026-08-22):
 * `천만에요! 😊DEBUG strands.event_loop._retry stop_reason=<end_turn> | ...`.
 * 앞에서만 파싱하면 이런 줄의 로그 정보를 통째로 잃어요.
 *
 * 오탐을 막으려고 logger 이름을 **알려진 최상위 네임스페이스로 제한**해요
 * (`strands`·`bedrock_agentcore`·`agent`·`main`·`uvicorn` + 점 경로). 처음엔 "점이 하나라도
 * 있는 이름" 이면 다 받았는데, 응답 텍스트가 같은 stdout 으로 나오기 때문에 **사용자가
 * 채팅에 로그처럼 생긴 문장을 쓰면 그게 진짜 활동 노드로 분류됐어요**(codex 리뷰 재현,
 * 2026-08-22: 사용자가 `DEBUG strands.event_loop.streaming model=fake | streaming messages`
 * 라고 설명하면 model.invoke 노드가 생김).
 *
 * ⚠️ **완전한 방어는 아니에요.** allowlist 안의 이름을 그대로 쓰면 여전히 통과해요. 근본
 * 해결은 응답 텍스트와 로그 레코드를 애초에 섞지 않는 것(IH-103, 생성 코드의 print 규약)
 * 이에요. 그때까지는 이 분류를 **참고 수준**으로 읽어야 해요.
 */
const EMBEDDED_RECORD =
  /(DEBUG|INFO|WARNING|ERROR|CRITICAL) ((?:strands|bedrock_agentcore|agent|main|uvicorn)(?:\.[A-Za-z0-9_]+)+) /;

/**
 * **라이브(OTel 자동계측) 포맷.** 지금 배포된 agent 가 실제로 내는 모양이에요.
 *
 * ⚠️ 이걸 놓쳐서 `model 호출` · `memory` 카운터가 **구조적으로 항상 0** 이었어요
 * (실측 2026-09-06, `cs_bot_ver3-kx0Pz7Ge71-DEFAULT`). 생성 코드는
 * `"%(levelname)s %(name)s %(message)s"` 를 기대하는데, OTel 자동계측이 root 포맷터를
 * 갈아치워서 라이브 줄은 이렇게 와요:
 *
 * ```
 * 2026-09-05 23:19:32,574 INFO [bedrock_agentcore.memory.integrations.strands.session_manager] [session_manager.py:917] [trace_id=… span_id=… resource.service.name=… trace_sampled=True] - Retrieved 5 customer context items
 * ```
 *
 * 앞의 두 경로가 둘 다 실패했어요 — 첫 토큰이 `2026-09-05` 라서 레벨 판정이 죽고,
 * `EMBEDDED_RECORD` 는 레벨 뒤에 logger 가 **바로** 오길 기대하는데 라이브는 대괄호가 끼어
 * 있어요. `parsed` 가 `null` 이면 `logger = ""` 라 memory·model 분기를 절대 못 타고 마지막
 * fallback 인 `kind: "log"` 로 떨어지고, `buildTurnNode` 의 `if (c.kind !== "log")` 가
 * 그 노드를 트리에서 빼요. `Tool #N:` 만 살아남은 이유도 이걸로 설명돼요 — 그건 `print()`
 * 라 접두어가 없어서 `TOOL_CALL` 정규식이 그대로 맞아요.
 *
 * **logger allowlist 를 안 쓰는 이유:** allowlist 는 사용자가 채팅에 로그처럼 생긴 문장을
 * 쓰는 오탐을 막으려고 붙였어요(`EMBEDDED_RECORD` 주석). 이 패턴은 `YYYY-MM-DD
 * HH:MM:SS,mmm` 전체와 `[logger]` 대괄호, 그리고 ` - ` 구분자까지 한꺼번에 요구해서 사람이
 * 우연히 쓸 문장이 아니에요. 대신 그 덕에 `httpx`·`botocore.credentials`·
 * `mcp.client.streamable_http` 처럼 점이 없거나 allowlist 밖인 logger 도 읽혀요(대부분
 * `kind: "log"` 로 떨어져 트리에는 안 들어가요).
 *
 * 응답 텍스트에 **붙어버린** 경우도 있으니(`PrintingCallbackHandler` 의 개행 없는 print)
 * 줄 맨 앞으로 앵커하지 않고 어디서든 찾아요.
 */
const OTEL_RECORD =
  /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}) (DEBUG|INFO|WARNING|ERROR|CRITICAL) \[([A-Za-z_][A-Za-z0-9_.]*)\]((?: \[[^\]\n]*\])*) - /;

export type ParsedLine = {
  level: string;
  logger: string;
  message: string;
  /**
   * 라이브 포맷에서 잘라낸 부속 정보(타임스탬프·소스 위치·trace_id 블록).
   *
   * 잘라내는 이유는 분류 정규식 중 `startsWith` 를 쓰는 것들(`Created session:` 등)이
   * 접두어 때문에 안 맞기 때문이에요. **버리지 않고 여기 담아** 상세 행으로 다시 보여줘요.
   * 옛 포맷에는 이 키가 아예 없어요.
   */
  context?: string;
};

/**
 * 배포 로그 한 줄을 `level logger message` 로 쪼개요. 포맷이 다르면(uvicorn access 등)
 * `null` — 추측해서 억지로 분류하지 않아요.
 *
 * 세 포맷을 다 읽어요: 라이브 OTel 포맷 → 응답 텍스트에 붙은 옛 레코드 → 줄 맨 앞의 옛
 * 레코드. **옛 포맷을 계속 읽어야 해요** — 다른 시점에 배포된 runtime 이 남아 있어요.
 */
export function parseLogLine(line: string): ParsedLine | null {
  const otel = parseOtelRecord(line);
  if (otel) return otel;
  const embedded = parseEmbeddedRecord(line);
  if (embedded) return embedded;
  const trimmed = line.trimStart();
  const first = trimmed.indexOf(" ");
  if (first <= 0) return null;
  const level = trimmed.slice(0, first);
  if (!LEVELS.has(level)) return null;
  const rest = trimmed.slice(first + 1).trimStart();
  const second = rest.indexOf(" ");
  if (second <= 0) return null;
  const logger = rest.slice(0, second);
  // logger 이름은 점으로 구분된 모듈 경로예요. 아니면 우리 포맷이 아니에요.
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(logger)) return null;
  return { level, logger, message: rest.slice(second + 1) };
}

function parseOtelRecord(line: string): ParsedLine | null {
  const match = OTEL_RECORD.exec(line);
  if (match === null) return null;
  const brackets = match[4].trim();
  return {
    level: match[2],
    logger: match[3],
    message: line.slice(match.index + match[0].length),
    context: brackets ? `${match[1]} ${brackets}` : match[1],
  };
}

function parseEmbeddedRecord(line: string): ParsedLine | null {
  const match = EMBEDDED_RECORD.exec(line);
  // index 0 이면 줄 맨 앞이라 일반 경로가 처리해요.
  if (match === null || match.index === 0) return null;
  return {
    level: match[1],
    logger: match[2],
    message: line.slice(match.index + match[0].length),
  };
}

/**
 * 분류 결과의 **안정적인 식별자.** 라벨은 카탈로그가 소유해서 로케일·문구 손질마다 바뀌니,
 * 소비자가 「어떤 사건인가」를 판정할 때 라벨을 비교하면 안 돼요(문구를 다듬는 순간 조용히
 * 어긋나요 — 이 저장소에서 「근사값을 신원으로 쓰지 않는다」로 이미 한 번 물린 계열이에요).
 *
 * 「실행 기록」 화면(`runRecord.ts`)이 이 값으로 memory 사건 종류를 갈라요.
 */
export type ClassifiedSubject =
  | "tool.call"
  | "model.invoke"
  | "memory.retrieved"
  | "memory.session"
  | "memory.agent"
  | "memory.other"
  | "memory.event"
  | "memory.history"
  | "memory.client"
  | "context.manage"
  | "error.eventLoop"
  | "error.runtime"
  | "warning.runtime"
  | "log.other";

export type Classified = {
  kind: ActivityKind;
  label: string;
  tag: string;
  meta?: string;
  status?: "ok" | "error" | "unknown";
  note?: string;
  detail?: { key: string; value: string }[];
  /** 사건 종류. 라벨 대신 이걸 보고 판정해요. */
  subject: ClassifiedSubject;
  /**
   * 그 줄이 실어 온 **수량 원값**(장기 기억 주입 건수·이력 조회 건수). `meta` 는 이미
   * 「5건」처럼 문구로 굳어서 숫자를 되돌릴 수 없어요.
   */
  value?: number;
};

/** Strands 세션 매니저 — 이력 «복원·등록» 쪽 줄을 내요. */
const MEMORY_LOGGER = "bedrock_agentcore.memory.integrations.strands";
/**
 * Memory 데이터플레인 클라이언트 — 실제 «쓰기·조회» 줄을 내요.
 *
 * ⚠️ 이 logger 가 목록에 없어서 **쓰기를 아무도 안 보고 있었어요.** 라이브 6시간 창에서
 * `Created event:` 가 206건 찍히는데 화면 memory 카운터는 0 이었어요(실측 2026-09-06).
 * 읽기(`session_manager`)와 쓰기(`memory.client`)는 라벨을 갈라요 — 한 이름으로 묶으면
 * 「대화가 저장됐다」와 「이력을 꺼냈다」가 한 숫자에 섞여요.
 */
const MEMORY_CLIENT_LOGGER = "bedrock_agentcore.memory.client";

/**
 * 로그 한 줄을 활동 노드 후보로 분류해요. 분류 근거는 각 라이브러리의 실제 로그
 * 문자열이에요(strands `event_loop/streaming.py`, bedrock_agentcore
 * `memory/integrations/strands/session_manager.py`).
 */
/** Strands PrintingCallbackHandler 의 도구 호출 표시. logger 접두어 없는 raw print 예요. */
const TOOL_CALL = /^Tool #(\d+):\s*(\S+)/;

/**
 * 상세 카드에 그릴 로그 행.
 *
 * 라이브 포맷은 분류를 위해 타임스탬프·소스 위치·trace_id 를 `message` 에서 떼어내요. 그
 * 정보는 진단에 쓰이니 **버리지 않고** 별도 행으로 되돌려 놔요.
 */
function logRows(
  t: Translate,
  message: string,
  parsed: ParsedLine | null,
): { key: string; value: string }[] {
  const rows = [{ key: t("detailKey.log"), value: message }];
  if (parsed?.context) {
    rows.push({ key: t("detailKey.logCoordinates"), value: parsed.context });
  }
  return rows;
}

export function classifyLogLine(t: Translate, line: string): Classified {
  const toolCall = TOOL_CALL.exec(line.trim());
  if (toolCall) {
    return {
      kind: "tool",
      label: toolCall[2],
      subject: "tool.call",
      tag: "TOOL",
      meta: `#${toolCall[1]}`,
      status: "ok",
      // ⚠️ 반복 설명 산문은 뺐어요(헤일리님 지시, 2026-09-06 — 행마다 같은 문장이 되풀이됐어요).
      // 그 자리에는 «데이터» 만 둬요: 어떤 도구를 몇 번째로 불렀나 + 출처.
      // 지운 문장이 담고 있던 사실 둘은 다른 곳에 살아 있어요 — 「인자·결과 미관측」은 아래
      // Cedar 노드의 `기록 위치` 행과 이 모듈 머리말에, 「출처가 로그 관측」은 아래 `출처` 행에요.
      detail: [
        { key: t("detailKey.source"), value: logObservedToolsSourceLabel(t) },
        {
          key: t("detailKey.call"),
          value: t("node.tool.callDetail", { tool: toolCall[2], index: toolCall[1] }),
        },
        { key: t("detailKey.log"), value: line.trim() },
      ],
    };
  }

  const parsed = parseLogLine(line);
  const message = parsed ? parsed.message : line;
  const logger = parsed?.logger ?? "";
  const level = parsed?.level ?? "";

  if (logger.startsWith("strands.event_loop") && message.includes("| streaming messages")) {
    return {
      kind: "model",
      // `model.invoke` 는 기술 식별자라 번역하지 않아요.
      label: "model.invoke",
      subject: "model.invoke",
      tag: "MODEL",
      status: "ok",
      note: t("node.model.note"),
      detail: logRows(t, message, parsed),
    };
  }

  if (logger.startsWith(MEMORY_LOGGER)) {
    const retrieved = /Retrieved\s+(\d+)\s+customer context items/.exec(message);
    if (retrieved) {
      return {
        kind: "memory",
        label: t("node.memory.retrievedLabel"),
        subject: "memory.retrieved",
        value: Number(retrieved[1]),
        tag: "MEMORY",
        meta: t("node.memory.count", { count: Number(retrieved[1]) }),
        status: "ok",
        // SDK 구현 확인(`bedrock-agentcore==1.22.0`
        // `memory/integrations/strands/session_manager.py:911-917`): 이 `logger.info` 는
        // `if all_context:` **안에** 있어요. 그래서 **0건 검색은 로그를 아예 안 남겨요** —
        // 줄이 없는 것을 「주입 0건」으로 읽으면 안 돼요. 그 공시가 문구에 들어 있어요.
        note: t("node.memory.retrievedNote"),
        detail: logRows(t, message, parsed),
      };
    }
    if (message.startsWith("Created session:")) {
      return {
        kind: "memory",
        label: t("node.memory.sessionCreatedLabel"),
        subject: "memory.session",
        tag: "MEMORY",
        status: "ok",
        detail: logRows(t, message, parsed),
      };
    }
    if (message.startsWith("Created agent:")) {
      return {
        kind: "memory",
        label: t("node.memory.agentRegisteredLabel"),
        subject: "memory.agent",
        tag: "MEMORY",
        status: "ok",
        // ⚠️ 예전 라벨은 「memory · 대화 이벤트 기록」이었고 **사실이 아니었어요.** 이 줄은
        // 세션에 agent 상태를 등록한 기록이에요 — 대화 메시지가 적혔다는 뜻이 아니에요.
        //
        // 근거 ① (SDK 구현, `bedrock-agentcore==1.22.0`
        // `memory/integrations/strands/session_manager.py:417-431`): payload 가
        // `json.dumps(session_agent.to_dict())` 이고 metadata 가 `STATE_TYPE_KEY:
        // StateType.AGENT.value` 예요. 대화 메시지가 아니라 **agent 상태 blob** 이에요.
        // 근거 ② (라이브): 메시지를 하나도 보내지 않는 `agora/selfcheck` 세션에서도 찍혀요
        // (2026-09-05 23:18:54, 세션 `agoraselfchecked…`).
        //
        // 이 경로는 `gmdp_client.create_event` 를 **직접** 불러서 `memory.client` 의 래퍼를
        // 건너뛰어요 — 그래서 아래 `Created event:` 와 개수가 1:1이 아니에요(라이브에서도
        // 23:19:38 에 event 2건 / agent 1건이었어요).
        note: t("node.memory.agentRegisteredNote"),
        detail: logRows(t, message, parsed),
      };
    }
    return {
      kind: "memory",
      label: t("node.memory.genericLabel"),
      subject: "memory.other",
      tag: "MEMORY",
      status: level === "ERROR" ? "error" : "ok",
      detail: logRows(t, message, parsed),
    };
  }

  if (logger.startsWith(MEMORY_CLIENT_LOGGER)) {
    if (message.startsWith("Created event:")) {
      return {
        kind: "memory",
        label: t("node.memory.eventWrittenLabel"),
        subject: "memory.event",
        tag: "MEMORY",
        status: level === "ERROR" ? "error" : "ok",
        // 「무엇이 담겼는지 미관측」은 과한 조심이 아니라 **정확한 진술**이에요. SDK 구현
        // 확인(`bedrock-agentcore==1.22.0`): 똑같은 `Created event: %s` 문자열을 서로 다른
        // 두 메서드가 내요 — 임의 payload 를 받는 범용 `create_event`(`memory/client.py:555`)
        // 와 `save_conversation`(`:717`). 그래서 이 줄만 보고 대화가 저장됐다고 말할 수 없어요.
        note: t("node.memory.eventWrittenNote"),
        detail: logRows(t, message, parsed),
      };
    }
    const events = /Retrieved total of\s+(\d+)\s+events/.exec(message);
    if (events) {
      return {
        kind: "memory",
        label: t("node.memory.historyReadLabel"),
        subject: "memory.history",
        value: Number(events[1]),
        tag: "MEMORY",
        meta: t("node.memory.count", { count: Number(events[1]) }),
        status: "ok",
        // 위의 장기 기억 주입과 달리 이 줄은 0건에도 찍혀요 — 그래서 `0건` 은 관측된 사실이에요.
        // SDK 구현 확인(`bedrock-agentcore==1.22.0` `memory/client.py:903`): 페이지네이션
        // 루프가 끝난 뒤 **조건 없이** 찍혀요. 두 줄의 「0」이 뜻이 다른 이유예요.
        note: t("node.memory.historyReadNote"),
        detail: logRows(t, message, parsed),
      };
    }
    return {
      kind: "memory",
      label: t("node.memory.clientLabel"),
      subject: "memory.client",
      tag: "MEMORY",
      status: level === "ERROR" ? "error" : "ok",
      detail: logRows(t, message, parsed),
    };
  }

  if (logger.startsWith("strands.agent.conversation_manager")) {
    return {
      kind: "context",
      label: t("node.context.label"),
      subject: "context.manage",
      tag: "CONTEXT",
      status: "ok",
      note: t("node.context.note"),
      detail: logRows(t, message, parsed),
    };
  }

  if (message.includes("event loop cycle failed")) {
    return {
      kind: "error",
      label: t("node.error.eventLoop"),
      subject: "error.eventLoop",
      tag: "ERROR",
      status: "error",
      detail: logRows(t, message, parsed),
    };
  }

  if (level === "ERROR" || level === "CRITICAL") {
    return {
      kind: "error",
      label: logger || t("node.error.fallback"),
      subject: "error.runtime",
      tag: "ERROR",
      status: "error",
      detail: logRows(t, message, parsed),
    };
  }

  if (level === "WARNING") {
    return {
      kind: "warning",
      label: logger || t("node.warning.fallback"),
      subject: "warning.runtime",
      tag: "WARN",
      status: "unknown",
      detail: logRows(t, message, parsed),
    };
  }

  return {
    kind: "log",
    label: logger || t("node.log.fallback"),
    subject: "log.other",
    tag: "LOG",
    detail: logRows(t, message, parsed),
  };
}

/**
 * tool 노드 밑에 매다는 Cedar 판정 노드.
 *
 * 여기 붙는 이유: Agora 의 Cedar action 이 **정확히 도구 operation 하나**예요
 * (`AgentCore::Action::"{gateway_target}___{operation}"`, resource=Gateway, principal=agent —
 * `identity/agent_policy_compiler.py`). 그래서 판정 하나가 도구 호출 하나에 1:1로 대응하고,
 * 강제 지점도 그 호출을 받는 Gateway 예요. "이 도구 호출이 왜 허용/거부됐나" 가 그 도구
 * 밑에 붙는 게 맞아요.
 *
 * 다만 값은 아직 미관측이에요 — 판정은 Gateway 가 내리고 Playground 로그 경로에 안 실려요.
 *
 * ⚠️ **장문 설명은 화면에서 뺐어요**(헤일리님 지시, 2026-09-06 — 도구 호출마다 같은 산문이
 * 되풀이됐어요). 그 문장이 주장하던 사실 셋의 처리는 이래요.
 *
 * 1. 「Cedar action 이 도구 operation 과 1:1」 — 이 주석과 모듈 머리말에 남아 있어요.
 * 2. 「판정은 Gateway 가 내려서 로그에 안 실려요 / 기록은 admin 감사 조회에 남아요」 —
 *    **데이터 행으로 옮겼어요**(`기록 위치`). 이걸 지우면 「어디서 볼 수 있나」가 사라져요.
 * 3. 「턴 전체 자격 판정은 위의 invoke 게이트」 — 두 노드의 **라벨 자체**가 이미 갈라요
 *    (`authz · Cedar (Gateway)` vs `authz · invoke 게이트`).
 */
function cedarPlaceholder(t: Translate, id: string, toolLabel: string): ActivityNode {
  return {
    id: `${id}-authz`,
    kind: "authz",
    label: t("node.authz.cedarLabel"),
    tag: "AUTHZ",
    meta: t("value.unobserved"),
    observed: false,
    status: "unknown",
    detail: [
      // `Cedar action` 은 정책 문법의 용어라 번역하지 않아요.
      { key: "Cedar action", value: toolLabel },
      { key: t("detailKey.recordedAt"), value: t("node.authz.cedarRecordedAt") },
    ],
    children: [],
  };
}

/**
 * 턴 노드 밑에 매다는 invocation 단위 인가 노드.
 *
 * Cedar 와 **다른 축**이에요 — 포털의 agent-invoke 게이트(소유자·allowlist·group)가
 * Runtime 호출 전에 내리는 판정이고, 도구를 안 쓰는 턴에도 있어요. 판정 주인이 우리
 * 백엔드라서 통과·거부는 관측된 사실이에요(사유 코드는 응답에 없어 미관측).
 *
 * ⚠️ **클릭하면 열리던 설명 박스를 없앴어요**(헤일리님 지시, 2026-09-06). `detail` 과 `note`
 * 를 둘 다 비워야 `ActivityTree` 의 `hasDetail` 이 거짓이 되어 박스가 «실제로» 안 열려요 —
 * 한쪽만 비우면 박스는 그대로 남아요. 지운 문구가 담고 있던 사실 셋의 처리는 이래요.
 *
 * 1. **통과·거부 상태** — 정보라서 `meta`(ALLOW·DENY·미관측)로 남겼어요. 판정을 못 봤을 때
 *    `observed: false` + `미관측` 이라 **미관측이 통과로 바뀌지 않아요.**
 * 2. 「판정 주인이 Cedar 가 아니다」 — 두 노드의 **라벨**이 이미 갈라요
 *    (`authz · invoke 게이트` vs `authz · Cedar (Gateway)`). 모듈 머리말에도 있어요.
 * 3. 「사유 코드 미관측(OWNER·PRINCIPAL_ALLOWED·GROUP_ALLOWED 구분 없음)」 — 우리가 **주장을
 *    줄인** 거예요. 화면은 이제 사유를 아예 말하지 않으니 없는 값을 통과로 그릴 여지도 없어요.
 */
function invokeGateNode(t: Translate, id: string, turn: ActivityTurn): ActivityNode {
  const gate = turn.gate ?? "unknown";
  const observed = gate !== "unknown";
  return {
    id: `${id}-gate`,
    kind: "authz",
    label: t("node.authz.gateLabel"),
    tag: "AUTHZ",
    // `ALLOW`·`DENY` 는 판정 코드라 번역하지 않아요. 미관측만 화면 문구예요.
    meta: gate === "allow" ? "ALLOW" : gate === "deny" ? "DENY" : t("value.unobserved"),
    observed,
    status: gate === "allow" ? "ok" : gate === "deny" ? "error" : "unknown",
    children: [],
  };
}

/**
 * 도구 호출을 하나도 «로그로» 관측하지 못한 턴에 붙이는 미관측 노드.
 *
 * ⚠️ 기존 미관측 고지 문구는 그대로 둬요 — 「안 썼다는 뜻일 수도 있고 로그가 아직 도착하지
 * 않았다는 뜻일 수도 있다」는 여전히 참이에요. 로그 API 가 `since_ms` 로 «그 시점 이후» 만
 * 가져와서(`playground/router.py` 의 logs 엔드포인트) 폴링 시작보다 앞선 턴의 줄은 영구히
 * 못 봐요.
 *
 * ⚠️ 자기보고를 «덧붙이던» 문장을 2026-09-06 에 걷었어요(헤일리님 지시 — 로그만 남겨요).
 * 그래서 이 노드의 미관측 고지가 **그 구멍을 알리는 유일한 자리** 가 됐어요. 지우지 마세요.
 */
function toolPlaceholder(
  t: Translate,
  id: string,
  declaredToolCount: number,
  reported: SelfReportedTools | null,
): ActivityNode {
  const base =
    declaredToolCount > 0
      ? t("node.toolPlaceholder.declared", { count: declaredToolCount })
      : t("node.toolPlaceholder.noneDeclared");
  // 로그로 못 봤어도 agent 가 보고했으면 그 사실을 말해요 — 「관측 못 함」과 「안 씀」을
  // 가르는 유일한 단서예요. 두 값을 한 숫자로 합치지는 않아요.
  //
  // ⚠️ 출처 이름(`agent 자기보고`)을 문장에서 뺐어요 (IH-187). 대신 **어디를 보라고**
  // 가리켜요 — 옆의 「도구 호출」 노드가 그 값의 주인이고, 그 노드의 상세 `출처` 행이 출처를
  // 밝혀요. 같은 사실을 두 노드에서 되풀이하지 않으려는 정리예요.
  const appended =
    reported?.kind === "tools"
      ? t("node.toolPlaceholder.reported", {
        count: reported.callCount,
        tools: reported.tools.map(selfReportedToolLabel).join(", "),
      })
      : "";
  return {
    id: `${id}-tool`,
    kind: "tool",
    // 로그 관측 축이라는 걸 라벨로 밝혀요. 옆의 자기보고 노드가 같은 `도구 호출` 이름을 쓰기
    // 때문에, 둘이 나란히 뜨는 턴에서 이름이 겹치면 어느 축인지 화면에서 구분되지 않아요.
    label: t("node.toolPlaceholder.label", { source: logObservedToolsSourceLabel(t) }),
    tag: "TOOL",
    meta: t("value.unobserved"),
    observed: false,
    status: "unknown",
    note: appended ? `${base} ${appended}` : base,
    // 도구 호출을 관측하지 못했으면 Cedar 판정 노드도 붙이지 않아요 — 없는 도구 호출 밑에
    // 판정을 매달면 "Cedar 는 도구 호출의 하위 단계" 로 잘못 읽혀요.
    children: [],
  };
}

/**
 * 턴 밑에 «따로» 매다는 agent 자기보고 도구 노드 (IH-184 로 복원).
 *
 * 로그 관측 노드와 **합치지 않아요.** 성질이 달라요 — 로그는 Agora 가 CloudWatch 에서 읽은
 * 관측이고, 이건 agent 가 응답에 실어 보낸 자기보고예요(`usage.metrics.tool_metrics`,
 * `source=agent_report`). 감사 화면과 같은 문구 규약을 써요.
 *
 * 어긋남은 **이 노드의 상세 한 행**으로만 말해요. IH-182 가 지운 상단 배너는 되살리지
 * 않아요 — 항상 켜진 산문을 뺀 것이 그 지시의 취지였어요.
 */
function selfReportNode(
  t: Translate,
  id: string,
  reported: SelfReportedTools,
  logObservedCalls: number,
): ActivityNode {
  const reportPresent = reported.kind !== "not_reported";
  const detail: { key: string; value: string }[] = [
    { key: t("detailKey.source"), value: selfReportedToolsFootnote(t) },
  ];
  for (const tool of reported.tools) {
    detail.push({
      // 키는 도구 이름 «데이터» 예요 — 번역 대상이 아니에요.
      key: tool.toolName,
      value: t("node.selfReport.toolValue", {
        calls: tool.callCount,
        success: tool.successCount,
        errors: tool.errorCount,
        fullName: tool.fullName,
      }),
    });
  }
  if (reported.discardedCount > 0) {
    detail.push({
      key: t("detailKey.discardedNames"),
      value: t("node.selfReport.discarded", { count: reported.discardedCount }),
    });
  }
  const disagreement = toolObservationDisagreement(t, logObservedCalls, reported);
  if (disagreement) {
    detail.push({ key: t("detailKey.sourceDisagreement"), value: disagreement });
  }
  return {
    id: `${id}-self-report`,
    kind: "tool",
    // ⚠️ 라벨에서 출처 표기를 뺐어요 (헤일리님 지시, 2026-09-07 IH-187). 어제 IH-184 는
    // `도구 호출(agent 자기보고)` 로 적었는데, 행마다 출처가 되풀이돼 읽기 어려웠어요.
    //
    // **두 축을 합친 게 아니에요.** 출처는 상세 `출처` 행에 그대로 있고(위 `detail` 의 첫
    // 행), 로그 관측 축은 별 노드로 남아 있어요. 두 축을 가르는 «식별» 은 이제 라벨이 아니라
    // 노드 id (`-self-report`) 예요 — 테스트도 id 로 찾아요. 라벨로 찾으면 문구를 다듬을
    // 때마다 규율 테스트가 같이 흔들려요.
    label: t("node.selfReport.label"),
    tag: "TOOL",
    meta: reportPresent
      ? t("node.selfReport.callCount", { count: reported.callCount })
      : reported.label,
    observed: reportPresent,
    status: reportPresent ? "ok" : "unknown",
    note: reported.detail,
    detail,
    // Cedar 판정 노드는 **로그 관측 노드** 밑에만 매달아요 — 자기보고에 매달면 자기보고가
    // 판정의 근거처럼 읽혀요.
    children: [],
  };
}


/** 한 턴을 트리 노드로 조립해요. */
export function buildTurnNode(
  t: Translate,
  turn: ActivityTurn,
  options: { declaredToolCount: number },
): ActivityNode {
  const id = `turn-${turn.index}`;
  // invocation 인가가 먼저예요 — 시간 순서로도, 읽는 순서로도 도구보다 앞이에요.
  const children: ActivityNode[] = [invokeGateNode(t, id, turn)];
  let modelSeq = 0;
  let observedTools = 0;

  turn.lines.forEach((line, i) => {
    const c = classifyLogLine(t, line);
    if (c.kind === "model") modelSeq += 1;
    if (c.kind === "tool") observedTools += 1;
    const nodeId = `${id}-l${i}`;
    const node: ActivityNode = {
      id: nodeId,
      kind: c.kind,
      label:
        c.kind === "model"
          ? t("node.model.seq", { label: c.label, seq: modelSeq })
          : c.label,
      tag: c.tag,
      meta: c.meta,
      observed: true,
      status: c.status,
      detail: c.detail,
      note: c.note,
      // 관측된 도구 호출에는 Cedar 판정 노드를 매달아요 — Cedar action 이 그 도구
      // operation 과 1:1이라 이 자리가 맞고, 값이 미관측이라는 사실을 그 자리에서 말해요.
      children: c.kind === "tool" ? [cedarPlaceholder(t, nodeId, c.label)] : [],
    };
    if (c.kind !== "log") {
      children.push(node);
    }
  });

  // 진행 중인 턴은 아직 응답이 없어서 자기보고를 «없다» 고 말할 수 없어요.
  const reported =
    turn.state === "running"
      ? null
      : selfReportedTools(t, turn.usage, { turnFailed: turn.state === "error" });

  if (observedTools === 0) {
    children.push(toolPlaceholder(t, id, options.declaredToolCount, reported));
  }
  if (reported) {
    children.push(selfReportNode(t, id, reported, observedTools));
  }

  // ⚠️ 「토큰·비용·모델 지연」 행을 2026-09-06 에 뺐다가 **2026-09-09 에 토큰만 되살렸어요**
  // (MO-38 · ADR-0123 결정 1). 뺄 때 적어 둔 사유가 틀렸거든요.
  //
  // 당시 근거: "토큰·비용·모델 지연·span 계층의 출처는 runtime 로그그룹의 OTEL span
  // (`spans`·`otel-rt-logs` 스트림)이고 Agora 는 아직 읽지 않는다." 두 군데가 틀렸어요.
  //
  // ⑴ **토큰의 출처가 span 만이 아니에요.** 생성 agent 가 A2A 응답 메타데이터로 자기보고하고
  //    (MO-33 · ADR-0065) 포털이 `usage.metrics` 로 실어 보내요. 브라우저는 그걸 이미
  //    `turn.usage` 로 **받고 있었고**, 웹 타입이 `tool_metrics` 만 이름을 붙여 놔서 렌더 코드가
  //    없었을 뿐이에요. 2026-08-25 라이브 회신 실측값이 MO-33 에 있어요.
  // ⑵ **`spans` 와 `otel-rt-logs` 는 서로 다른 OTel 시그널이에요.** 전자는 trace, 후자는 log
  //    record 고, agent별 `spans` 스트림은 2026-09-09 실측으로 **이벤트 0건**이에요. 실제 span 은
  //    계정 공용 `aws/spans` 에 있고 집계 Lambda 가 이미 읽어요.
  //
  // 되살린 건 **자기보고 토큰뿐이에요.** 비용은 단가표가 없어서(MO-42) 계속 안 그리고, 모델
  // 지연은 `RunConfigPanel` 의 선언·관측 대조가 담당해요. 도구 응답 «본문»은 여전히 span 안이고
  // 이 화면 범위 밖이에요(span body 하나가 34~72KB 이고 주입된 장기 기억까지 들어 있어서 읽기
  // 경로·크기 제한·PII 판단이 함께 필요해요, 2026-09-06 실측).
  //
  // 「포털 왕복」은 **남겨요** — 브라우저가 직접 측정한 실측값이고 agent 자기보고 실행 시간과
  // 다른 사실이에요. 두 값을 다른 라벨로 나란히 그려요.
  const detail: { key: string; value: string }[] = [
    { key: t("detailKey.prompt"), value: turn.prompt },
    {
      key: t("detailKey.roundTrip"),
      // 모델 지연이 아니라 브라우저→포털→Runtime 왕복이에요. 라벨로 구분해요.
      value:
        turn.roundTripMs === null
          ? t("value.inProgress")
          : t("value.roundTrip", { seconds: (turn.roundTripMs / 1000).toFixed(1) }),
    },
    ...selfReportedUsageRows(
      t,
      selfReportedUsage(t, turn.usage, { turnFailed: turn.state === "error" }),
    ),
  ];
  // `invocation` 은 응답 필드 이름이라 번역하지 않아요.
  if (turn.invocationId) detail.push({ key: "invocation", value: turn.invocationId });
  if (turn.errorText) detail.push({ key: t("detailKey.error"), value: turn.errorText });

  return {
    id,
    kind: "turn",
    label: t("node.turn.label", { index: turn.index }),
    tag: "TURN",
    meta:
      turn.state === "running"
        ? t("value.inProgress")
        : turn.roundTripMs === null
          ? undefined
          : `${(turn.roundTripMs / 1000).toFixed(1)}s`,
    observed: true,
    status: turn.state === "error" ? "error" : turn.state === "done" ? "ok" : "unknown",
    detail,
    children,
  };
}

export function buildActivityTree(
  t: Translate,
  turns: ActivityTurn[],
  options: { declaredToolCount: number },
): ActivityNode[] {
  return turns.map((turn) => buildTurnNode(t, turn, options));
}

/** 트리 헤더의 요약 — 관측된 것만 셈해요. */
export type ActivitySummary = {
  turnCount: number;
  modelInvokes: number;
  /** **런타임 로그로 관측한** 도구 호출 수. 자기보고와 합치지 않아요. */
  toolCalls: number;
  /**
   * agent 자기보고 도구 호출 합 (IH-184). `toolCalls` 와 **합치지 않아요** — 출처가 달라요.
   * 요약 타일이 읽는 값이에요. 로그 관측은 하한이고, 이 값은 세션 전체가 남지만 **주장**이에요.
   */
  selfReportedToolCalls: number;
  /**
   * 자기보고가 **하나라도 있었나.** 없으면 `selfReportedToolCalls` 가 0 이어도 숫자로 쓰면
   * 안 돼요 — 「보고 안 함」과 「0회 호출」은 다른 사실이에요.
   */
  selfReportedAvailable: boolean;
  memoryHits: number;
  errors: number;
};

export function activityMetricValue(
  value: number,
  sourceObservable: boolean,
): number | string {
  return sourceObservable || value > 0 ? value : "–";
}

export type RuntimeLogPollingState = {
  ready: boolean;
  enabled: boolean;
  status: string;
  error: string;
  permanentlyStopped: boolean;
  /**
   * 서버가 밝힌 「왜 이 응답이 전부가 아닌가」 (IH-186). 없으면 빈 문자열이에요.
   *
   * ⚠️ 이 값을 안 읽으면 화면이 거짓말을 해요 — `empty` + `session_stream_not_found`
   * (스트림 이름 규약이 바뀐 상태)를 「런타임 로그 관측 가능」으로 그렸어요.
   */
  reason?: string;
  /** 서버가 예산·페이지 상한에서 일찍 멈췄나. 참이면 이 응답은 **하한** 이에요. */
  moreAvailable?: boolean;
};

/**
 * 서버 사유 슬러그 → 화면 문장의 **메시지 키**. **표의 주인은 우리예요**(ADR-0113) — 서버
 * 문자열을 그대로 렌더하지 않고, 모르는 슬러그는 아무것도 렌더하지 않아요.
 *
 * 슬러그를 allowlist 로 두는 성질이 i18n 이관 뒤에도 그대로예요 — 여기 없는 슬러그는
 * `t()` 를 아예 부르지 않으니 키 이름이 화면에 새지 않아요.
 */
const LOG_REASON_MESSAGE_KEYS: Record<string, string> = {
  session_stream_not_found: "logReason.session_stream_not_found",
  session_stream_scope_truncated: "logReason.session_stream_scope_truncated",
  session_stream_read_failed: "logReason.session_stream_read_failed",
  session_stream_access_denied: "logReason.session_stream_access_denied",
  session_stream_throttled: "logReason.session_stream_throttled",
  session_stream_log_group_missing: "logReason.session_stream_log_group_missing",
  stream_origin_unobserved: "logReason.stream_origin_unobserved",
  access_denied: "logReason.access_denied",
  throttled: "logReason.throttled",
  log_group_missing: "logReason.log_group_missing",
  invalid_query: "logReason.invalid_query",
  read_failed: "logReason.read_failed",
  not_deployed: "logReason.not_deployed",
  runtime_missing: "logReason.runtime_missing",
};

/** 서버 사유의 화면 문장. 모르는 값이면 빈 문자열이에요(아무것도 주장하지 않아요). */
export function runtimeLogReasonMessage(t: Translate, reason: string | undefined): string {
  if (!reason) return "";
  const key = LOG_REASON_MESSAGE_KEYS[reason];
  return key ? t(key) : "";
}

export type RuntimeLogPollingPresentation = {
  active: boolean;
  badge: string;
  hint: string;
};

export function runtimeLogPollingPresentation(
  t: Translate,
  state: RuntimeLogPollingState,
): RuntimeLogPollingPresentation {
  if (!state.ready) {
    return {
      active: false,
      badge: t("polling.badge.idle"),
      hint: t("polling.hint.selectAgent"),
    };
  }
  if (state.permanentlyStopped) {
    return {
      active: false,
      badge: t("polling.badge.stopped"),
      hint: t("polling.hint.stopped"),
    };
  }
  if (!state.enabled) {
    return {
      active: false,
      badge: t("polling.badge.idle"),
      hint: t("polling.hint.paused"),
    };
  }
  if (state.error || state.status === "unavailable") {
    return {
      active: false,
      badge: t("polling.badge.retrying"),
      hint: t("polling.hint.retrying"),
    };
  }
  if (state.status === "not_deployed") {
    return {
      active: false,
      badge: t("polling.badge.unavailable"),
      hint: t("polling.hint.notDeployed"),
    };
  }
  if (state.status === "ok" || state.status === "empty") {
    // 서버가 사유를 실어 보냈으면 그걸 먼저 말해요 — 안 그러면 「못 찾음」이 「활동
    // 없음」으로 읽혀요(ADR-0037 §4, codex 리뷰 2026-09-07).
    const reason = runtimeLogReasonMessage(t, state.reason);
    if (reason) {
      return { active: true, badge: t("polling.badge.partial"), hint: reason };
    }
    if (state.moreAvailable) {
      return {
        active: true,
        badge: t("polling.badge.partial"),
        hint: t("polling.hint.partial"),
      };
    }
    return {
      active: true,
      badge: t("polling.badge.observing"),
      hint: t("polling.hint.observing"),
    };
  }
  return {
    active: true,
    badge: t("polling.badge.checking"),
    hint: t("polling.hint.checking"),
  };
}

/**
 * ⚠️ 셈에는 문구가 필요 없지만 `t` 를 받아요 — 분류기(`classifyLogLine`)와 자기보고 판정
 * (`selfReportedTools`)이 라벨까지 함께 만들기 때문이에요. 분류만 하는 사본을 따로 두면
 * 두 판정이 갈라질 수 있어서, 같은 함수를 그대로 쓰고 `t` 를 넘겨요.
 */
export function activitySummary(t: Translate, turns: ActivityTurn[]): ActivitySummary {
  let modelInvokes = 0;
  let toolCalls = 0;
  let selfReportedToolCalls = 0;
  let selfReportedAvailable = false;
  let memoryHits = 0;
  let errors = 0;
  for (const turn of turns) {
    for (const line of turn.lines) {
      const kind = classifyLogLine(t, line).kind;
      if (kind === "model") modelInvokes += 1;
      else if (kind === "tool") toolCalls += 1;
      else if (kind === "memory") memoryHits += 1;
      else if (kind === "error") errors += 1;
    }
    if (turn.state === "error") errors += 1;
    // 진행 중인 턴은 응답이 없어서 「보고 안 함」이라고 말할 수 없어요 — 세지 않고 넘어가요.
    if (turn.state !== "running") {
      const reported = selfReportedTools(t, turn.usage, {
        turnFailed: turn.state === "error",
      });
      if (reported.kind !== "not_reported") {
        selfReportedAvailable = true;
        selfReportedToolCalls += reported.callCount;
      }
    }
  }
  // ⚠️ 두 도구 카운터를 **합치지 않아요.** `toolCalls` 는 로그 관측이라 조회 창 앞쪽을 못 보고
  // OTel exporter 가 1 MiB 초과 배치를 버려서(2026-09-06 실측) **하한**이에요.
  // `selfReportedToolCalls` 는 세션 전체가 남지만 agent 의 **주장**이에요. 어느 쪽도 총계가
  // 아니고, 「자기보고 없음」이 0 으로 안 그려지게 하는 건 `activityMetricValue` 예요.
  return {
    turnCount: turns.length,
    modelInvokes,
    toolCalls,
    selfReportedToolCalls,
    selfReportedAvailable,
    memoryHits,
    errors,
  };
}
