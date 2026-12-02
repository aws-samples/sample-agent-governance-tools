import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import type { InvocationUsage } from "../api/playground.ts";
import {
  type ActivityNode,
  type ActivityTurn,
  type Translate,
  activityMetricValue,
  activitySummary,
  buildTurnNode,
  classifyLogLine,
  gateFromStatus,
  parseLogLine,
  runtimeLogPollingPresentation,
  runtimeLogReasonMessage,
} from "./activityTree.ts";

// ── 번역기는 «실물 카탈로그» 에서 만들어요 ─────────────────────────────────────
//
// 문구가 `messages/{ko,en}/playground.json` 으로 옮겨갔으니 이 파일의 한국어 기대값은
// 카탈로그를 통해 풀려야 해요. ⚠️ **키 이름을 돌려주는 stub 을 쓰면 안 돼요** — 아래 모든
// 문장 단정이 한꺼번에 공허해져요. 없는 키는 조용히 통과하지 않고 **던져요**.
//
// 공유 helper 로 빼지 않는 건 의도예요(병행 브랜치가 같은 파일을 건드리면 충돌해요).

const CATALOG_ROOT = new URL("../../../messages/", import.meta.url);

function catalog(locale: "ko" | "en"): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`${locale}/playground.json`, CATALOG_ROOT), "utf8"),
  ) as Record<string, unknown>;
}

/** 점 경로로 카탈로그 값을 꺼내요. 없으면 `undefined` — 호출부가 판정해요. */
function catalogValue(locale: "ko" | "en", key: string): string | undefined {
  const leaf = key.split(".").reduce<unknown>(
    (node, part) =>
      node !== null && typeof node === "object"
        ? (node as Record<string, unknown>)[part]
        : undefined,
    catalog(locale),
  );
  return typeof leaf === "string" ? leaf : undefined;
}

function translator(locale: "ko" | "en"): Translate {
  return (key, values) => {
    const raw = catalogValue(locale, key);
    assert.ok(
      raw !== undefined,
      `messages/${locale}/playground.json 에 ${key} 가 없어요 — 키가 바뀌면 이 테스트가 던져요`,
    );
    let out = raw;
    for (const [name, value] of Object.entries(values ?? {})) {
      out = out.split(`{${name}}`).join(String(value));
    }
    return out;
  };
}

const t = translator("ko");

test("negative control: the translator resolves real Korean and throws on a missing key", () => {
  // 이 테스트가 이 파일의 계측기예요. 번역기가 키 이름을 돌려주기 시작하면 아래 모든 문장
  // 단정이 «초록인데 아무것도 검사하지 않는» 상태가 돼요.
  assert.equal(t("value.unobserved"), "미관측");
  assert.notEqual(t("value.unobserved"), "value.unobserved");
  assert.equal(t("node.memory.count", { count: 3 }), "3건");
  assert.throws(() => t("node.memory.thisKeyDoesNotExist"));
});

test("log-derived zero is hidden until runtime logs are observable", () => {
  assert.equal(activityMetricValue(0, false), "–");
  assert.equal(activityMetricValue(0, true), 0);
  assert.equal(activityMetricValue(3, false), 3);
  assert.equal(activityMetricValue(3, true), 3);
});

test("runtime log failure and permanent stop never claim active polling", () => {
  const retrying = runtimeLogPollingPresentation(t, {
    ready: true,
    enabled: true,
    status: "ok",
    error: "CloudWatch 500",
    permanentlyStopped: false,
  });
  assert.equal(retrying.badge, "재시도 중");
  assert.doesNotMatch(retrying.hint, /4초마다 읽어/);

  const stopped = runtimeLogPollingPresentation(t, {
    ready: true,
    enabled: true,
    status: "ok",
    error: "권한이 없어요",
    permanentlyStopped: true,
  });
  assert.equal(stopped.badge, "관측 중단");
  assert.doesNotMatch(stopped.hint, /4초마다 읽어/);

  const unavailable = runtimeLogPollingPresentation(t, {
    ready: true,
    enabled: true,
    status: "unavailable",
    error: "",
    permanentlyStopped: false,
  });
  assert.equal(unavailable.badge, "재시도 중");
  assert.doesNotMatch(unavailable.hint, /4초마다 읽어/);
});

test("runtime log success retains the four-second polling guidance", () => {
  const presentation = runtimeLogPollingPresentation(t, {
    ready: true,
    enabled: true,
    status: "empty",
    error: "",
    permanentlyStopped: false,
  });

  assert.equal(presentation.badge, "로그 관측 중");
  assert.match(presentation.hint, /4초마다 읽어/);
});

// 위 두 테스트의 `doesNotMatch` 는 **ko 값만** 검사해요 — 같은 거짓 주장을 영어로 쓰면
// 그냥 통과하거든요. 그래서 금지를 카탈로그로 옮겨 두 로케일에 함께 걸어요. 기준은
// 「4초 주장은 «건강한» 힌트 키 하나에만 있어야 한다」예요(그 키는 그 문장을 **가져야** 해요).
const FOUR_SECOND_CLAIM = { ko: /4\s*초/, en: /\b(?:every\s+)?4\s*seconds?\b/i };
const HEALTHY_HINT_KEY = "playground.hint.observing";

function hintEntries(locale: "ko" | "en"): [string, string][] {
  const hints = (catalog(locale).polling as Record<string, Record<string, string>>).hint;
  return Object.entries(hints).map(([name, value]) => [`playground.hint.${name}`, value]);
}

test("the 4-second polling claim lives in exactly one catalog key, in both locales", () => {
  for (const locale of ["ko", "en"] as const) {
    const entries = hintEntries(locale);
    assert.ok(entries.length >= 7, `${locale}: 힌트 키가 ${entries.length}개뿐 — 스캔이 비었어요`);
    const claiming = entries
      .filter(([, value]) => FOUR_SECOND_CLAIM[locale].test(value))
      .map(([key]) => key);
    assert.deepEqual(
      claiming,
      [HEALTHY_HINT_KEY],
      `${locale}: 4초 주장이 건강한 힌트 밖에 있거나(폴링이 멈춘 화면에 거짓) 사라졌어요`,
    );
  }
});

test("negative control: the 4-second ban trips on a planted claim in a stopped hint", () => {
  // 심은 위반 — 이 정규식이 실제로 이빨을 가졌는지 확인해요.
  const planted: [string, string][] = [
    ["playground.hint.stopped", "관측이 멈췄지만 런타임 로그는 4초마다 읽어요."],
    ["playground.hint.observing", "런타임 로그를 4초마다 읽어요."],
  ];
  assert.deepEqual(
    planted.filter(([, v]) => FOUR_SECOND_CLAIM.ko.test(v)).map(([k]) => k),
    ["playground.hint.stopped", HEALTHY_HINT_KEY],
  );
  const plantedEn: [string, string][] = [
    ["playground.hint.retrying", "The query failed; logs are still read every 4 seconds."],
  ];
  assert.deepEqual(
    plantedEn.filter(([, v]) => FOUR_SECOND_CLAIM.en.test(v)).map(([k]) => k),
    ["playground.hint.retrying"],
  );
  // 그리고 정상 문구는 지나쳐야 해요 — 너무 넓은 금지는 다음 사람이 지워요.
  assert.equal(FOUR_SECOND_CLAIM.ko.test("로그 관측이 중단돼 새 활동을 추가할 수 없어요."), false);
  assert.equal(
    FOUR_SECOND_CLAIM.en.test("Log observation stopped, so no new activity can be added."),
    false,
  );
});

// 실제 배포 로그 포맷은 `"%(levelname)s %(name)s %(message)s"` 예요(scaffold basicConfig).
// 아래 세 줄은 실 배포 로그에서 그대로 가져온 형태예요(2026-08-22, `0822-restore-verify`).
const MODEL_LINE =
  "DEBUG strands.event_loop.streaming model=<<strands.models.bedrock.BedrockModel object at 0xffff8dafd070>> | streaming messages";
const MEMORY_LINE =
  "INFO bedrock_agentcore.memory.integrations.strands.session_manager Retrieved 3 customer context items";
const CONTEXT_LINE =
  "DEBUG strands.agent.conversation_manager.sliding_window_conversation_manager message_count=<2>, window_size=<40> | skipping context reduction";
const FAIL_LINE =
  "ERROR strands.event_loop.event_loop exception=<AttributeError> | event loop cycle failed";

test("parseLogLine splits the deployed log format", () => {
  assert.deepEqual(parseLogLine("INFO agent.core restored conversation repaired: 6 -> 4"), {
    level: "INFO",
    logger: "agent.core",
    message: "restored conversation repaired: 6 -> 4",
  });
});

test("parseLogLine recovers a log record glued onto response text", () => {
  // 실측(2026-08-22): PrintingCallbackHandler 의 print(data, end="") 가 줄바꿈을 안 남겨서
  // 다음 로그 레코드가 응답 텍스트 뒤에 붙은 채 CloudWatch 이벤트 하나가 돼요.
  assert.deepEqual(
    parseLogLine(
      "천만에요! 😊DEBUG strands.event_loop._retry stop_reason=<end_turn> | model call succeeded",
    ),
    {
      level: "DEBUG",
      logger: "strands.event_loop._retry",
      message: "stop_reason=<end_turn> | model call succeeded",
    },
  );
});

test("a glued streaming record is still observed as a model invoke", () => {
  const c = classifyLogLine(
    t,
    "ORCA-3388DEBUG strands.event_loop.streaming model=<<strands.models.bedrock.BedrockModel object at 0xffff8dafd070>> | streaming messages",
  );
  assert.equal(c.kind, "model");
});

test("prose is not mistaken for a log record without a dotted logger name", () => {
  // 사람 문장 안의 대문자 단어가 로그로 오인되면 안 돼요.
  assert.equal(parseLogLine("결과는 ERROR 상태였어요"), null);
  assert.equal(parseLogLine("보고서 INFO section 참고"), null);
});

test("parseLogLine refuses lines that are not our format", () => {
  // uvicorn access 로그처럼 포맷이 다른 줄은 억지로 쪼개지 않아요.
  assert.equal(parseLogLine('127.0.0.1 - "POST / HTTP/1.1" 200'), null);
  assert.equal(parseLogLine("INFO:     Started server process"), null);
  assert.equal(parseLogLine(""), null);
});

test("a strands streaming line is observed as a model invoke", () => {
  const c = classifyLogLine(t, MODEL_LINE);
  assert.equal(c.kind, "model");
  assert.equal(c.status, "ok");
  // 모델 ID 는 이 줄에 없어요 — note 가 그 사실을 말해야 해요.
  assert.match(c.note ?? "", /모델 ID/);
});

test("a memory retrieval line carries the observed hit count", () => {
  const c = classifyLogLine(t, MEMORY_LINE);
  assert.equal(c.kind, "memory");
  assert.equal(c.meta, "3건");
});

test("memory session and agent-registration lines are labelled distinctly", () => {
  const created = classifyLogLine(
    t,
    "INFO bedrock_agentcore.memory.integrations.strands.session_manager Created session: agora-abc with event: 0001",
  );
  assert.equal(created.label, "memory · 세션 생성");
  const registered = classifyLogLine(
    t,
    "INFO bedrock_agentcore.memory.integrations.strands.session_manager Created agent: default in session: agora-abc with event 0002",
  );
  // ⚠️ 라벨 정정(2026-09-06). 예전엔 「memory · 대화 이벤트 기록」이었고 **사실이 아니었어요.**
  // SDK 구현 확인(`bedrock-agentcore==1.22.0`
  // `memory/integrations/strands/session_manager.py:417-431`): payload 가
  // `json.dumps(session_agent.to_dict())` + metadata `STATE_TYPE_KEY: StateType.AGENT.value`
  // 라서 대화 메시지가 아니라 agent 상태 blob 이에요. 라이브로도 확인했어요 — 메시지를 하나도
  // 보내지 않는 `agora/selfcheck` 세션에서 찍혀요(2026-09-05 23:18:54, `agoraselfchecked…`).
  assert.equal(registered.label, "memory · 세션에 agent 등록");
  assert.notEqual(registered.label, "memory · 대화 이벤트 기록");
  assert.match(registered.note ?? "", /대화 메시지가 저장됐다는 뜻은 아니에요/);
});

test("a memory write failure is an observed memory error, not silence", () => {
  // 실측: 413 으로 Memory 쓰기가 실패한 줄이에요(IH-93 계열).
  const c = classifyLogLine(
    t,
    "ERROR bedrock_agentcore.memory.integrations.strands.session_manager Failed to create message in AgentCore Memory: An error occurred (413)",
  );
  assert.equal(c.kind, "memory");
  assert.equal(c.status, "error");
});

test("conversation manager and failure lines get their own kinds", () => {
  assert.equal(classifyLogLine(t, CONTEXT_LINE).kind, "context");
  const failure = classifyLogLine(t, FAIL_LINE);
  assert.equal(failure.kind, "error");
  assert.equal(failure.status, "error");
});

test("warnings stay warnings and unknown lines fall back to plain logs", () => {
  assert.equal(
    classifyLogLine(t, "WARNING agent.tools MCP 토큰 발급 실패: boom").kind,
    "warning",
  );
  assert.equal(classifyLogLine(t, "DEBUG some.other.module noise").kind, "log");
  assert.equal(classifyLogLine(t, "raw text with no level").kind, "log");
});

function turn(overrides: Partial<ActivityTurn> = {}): ActivityTurn {
  return {
    index: 1,
    prompt: "안녕",
    roundTripMs: 2200,
    state: "done",
    lines: [],
    ...overrides,
  };
}

function find(node: ActivityNode, kind: string): ActivityNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const hit = find(child, kind);
    if (hit) return hit;
  }
  return undefined;
}

test("a turn node reports the client-measured round trip, not model latency", () => {
  const node = buildTurnNode(t, turn(), { declaredToolCount: 0 });
  const roundTrip = node.detail?.find((row) => row.key === "포털 왕복");
  assert.equal(roundTrip?.value, "2.2s (클라이언트 측정)");
});

test("the cost and model-latency rows stay gone, and no value is invented for them", () => {
  // 2026-09-06 에 「토큰·비용·모델 지연」 한 행을 지웠고, 2026-09-09 에 **토큰만** 되살렸어요
  // (MO-38 · ADR-0123 결정 1). 토큰은 이제 계산할 수 없는 값이 아니에요 — agent 가 자기보고하고
  // invoke 응답이 실어 보내요. 비용은 단가표가 없어서(MO-42), 모델 지연은 `RunConfigPanel` 이
  // 선언·관측 대조로 담당해서 여전히 이 화면 밖이에요.
  const node = buildTurnNode(t, turn(), { declaredToolCount: 2 });
  const keys = node.detail?.map((row) => row.key) ?? [];
  assert.ok(keys.length > 0, "계측기 — 상세 행이 아예 없으면 아래 단정이 공허해요");
  assert.ok(
    !keys.includes("토큰·비용·모델 지연"),
    "지운 「토큰·비용·모델 지연」 합침 행이 돌아왔어요",
  );
  // ⚠️ **칸을 지운 것과 0 으로 채운 것은 다른 사실이에요.** 비용·모델 지연에는 0·`-`·`미관측`
  // 어느 것도 넣지 않았는지 확인해요.
  assert.ok(
    !keys.some((key) => /비용|모델 지연/.test(key)),
    "비용·모델 지연 칸이 되살아났어요",
  );
});

test("the token rows are back and carry the self-reported numbers", () => {
  // 되살린 쪽의 **양성** 단정이에요. 위 금지만 두면 「토큰도 계속 없음」 상태로 조용히 되돌아가요.
  // 값은 2026-08-25 라이브 회신 실측(MO-33).
  const node = buildTurnNode(
    t,
    turn({
      usage: {
        status: "observed",
        source: "agent_report",
        reason: null,
        remediation: null,
        metrics: {
          input_tokens: 2062,
          output_tokens: 148,
          total_tokens: 2210,
          latency_ms: 6062,
        },
      },
    }),
    { declaredToolCount: 2 },
  );
  const rows = new Map((node.detail ?? []).map((r) => [r.key, r.value]));
  assert.equal(rows.get("입력 토큰"), "2,062", "입력 토큰 행이 없어요 — 자기보고 렌더가 빠졌어요");
  assert.equal(rows.get("출력 토큰"), "148");
  assert.equal(rows.get("전체 토큰"), "2,210");
  // agent 실행 시간은 포털 왕복과 **다른 행** 이어야 해요(같은 칸에 섞으면 의미가 뒤섞여요).
  assert.equal(rows.get("agent 실행 시간"), "6.1s (agent 자기보고)");
  assert.equal(rows.get("포털 왕복"), "2.2s (클라이언트 측정)");
});

test("a turn with no usage report says so instead of printing zero tokens", () => {
  const rows = new Map(
    (buildTurnNode(t, turn(), { declaredToolCount: 2 }).detail ?? []).map((r) => [
      r.key,
      r.value,
    ]),
  );
  assert.ok(rows.has("토큰"), "사유 행이 없어요");
  assert.equal(rows.has("입력 토큰"), false, "보고가 없는데 숫자 칸을 그렸어요");
  assert.equal(/(^|[^0-9])0([^0-9]|$)/.test(rows.get("토큰") ?? ""), false);
});

// 위 단정은 **ko 로 풀린 행 이름** 만 봐요. 상세 행 이름의 주인은 카탈로그의 `detailKey.*` 와
// `usage.detailKey.*` 이니, 같은 칸이 영어로만 되살아나는 길을 여기서 막아요(DEFERRED_CLAIMS
// `uncomputed-cost-latency-row` 가 요구한 「turn detail-row label 키에만」 범위예요).
//
// ⚠️ 토큰은 이 금지에서 **뺐어요**(MO-38). 대신 위의 양성 단정이 그 행의 존재를 지켜요.
const UNCOMPUTED_ROW = {
  ko: /비용|모델 지연/,
  en: /\bcost\b|\bmodel latenc(?:y|ies)\b/i,
};

function detailRowLabels(locale: "ko" | "en"): [string, string][] {
  const c = catalog(locale) as Record<string, unknown>;
  const flat = c.detailKey as Record<string, string>;
  const usage = (c.usage as Record<string, unknown> | undefined)?.detailKey as
    | Record<string, string>
    | undefined;
  return [
    ...Object.entries(flat).map(([k, v]) => [`detailKey.${k}`, v] as [string, string]),
    ...Object.entries(usage ?? {}).map(
      ([k, v]) => [`usage.detailKey.${k}`, v] as [string, string],
    ),
  ];
}

test("no turn detail-row label names cost or model latency — in either locale", () => {
  for (const locale of ["ko", "en"] as const) {
    const names = detailRowLabels(locale);
    // 두 묶음을 다 훑는지 계측해요. `usage.detailKey` 를 빼먹으면 스캔이 절반만 돌아요.
    assert.ok(names.length >= 15, `${locale}: 행 이름이 ${names.length}개뿐 — 스캔이 비었어요`);
    assert.ok(
      names.some(([key]) => key.startsWith("usage.detailKey.")),
      `${locale}: usage.detailKey 를 스캔하지 않았어요`,
    );
    assert.deepEqual(
      names.filter(([, value]) => UNCOMPUTED_ROW[locale].test(value)).map(([key]) => key),
      [],
      `${locale}: 계산할 수 없는 값의 행 이름이 돌아왔어요`,
    );
  }
});

test("negative control: the uncomputed-row ban trips on a planted row label", () => {
  assert.equal(UNCOMPUTED_ROW.ko.test("추정 비용"), true);
  assert.equal(UNCOMPUTED_ROW.ko.test("모델 지연"), true);
  assert.equal(UNCOMPUTED_ROW.en.test("Estimated cost"), true);
  assert.equal(UNCOMPUTED_ROW.en.test("Model latency"), true);
  // 되살린 토큰 행과 정상 행 이름은 지나쳐야 해요.
  assert.equal(UNCOMPUTED_ROW.ko.test("입력 토큰"), false);
  assert.equal(UNCOMPUTED_ROW.ko.test("agent 실행 시간"), false);
  assert.equal(UNCOMPUTED_ROW.en.test("Input tokens"), false);
  assert.equal(UNCOMPUTED_ROW.en.test("Agent run time"), false);
});

test("over-removal guard — the client-measured round trip must survive", () => {
  // 「포털 왕복」은 브라우저가 직접 «측정한» 실측값이고 모델 지연과 다른 사실이에요.
  // 위 삭제를 확장해서 이걸 같이 지우면 안 돼요.
  const node = buildTurnNode(t, turn(), { declaredToolCount: 2 });
  const row = node.detail?.find((r) => r.key === "포털 왕복");
  assert.equal(row?.value, "2.2s (클라이언트 측정)");
});

test("observed log lines become nested nodes under the turn", () => {
  const node = buildTurnNode(
    t,
    turn({ lines: [MODEL_LINE, MEMORY_LINE, MODEL_LINE] }),
    { declaredToolCount: 1 },
  );
  const models = node.children.filter((child) => child.kind === "model");
  assert.equal(models.length, 2);
  assert.match(models[0].label, /1회차/);
  assert.match(models[1].label, /2회차/);
  assert.ok(node.children.some((child) => child.kind === "memory"));
});

test("a Strands 'Tool #N' print line is an observed tool call", () => {
  // 실 배포 로그에서 확인한 형태예요(2026-08-22). logger 접두어가 없는 raw print 라
  // 레벨 파싱과 별개 경로로 잡아야 해요.
  const c = classifyLogLine(t, "Tool #1: weather-mcp___get_today_weather");
  assert.equal(c.kind, "tool");
  assert.equal(c.label, "weather-mcp___get_today_weather");
  assert.equal(c.meta, "#1");
  assert.equal(c.status, "ok");
});

test("an observed tool call hangs the Cedar decision under it", () => {
  // Agora 의 Cedar action 은 도구 operation 하나와 1:1이라(agent_policy_compiler) 이 자리가 맞아요.
  const node = buildTurnNode(
    t,
    turn({ lines: ["Tool #1: weather-mcp___get_today_weather"] }),
    { declaredToolCount: 2 },
  );
  const tool = node.children.find((child) => child.kind === "tool");
  assert.ok(tool);
  assert.equal(tool.observed, true);
  const cedar = tool.children[0];
  assert.equal(cedar.kind, "authz");
  assert.match(cedar.label, /Cedar/);
  assert.equal(cedar.observed, false);
  assert.equal(cedar.meta, "미관측");
  // 반복 산문은 뺐고(UI 요구사항), 그 문장이 담고 있던 「어디서 볼 수 있나」는
  // **데이터 행으로 옮겼어요.** 이 행을 지우면 그 사실이 사라져요.
  assert.deepEqual(cedar.detail, [
    { key: "Cedar action", value: "weather-mcp___get_today_weather" },
    { key: "기록 위치", value: "admin 감사 조회" },
  ]);
  assert.equal(cedar.note, undefined, "지운 Cedar 장문 설명이 돌아왔어요");
  // 도구를 관측했으면 미관측 자리표시자는 붙지 않아요. 대신 IH-184 로 **자기보고 노드가
  // 따로** 붙어요 — 두 출처를 나란히 두고 합치지 않는다는 규율이에요.
  const toolNodes = node.children.filter((child) => child.kind === "tool");
  // IH-187: 자기보고 노드 라벨에서 출처 표기를 걷었어요. 두 축을 가르는 «식별» 은 라벨이
  // 아니라 노드 id 예요 — 아래 `-self-report` 단정이 그 규율의 자리예요.
  assert.deepEqual(
    toolNodes.map((child) => child.label),
    ["weather-mcp___get_today_weather", "도구 호출"],
  );
  assert.ok(
    toolNodes[1].id.endsWith("-self-report"),
    "자기보고 노드가 로그 관측 노드와 합쳐졌어요",
  );
  // ⭐ Cedar 판정은 **로그 관측 노드** 밑에만 매달려요. 자기보고에 매달면 자기보고가 판정의
  //    근거처럼 읽혀요 — 그 구분이 이 테스트의 알맹이예요.
  const selfNode = toolNodes[1];
  assert.deepEqual(selfNode.children, [], "Cedar 노드가 자기보고에 매달렸어요");
});

test("invocation authorization is a turn child, not a tool sub-step", () => {
  // 도구를 하나도 안 쓴 턴에도 invoke 게이트 판정은 있어요 — 두 축이 다른 이유예요.
  const node = buildTurnNode(t, turn({ gate: "allow" }), { declaredToolCount: 0 });
  const gate = node.children.find((child) => child.kind === "authz");
  assert.ok(gate);
  assert.match(gate.label, /invoke 게이트/);
  assert.equal(gate.observed, true);
  assert.equal(gate.meta, "ALLOW");
  assert.equal(gate.status, "ok");
  // 순서: 인가가 도구보다 앞이에요.
  assert.equal(node.children[0].kind, "authz");
});

test("the invoke gate no longer opens an explanation box when clicked", () => {
  // UI 요구사항(2026-09-06) — 「클릭시 나오는 박스 삭제」.
  // `ActivityTree` 의 `hasDetail = detail?.length > 0 || Boolean(note)` 라서 **둘 다** 비어야
  // 박스가 실제로 안 열려요. 한쪽만 비우면 박스는 그대로 남아요.
  for (const gateDecision of ["allow", "deny", "unknown"] as const) {
    const node = buildTurnNode(t, turn({ gate: gateDecision, state: "done" }), {
      declaredToolCount: 1,
    });
    const gate = node.children.find((child) => child.label.includes("invoke 게이트"));
    assert.ok(gate, "계측기 — invoke 게이트 노드 자체는 남아 있어야 해요");
    assert.equal(gate.detail, undefined, `${gateDecision}: 지운 상세 행이 돌아왔어요`);
    assert.equal(gate.note, undefined, `${gateDecision}: 지운 장문 설명이 돌아왔어요`);
  }
});

test("over-removal guard — the gate decision itself is still shown", () => {
  // 상태는 «정보» 라서 남겨요. 그리고 판정을 못 봤을 때 통과로 바뀌면 안 돼요.
  const allow = buildTurnNode(t, turn({ gate: "allow" }), { declaredToolCount: 0 });
  assert.equal(allow.children[0].meta, "ALLOW");
  const deny = buildTurnNode(t, turn({ gate: "deny" }), { declaredToolCount: 0 });
  assert.equal(deny.children[0].meta, "DENY");
  const unknown = buildTurnNode(t, turn({ gate: "unknown" }), { declaredToolCount: 0 });
  assert.equal(unknown.children[0].meta, "미관측");
  assert.equal(unknown.children[0].observed, false);
  assert.notEqual(unknown.children[0].meta, "ALLOW");
});

test("a denied turn shows the gate decision as the failure point", () => {
  const node = buildTurnNode(
    t,
    turn({ gate: "deny", state: "error" }),
    { declaredToolCount: 1 },
  );
  const gate = node.children.find((child) => child.kind === "authz");
  assert.equal(gate?.meta, "DENY");
  assert.equal(gate?.status, "error");
});

test("a turn that never reached the gate is unobserved, not a pass", () => {
  const node = buildTurnNode(t, turn({ gate: "unknown" }), { declaredToolCount: 1 });
  const gate = node.children.find((child) => child.kind === "authz");
  assert.equal(gate?.observed, false);
  assert.equal(gate?.meta, "미관측");
  // 설명 산문은 지웠지만 «미관측» 이라는 주장은 그대로예요 — 통과로 바뀌지 않았어요.
  assert.notEqual(gate?.status, "ok");
});

test("only 200 and 403 prove a gate decision; everything else is unknown", () => {
  assert.equal(gateFromStatus(null), "allow");   // 200 — 게이트를 통과했어요
  assert.equal(gateFromStatus(403), "deny");
  // 5xx 를 통과로 세면 안 돼요 — 게이트 **안에서**도 500 이 날 수 있고(identity store 장애),
  // BFF·프록시의 502·503 은 백엔드에 닿기도 전이에요. 관측 불가를 통과로 표시하면
  // ADR-0037 §4 위반이에요(codex 리뷰 지적).
  assert.equal(gateFromStatus(500), "unknown");
  assert.equal(gateFromStatus(502), "unknown");
  assert.equal(gateFromStatus(503), "unknown");
  // 게이트 앞에서 걸린 4xx 도 판정 자체가 없어요.
  assert.equal(gateFromStatus(404), "unknown");
  assert.equal(gateFromStatus(409), "unknown");
  assert.equal(gateFromStatus(413), "unknown");
  assert.equal(gateFromStatus(422), "unknown");
});

test("chat text that looks like a log record is not classified as activity", () => {
  // 응답 텍스트가 로그와 같은 stdout 으로 나오기 때문에, 사용자가 로그처럼 생긴 문장을 쓰면
  // 그게 진짜 활동 노드로 분류됐어요(codex 리뷰 재현). logger allowlist 로 좁혔어요.
  assert.equal(
    classifyLogLine(t, "사용자에게 DEBUG my.fake.logger model=fake | streaming messages 라고 설명").kind,
    "log",
  );
  assert.equal(parseLogLine("설명: DEBUG totally.made.up something | streaming messages"), null);
  // allowlist 안의 실제 logger 는 계속 복구돼요.
  assert.equal(
    classifyLogLine(t, "천만에요! 😊DEBUG strands.event_loop._retry stop_reason=<end_turn> | ok").kind,
    "log",
  );
});

test("a turn with no observed tool call says so instead of staying silent", () => {
  const node = buildTurnNode(t, turn({ gate: "allow" }), { declaredToolCount: 3 });
  const tool = find(node, "tool");
  assert.ok(tool);
  assert.equal(tool.observed, false);
  assert.equal(tool.meta, "미관측");
  assert.match(tool.note ?? "", /관측하지 못했는데/);
  // 없는 도구 호출 밑에 Cedar 판정을 매달지 않아요 — 두 축이 뒤섞여 보이거든요.
  assert.equal(tool.children.length, 0);
});

test("classified warnings remain visible at the turn root", () => {
  const node = buildTurnNode(
    t,
    turn({ lines: ["WARNING httpcore.http11 send_request_headers"] }),
    { declaredToolCount: 0 },
  );
  const warning = node.children.find((child) => child.kind === "warning");
  assert.ok(warning);
  assert.equal(warning.label, "httpcore.http11");
});

test("debug, info, and callback output do not enter other runtime logs", () => {
  const node = buildTurnNode(
    t,
    turn({
      lines: [
        "DEBUG httpcore.http11 send_request_headers",
        "INFO httpcore.http11 response_started",
        "plain callback output",
      ],
    }),
    { declaredToolCount: 0 },
  );
  assert.equal(
    node.children.some((child) => child.kind === "log"),
    false,
  );
});

test("an embedded error is retained without leaking response text", () => {
  const node = buildTurnNode(
    t,
    turn({
      lines: [
        "천만에요! 응답 본문ERROR strands.runtime.runner invocation failed",
      ],
    }),
    { declaredToolCount: 0 },
  );

  const error = node.children.find((child) => child.kind === "error");
  assert.ok(error);
  assert.equal(error.label, "strands.runtime.runner");
  assert.deepEqual(error.detail, [{ key: "로그", value: "invocation failed" }]);
});

test("a failed turn is marked as an error turn", () => {
  const node = buildTurnNode(
    t,
    turn({ state: "error", errorText: "호출 실패", roundTripMs: 900 }),
    { declaredToolCount: 0 },
  );
  assert.equal(node.status, "error");
  assert.ok(node.detail?.some((row) => row.key === "오류"));
});

test("a running turn shows progress instead of a fabricated duration", () => {
  const node = buildTurnNode(
    t,
    turn({ state: "running", roundTripMs: null }),
    { declaredToolCount: 0 },
  );
  assert.equal(node.meta, "진행 중");
  assert.equal(
    node.detail?.find((row) => row.key === "포털 왕복")?.value,
    "진행 중",
  );
});

test("the summary counts only observed activity", () => {
  const summary = activitySummary(t, [
    turn({ lines: [MODEL_LINE, MEMORY_LINE, "Tool #1: weather-mcp___get_today_weather"] }),
    turn({ index: 2, state: "error", lines: [FAIL_LINE] }),
  ]);
  assert.deepEqual(summary, {
    turnCount: 2,
    modelInvokes: 1,
    toolCalls: 1,
    // 이 픽스처엔 `usage` 가 없어요 — 그래서 「보고 안 함」이고 0 은 숫자로 쓰면 안 되는 값이에요.
    selfReportedToolCalls: 0,
    selfReportedAvailable: false,
    memoryHits: 1,
    errors: 2,
  });
});

test("uvicorn access lines stay noise and never become tool calls", () => {
  const summary = activitySummary(t, [
    turn({
      lines: [
        "INFO:     Started server process [346]",
        'INFO:     127.0.0.1:35370 - "POST / HTTP/1.1" 200 OK',
      ],
    }),
  ]);
  assert.equal(summary.toolCalls, 0);
  assert.equal(summary.errors, 0);
});

/**
 * `usage.metrics.tool_metrics` fixture.
 *
 * ⚠️ **dict 예요, 배열이 아니에요.** 생산자가 그렇게 만들어요 —
 * `api/src/agora/domains/playground/invoke_service.py` 의 `_sanitize_agent_usage` 가
 * `isinstance(raw_tools, dict)` 일 때만 `tools[name] = metric` 로 채우고
 * `metrics["tool_metrics"] = tools` 를 넣어요.
 *
 * IH-182 가 이 픽스처를 배열 + `as unknown as InvocationUsage` 로 바꿔 놨었어요. 그러면
 * `Object.entries` 가 키를 `"0"`·`"1"` 로 주고 `splitGatewayToolName("0")` 이 도구 이름을
 * `"0"` 으로 만들어서, **초록인데 아무것도 검증하지 않는** 테스트가 돼요. 캐스팅을 지운
 * 이유가 그거예요 — 모양이 어긋나면 타입이 잡아야 해요.
 */
function usage(
  toolMetrics: Record<string, Record<string, number>>,
): InvocationUsage {
  return {
    status: "observed",
    source: "agent_report",
    reason: null,
    remediation: null,
    metrics: { tool_metrics: toolMetrics },
  } as InvocationUsage;
}

/** 트리 컴포넌트 소스 — 타일 라벨은 `.tsx` 에 있어서 소스 텍스트로만 볼 수 있어요. */
function treeComponentSource(): string {
  return readFileSync(
    new URL("../../components/playground/ActivityTree.tsx", import.meta.url),
    "utf8",
  );
}

// ── 출처 분담이 뒤집혔어요 (IH-184, 2026-09-06 밤) ───────────────────────────
//
// 같은 날 오전 IH-182 는 자기보고 축을 «걷었고», 후속 요구사항에서 **자리를 바꿔** 되살렸어요 —
// Playground 는 「agent 가 말하는 것」, 어드민 감사로그는 「실제 로그」예요.
//
// 뒤집은 근거는 실측이에요. 로그 관측은 두 방향으로 구멍이 있어요 — ⑴ OTel exporter 가 배치
// 1,048,576 bytes 초과 시 HTTP 400 `Upload too large` 로 그 배치를 **버려요**(22:08·22:15 KST
// 4건 실측) ⑵ 조회 창(`since_ms`) 앞쪽을 못 봐요. 자기보고는 세션 전체가 남아요.
//
// ⚠️ 그래도 **어느 쪽도 총계가 아니에요.** 그래서 아래 세 가드가 함께 있어야 해요 —
// ⓐ 타일이 자기보고를 읽는다 ⓑ 「자기보고 없음」이 0 으로 그려지지 않는다 ⓒ 로그 관측 노드와
// 미관측 고지가 살아 있다. 하나라도 지우면 화면이 조용히 «총계» 를 주장해요.

test("the tool tile reads self-report, and the log-observed axis stays in the tree", () => {
  const node = buildTurnNode(
    t,
    turn({ usage: usage({ "a___list_items": { call_count: 2 } }) }),
    { declaredToolCount: 3 },
  );
  // 자기보고 노드가 «따로» 붙어요 — 로그 관측 노드와 합치지 않아요.
  // IH-187 이후로는 **id** 로 찾아요(라벨에서 출처 표기를 걷었어요).
  const selfNode = node.children.find((child) => child.id.endsWith("-self-report"));
  assert.ok(selfNode, "자기보고 노드가 없어요");
  assert.equal(selfNode.meta, "2회");
  assert.equal(selfNode.observed, true);
  // 도구 «이름» 이 상세에 살아 있어야 해요 — 픽스처가 배열이면 여기가 "0" 이 돼요.
  assert.ok(
    selfNode.detail?.some((row) => row.key === "list_items"),
    "도구 이름이 상세에 없어요 — 픽스처 모양이 어긋났을 수 있어요",
  );

  // 요약에 두 축이 나란히 있어요. 한쪽이 사라지면 `deepEqual` 이 빨개져요.
  const summary = activitySummary(t, [
    turn({ usage: usage({ "a___list_items": { call_count: 2 } }) }),
  ]);
  assert.deepEqual(summary, {
    turnCount: 1,
    modelInvokes: 0,
    toolCalls: 0,              // 로그 관측 — 이 픽스처엔 `Tool #N:` 줄이 없어요
    selfReportedToolCalls: 2,  // 자기보고
    selfReportedAvailable: true,
    memoryHits: 0,
    errors: 0,
  });

  // 로그로 못 봤으니 미관측 고지는 그대로 살아 있어요.
  const placeholder = node.children.find(
    (child) => child.kind === "tool" && child.id.endsWith("-tool"),
  );
  assert.ok(placeholder, "미관측 자리표시자가 사라졌어요");
  assert.equal(placeholder.observed, false);
  // IH-187: 자기보고 노드가 같은 「도구 호출」 이름을 쓰게 됐으니, 이 노드는 라벨로 자기가
  // **로그 관측 축**임을 밝혀요. 안 그러면 나란히 뜬 두 행이 화면에서 구분되지 않아요.
  assert.match(placeholder.label, /로그 관측/);
  assert.match(placeholder.note ?? "", /로그가 아직 도착하지 않았다는 뜻일/);
  // 그리고 «보고로는 몇 개인지» 를 덧붙여요 — 「관측 못 함」과 「안 씀」을 가르는 단서예요.
  assert.match(placeholder.note ?? "", /agent 가 보고한 도구 호출이 2개/);
});

test("‘자기보고 없음’ must not render as 0 calls", () => {
  // 실패한 턴은 오류 응답에 `usage` 가 안 실려요. 그걸 0 회로 그리면 거짓이에요.
  const summary = activitySummary(t, [turn({ state: "error", usage: undefined })]);
  assert.equal(summary.selfReportedAvailable, false);
  assert.equal(
    activityMetricValue(summary.selfReportedToolCalls, summary.selfReportedAvailable),
    "–",
    "자기보고가 없는데 0 이 숫자로 그려져요",
  );
  // 보고가 «있고» 0 이면 그건 관측된 0 이라 숫자로 그려야 해요.
  const reportedZero = activitySummary(t, [turn({ usage: usage({}) })]);
  assert.equal(reportedZero.selfReportedAvailable, true);
  assert.equal(
    activityMetricValue(
      reportedZero.selfReportedToolCalls,
      reportedZero.selfReportedAvailable,
    ),
    0,
  );
});

test("the tool tile discloses its source on hover, and the banner stays removed", () => {
  const code = treeComponentSource();
  // IH-187: 라벨에서는 출처를 걷고 호버 `title` 로 옮겼어요. 「출처를 아예 말하지 않는
  // 숫자」로 미끄러지지 않게 두 단정을 짝으로 둬요.
  //
  // i18n 이관 뒤로 라벨·title 문장의 주인은 카탈로그예요. 그래서 배선(소스가 그 키를 읽나)과
  // 문구(그 키가 무엇을 말하나)를 나란히 봐요.
  assert.match(code, /label: t\("tree\.tile\.toolCalls"\),/);
  assert.equal(t("tree.tile.toolCalls"), "도구 호출");
  assert.match(code, /title: t\("tree\.tile\.toolCallsTitle", \{/);
  assert.match(code, /selfSource: selfReportedToolsSourceLabel\(t\)/);
  // 호버 문장이 **두 출처를 모두** 이름으로 불러야 해요 — 자리표시자가 빠지면 화면이 출처를
  // 말하지 않는 숫자로 돌아가요.
  for (const locale of ["ko", "en"] as const) {
    const title = catalogValue(locale, "tree.tile.toolCallsTitle") ?? "";
    assert.match(title, /\{selfSource\}/, `${locale}: 자기보고 출처가 호버 문장에서 빠졌어요`);
    assert.match(title, /\{logSource\}/, `${locale}: 로그 관측 출처가 호버 문장에서 빠졌어요`);
  }
  assert.match(code, /summary\.selfReportedToolCalls/);
  assert.match(code, /summary\.selfReportedAvailable/);
  // 타일은 여전히 5개예요 — IH-182 가 줄인 grid 를 되돌리지 않았어요.
  assert.match(code, /grid-cols-5/);
  assert.doesNotMatch(code, /grid-cols-6/);
  // ⚠️ 상단 불일치 «배너» 는 되살리지 않아요 — 항상 켜진 산문을 뺀 게 IH-182 의 취지였어요.
  //    어긋남은 자기보고 노드의 상세 한 행으로만 말해요.
  assert.doesNotMatch(code, /toolSourceDisagreement/);
  // 로그 관측이 어디 있는지 화면이 말해야 해요 — 0 을 「안 썼다」로 읽지 않게요.
  // (상수 `LOG_OBSERVED_TOOLS_SOURCE_LABEL` 은 이관으로 `…_KEY` + 함수로 갈라졌어요.)
  assert.match(code, /logObservedToolsSourceLabel\(t\)/);
});

test("a source mismatch is disclosed on the self-report node — the only place it shows", () => {
  // 로그로 1회를 관측했는데 agent 는 3회를 보고했어요. 화면이 침묵하면 읽는 사람이 둘 중
  // 하나를 결함으로 단정해요. 상단 배너는 안 되살렸으니(IH-182 취지) 이 상세 행이 **유일한**
  // 공시 자리예요 — 지우면 어긋남이 조용히 사라져요.
  const node = buildTurnNode(
    t,
    turn({
      lines: ["Tool #1: a___list_items"],
      usage: usage({ "a___list_items": { call_count: 3 } }),
    }),
    { declaredToolCount: 3 },
  );
  const selfNode = node.children.find((child) => child.id.endsWith("-self-report"));
  assert.ok(selfNode, "자기보고 노드가 없어요");
  const row = selfNode.detail?.find((d) => d.key === "출처 불일치");
  assert.ok(row, "출처 불일치 행이 사라졌어요 — 어긋남을 알리는 유일한 자리예요");
  assert.match(row.value, /런타임 로그 관측 1회/);
  assert.match(row.value, /agent 자기보고 3회/);
  // 어느 쪽도 다른 쪽으로 «고치지» 않아요.
  assert.match(row.value, /어느 쪽도 다른 쪽으로 고치지 않고/);

  // 두 값이 같으면 그 행이 없어요 — 없는 사실을 만들지 않아요(음성 대조).
  const agreeing = buildTurnNode(
    t,
    turn({
      lines: ["Tool #1: a___list_items"],
      usage: usage({ "a___list_items": { call_count: 1 } }),
    }),
    { declaredToolCount: 3 },
  );
  const agreeNode = agreeing.children.find((c) => c.id.endsWith("-self-report"));
  assert.ok(agreeNode);
  assert.equal(
    agreeNode.detail?.some((d) => d.key === "출처 불일치"),
    false,
    "일치하는데 불일치 행이 붙었어요",
  );
});

test("⑺ over-removal guard — the unobserved tool-call notice must survive", () => {
  // 파서를 고쳐도 조회 창·배치 유실 때문에 로그 관측엔 여전히 구멍이 있어요.
  const node = buildTurnNode(
    t,
    turn({ usage: usage({ "a___list_items": { call_count: 2 } }) }),
    { declaredToolCount: 3 },
  );
  const placeholder = node.children.find(
    (child) => child.kind === "tool" && child.id.endsWith("-tool"),
  );
  assert.ok(placeholder, "미관측 자리표시자가 사라졌어요");
  assert.match(placeholder.note ?? "", /안 썼다는 뜻일 수도 있고/);
  assert.match(placeholder.note ?? "", /로그가 아직 도착하지 않았다는 뜻일 수도/);
  assert.equal(placeholder.meta, "미관측");
});

// ── ③ 라이브(OTel) 로그 포맷 ──────────────────────────────────────────────────

/**
 * ⚠️ **아래 다섯 줄은 라이브 CloudWatch 원문이에요** (읽기 전용, 2026-09-06,
 * `/aws/bedrock-agentcore/runtimes/cs_bot_ver3-kx0Pz7Ge71-DEFAULT`).
 *
 * 합성 문자열로 만들면 또 형식이 어긋나요 — 이 계열 결함(model·memory 카운터가 구조적으로
 * 항상 0)이 생긴 이유가 바로 «기대한 포맷» 으로 테스트를 썼기 때문이에요. OTel 자동계측이
 * root 포맷터를 갈아치워서 앞에 타임스탬프가 붙고 logger 가 대괄호 안에 들어가고 ` - `
 * 구분자가 붙어요.
 */
const LIVE_MEMORY_INJECT =
  "2026-09-05 23:19:32,574 INFO [bedrock_agentcore.memory.integrations.strands.session_manager] [session_manager.py:917] [trace_id=6a9ca379501206c9038124c14359f63a span_id=7678e1237e820fc1 resource.service.name=cs_bot_ver3.DEFAULT trace_sampled=True] - Retrieved 5 customer context items";
const LIVE_MODEL_INVOKE =
  "2026-09-05 23:19:32,576 DEBUG [strands.event_loop.streaming] [streaming.py:515] [trace_id=6a9ca379501206c9038124c14359f63a span_id=6e362b9e7e55e37d resource.service.name=cs_bot_ver3.DEFAULT trace_sampled=True] - model=<<strands.models.bedrock.BedrockModel object at 0xffffa2184da0>> | streaming messages";
const LIVE_MEMORY_WRITE =
  "2026-09-05 23:19:32,118 INFO [bedrock_agentcore.memory.client] [client.py:555] [trace_id=6a9ca379501206c9038124c14359f63a span_id=7678e1237e820fc1 resource.service.name=cs_bot_ver3.DEFAULT trace_sampled=True] - Created event: 0000001788650371971#c82271ef";
const LIVE_MEMORY_SESSION =
  "2026-09-05 23:18:46,000 INFO [bedrock_agentcore.memory.integrations.strands.session_manager] [session_manager.py:290] [trace_id=6a9ca3500690319f0a01758278c620df span_id=ad8c2a38d1e7bab3 resource.service.name=cs_bot_ver3.DEFAULT trace_sampled=True] - Created session: agoraselfchecked159fae14b34d049b73c758ade2721f with event: 0000001788650325859#2560daa5";
const LIVE_CONTEXT =
  "2026-09-05 23:19:41,224 DEBUG [strands.agent.conversation_manager.sliding_window_conversation_manager] [sliding_window_conversation_manager.py:164] [trace_id=6a9ca379501206c9038124c14359f63a span_id=7678e1237e820fc1 resource.service.name=cs_bot_ver3.DEFAULT trace_sampled=True] - message_count=<4>, window_size=<40> | skipping context reduction";
const LIVE_HANDLER_ERROR =
  "2026-09-06 07:08:46,014 ERROR [agent.handler] [handler.py:797] [trace_id=6a9d110e1959ef1a6151c79336e8ac0e span_id=6e09d2b6c8dd9532 resource.service.name=cs_bot_ver3.DEFAULT trace_sampled=True] - message/send failed: MaxTokensReachedException: Model stopped generating due to maximum token limit.";

test("the live OTel log format is parsed — level, logger, and message", () => {
  const parsed = parseLogLine(LIVE_MEMORY_INJECT);
  assert.ok(parsed, "라이브 포맷을 못 읽어요");
  assert.equal(parsed.level, "INFO");
  assert.equal(
    parsed.logger,
    "bedrock_agentcore.memory.integrations.strands.session_manager",
  );
  // 접두어를 떼야 `startsWith` 분류가 다시 동작해요.
  assert.equal(parsed.message, "Retrieved 5 customer context items");
  // 뗀 정보는 «버리지 않고» context 로 남겨요 — trace_id 는 진단에 쓰여요.
  assert.match(parsed.context ?? "", /2026-09-05 23:19:32,574/);
  assert.match(parsed.context ?? "", /trace_id=6a9ca379501206c9038124c14359f63a/);
  assert.match(
    classifyLogLine(t, LIVE_MEMORY_INJECT).detail?.find((r) => r.key === "로그 좌표")
      ?.value ?? "",
    /trace_id=/,
  );
});

test("the live format restores the model, memory, and context counters", () => {
  assert.equal(classifyLogLine(t, LIVE_MODEL_INVOKE).kind, "model");
  assert.equal(classifyLogLine(t, LIVE_MEMORY_INJECT).kind, "memory");
  assert.equal(classifyLogLine(t, LIVE_MEMORY_INJECT).meta, "5건");
  assert.equal(classifyLogLine(t, LIVE_MEMORY_SESSION).label, "memory · 세션 생성");
  assert.equal(classifyLogLine(t, LIVE_CONTEXT).kind, "context");
  assert.equal(classifyLogLine(t, LIVE_HANDLER_ERROR).kind, "error");

  // 이 셋이 「뭘 해도 0」이던 게 이 결함의 증상이에요.
  const summary = activitySummary(t, [
    turn({
      lines: [
        LIVE_MEMORY_SESSION,
        LIVE_MEMORY_WRITE,
        LIVE_MEMORY_INJECT,
        LIVE_MODEL_INVOKE,
        LIVE_CONTEXT,
      ],
    }),
  ]);
  assert.equal(summary.modelInvokes, 1);
  assert.equal(summary.memoryHits, 3);
});

test("memory reads and writes are labelled separately", () => {
  // 쓰기 logger(`bedrock_agentcore.memory.client`)가 분류 목록에 없어서 라이브 6시간 창의
  // `Created event:` 206건이 아무 데도 안 잡히고 있었어요(실측 2026-09-06).
  const write = classifyLogLine(t, LIVE_MEMORY_WRITE);
  assert.equal(write.kind, "memory");
  assert.equal(write.label, "memory · 이벤트 기록 (쓰기)");

  const read = classifyLogLine(
    t,
    "2026-09-05 23:18:45,773 INFO [bedrock_agentcore.memory.client] [client.py:903] [trace_id=x] - Retrieved total of 0 events",
  );
  assert.equal(read.label, "memory · 이력 조회 (읽기)");
  // 이 줄은 0건에도 남으니 `0건` 은 «관측된» 값이에요.
  assert.equal(read.meta, "0건");
  assert.notEqual(write.label, read.label);
});

test("an absent memory-injection line is not read as zero injection", () => {
  // SDK 의 `if all_context:` 안에 있어서 0건 검색은 로그를 아예 안 남겨요. 「주입 0건」과
  // 「주입 관측 실패」를 접으면 없는 사실을 만드는 거예요.
  const note = classifyLogLine(t, LIVE_MEMORY_INJECT).note ?? "";
  assert.match(note, /주입 0건/);
  assert.match(note, /관측하지 못한 것/);
});

test("the old log format keeps working — other runtimes were deployed with it", () => {
  // IH-96 이전 배포본과 다른 시점에 배포된 runtime 이 남아 있어요. 라이브 포맷을 읽게
  // 고쳤다고 옛 포맷을 버리면 그 agent 들의 트리가 비어요.
  assert.deepEqual(parseLogLine("INFO agent.core restored conversation repaired: 6 -> 4"), {
    level: "INFO",
    logger: "agent.core",
    message: "restored conversation repaired: 6 -> 4",
  });
  assert.equal(classifyLogLine(t, MODEL_LINE).kind, "model");
  assert.equal(classifyLogLine(t, MEMORY_LINE).kind, "memory");
  assert.equal(classifyLogLine(t, CONTEXT_LINE).kind, "context");
});

test("a live-format record glued onto response text is still recovered", () => {
  // `PrintingCallbackHandler` 의 개행 없는 print 때문에 응답 텍스트 뒤에 붙을 수 있어요.
  const c = classifyLogLine(t, `천만에요! 😊${LIVE_MODEL_INVOKE}`);
  assert.equal(c.kind, "model");
});

test("prose still cannot fake a live-format record", () => {
  // 타임스탬프 전체 + 대괄호 logger + ` - ` 를 한꺼번에 요구해서 사람 문장은 통과 못 해요.
  assert.equal(
    parseLogLine("설명: INFO [totally.made.up] 뭔가 - streaming messages"),
    null,
  );
  assert.equal(parseLogLine('INFO:     127.0.0.1:35454 - "POST / HTTP/1.1" 200 OK'), null);
});

test("the JSON otel duplicate of a live line is not counted twice", () => {
  // 같은 로그 레코드가 평문 줄과 `otel-rt-logs` JSON 줄로 «둘 다» 와요(라이브 400줄 중 181줄이
  // JSON). JSON 쪽이 파싱되면 model·memory 카운터가 2배가 돼요.
  const jsonLine =
    '{"resource":{"attributes":{"service.name":"cs_bot_ver3.DEFAULT"}},'
    + '"scope":{"name":"bedrock_agentcore.memory.integrations.strands.session_manager"},'
    + '"severityText":"INFO","body":"Retrieved 5 customer context items",'
    + '"attributes":{"code.file.path":"/var/task/session_manager.py"}}';
  assert.equal(parseLogLine(jsonLine), null);
  assert.equal(classifyLogLine(t, jsonLine).kind, "log");
});

// ── ⓓ 트리 머리말 문구 삭제 (소스 텍스트 검사) ─────────────────────────────────

// 렌더되는 화면은 이제 `RunRecord.tsx` 예요 (MO-50). 폐기된 `ActivityTree.tsx` 에 가드를
// 걸어 두면 초록인데 아무것도 지키지 않아요.
const TREE_SCREEN = "web/src/components/playground/RunRecord.tsx";
const REPO_ROOT = new URL("../../../../", import.meta.url);

function source(path: string): string {
  const url = new URL(path, REPO_ROOT);
  assert.ok(existsSync(url), `대상 파일이 없어요: ${path}`);
  const text = readFileSync(url, "utf8");
  assert.ok(text.length > 0, `${path} 를 읽지 못했어요`);
  return text;
}

/** 주석을 뺀 본문 — 「왜 지웠는지」 적은 주석까지 위반으로 세지 않으려고요. */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

test("the retired header notices' only remaining source-shape ban still bites", () => {
  const code = codeOnly(source(TREE_SCREEN));

  // 계측기 확인 ① — 본문이 지워지면 아래 `doesNotMatch` 가 공허하게 통과해요.
  assert.match(code, /export function RunRecord/);
  // 계측기 확인 ② — 주석 안의 인용은 위반으로 세지 않아야 해요. 이 저장소에 정규식이 자기
  // 주석을 잡아 공허하게 통과한 사고가 실제로 있었어요. (`ActivityTree.tsx` 는 지금도 왜
  // 지웠는지를 주석으로 남겨 두고 그 안에 `loggingOutlet` 을 적어요.)
  assert.doesNotMatch(
    codeOnly("// `loggingOutlet` prop 은 없어졌어요"),
    /loggingOutlet/,
    "계측기가 주석을 잡으면 아래 단정이 공허해요",
  );
  assert.doesNotMatch(
    codeOnly("/* loggingOutlet prop 은 없어졌어요 */"),
    /loggingOutlet/,
    "계측기가 블록 주석을 잡으면 아래 단정이 공허해요",
  );

  // ⚠️ 여기 있던 세 «문장» 금지(`분류되지 않은 DEBUG·INFO·응답 출력` · `로그 출구 미관측` ·
  // `span 계층 미표시`)를 지웠어요. 문구가 카탈로그로 옮겨간 뒤로 이 소스에는 ASCII 키만
  // 남아서 한국어 정규식이 «절대 걸리지 않는» 상태였어요 — 초록인데 아무것도 검사하지 않는
  // 가드였고, AGENTS.md 는 그걸 「게이트가 없는 것보다 나쁘다」고 다뤄요.
  //
  // 그 이빨은 `src/i18n/forbiddenClaims.ts` 의 **`retired-activity-tree-header-notices`** 가
  // 물려받았어요. 거기서는 ko·en 카탈로그 전체를 훑고, 양성·음성 대조가 함께 붙어 있어요.
  // 이 파일에서 되살리지 마세요 — 두 벌이 되면 갈라져요.
  //
  // 남는 건 **소스 모양** 금지 하나예요. `loggingOutlet` 은 문장이 아니라 prop 이름이라
  // 카탈로그로 옮겨가지 않았고, 이 검사는 지금도 실제로 이빨이 있어요.
  assert.doesNotMatch(code, /loggingOutlet/, "지운 `loggingOutlet` prop 이 돌아왔어요");
});

test("over-removal guard — the model and memory tiles must stay", () => {
  // 「뭘 해도 0」의 원인이 데이터 부재가 아니라 파서 결함이었어요. 그래서 카드를 지우는
  // 대신 파서를 고쳤어요 — 카드를 지우면 그 결정이 뒤집혀요.
  //
  // 타일 라벨은 이제 카탈로그가 소유해요. 그래서 검사가 두 짝이에요 — ⑴ 화면이 그 키를
  // 여전히 «읽고» 있나(배선) ⑵ 그 키가 여전히 그 «문장» 인가(문구). 한쪽만 보면 키만 남고
  // 문구가 비어도, 문구만 남고 화면에서 타일이 사라져도 초록이에요.
  const code = codeOnly(source(TREE_SCREEN));
  const tiles: [string, string][] = [
    ["tree.tile.modelInvokes", "model 호출"],
    ["tree.tile.memory", "memory"],
    ["tree.tile.errors", "오류"],
    ["tree.tile.turns", "대화 턴"],
  ];
  for (const [key, korean] of tiles) {
    assert.match(
      code,
      new RegExp(`label: t\\("${key.replace(/\./g, "\\.")}"\\)`),
      `타일이 화면에서 사라졌어요: ${key}`,
    );
    assert.equal(t(key), korean, `타일 문구가 바뀌었어요: ${key}`);
    assert.ok(catalogValue("en", key)?.trim(), `en 타일 문구가 비었어요: ${key}`);
  }
  // 로그 관측 상태 줄도 남아 있어야 해요 — 조회 실패를 조용히 넘기면 안 돼요.
  assert.match(code, /\{logObservationMessage\}/);
});

// ── 서버가 밝힌 사유를 화면이 말해요 (IH-186, codex 리뷰 2026-09-07) ─────────────
//
// 이 게이트가 없어서 `empty` + `session_stream_not_found`(스트림 이름 규약이 바뀐 상태)가
// 「런타임 로그 관측 가능」으로 그려졌어요. 위험대장에는 「화면이 「없음」과 「못 찾음」을
// 갈라요」라고 적혀 있었으니, 그 문장이 거짓이었어요.

test("a disclosed reason is never drawn as 관측 가능", () => {
  const base = {
    ready: true, enabled: true, status: "empty", error: "",
    permanentlyStopped: false,
  };
  const found = runtimeLogPollingPresentation(t, base);
  assert.equal(found.badge, "로그 관측 중");

  const notFound = runtimeLogPollingPresentation(t, {
    ...base, reason: "session_stream_not_found" });
  assert.equal(notFound.badge, "일부만 관측");
  assert.match(notFound.hint, /찾지 못했어요/);
  assert.doesNotMatch(notFound.hint, /관측 가능/);
});

test("an early stop says the counts are a lower bound", () => {
  const truncated = runtimeLogPollingPresentation(t, {
    ready: true, enabled: true, status: "ok", error: "",
    permanentlyStopped: false, moreAvailable: true,
  });
  assert.equal(truncated.badge, "일부만 관측");
  assert.match(truncated.hint, /하한/);
});

test("an unknown reason slug renders nothing rather than something", () => {
  // 서버 문자열을 그대로 렌더하지 않아요 (ADR-0113) — 모르는 값은 아무것도 주장하지 않아요.
  assert.equal(runtimeLogReasonMessage(t, "some_new_slug_we_do_not_know"), "");
  assert.equal(runtimeLogReasonMessage(t, undefined), "");
  assert.match(
    runtimeLogReasonMessage(t, "stream_origin_unobserved"), /출처를 확인하지 못한/);
});
