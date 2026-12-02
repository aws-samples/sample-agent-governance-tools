import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import type { InvocationToolCall, InvocationUsage } from "../api/playground.ts";
import { ApiError, request } from "../api/client.ts";
import {
  type ActivityTurn,
  activitySummary,
  classifyLogLine,
  gateFromStatus,
  type Translate,
} from "./activityTree.ts";
import { buildRunRecord, buildRunRecordTurn, type RunRecordTurn } from "./runRecord.ts";
import { invokeFailureObservation } from "./invokeFailureObservation.ts";
import { InvocationSpanObserver, spanObservationReasonKey } from "./toolSpanObservation.ts";
import type { DeclaredTool } from "./runConfig.ts";

const CATALOG_ROOT = new URL("../../../messages/", import.meta.url);

function catalogValue(locale: "ko" | "en", key: string): string | undefined {
  const catalog = JSON.parse(
    readFileSync(new URL(`${locale}/playground.json`, CATALOG_ROOT), "utf8"),
  ) as Record<string, unknown>;
  const leaf = key.split(".").reduce<unknown>(
    (node, part) =>
      node !== null && typeof node === "object"
        ? (node as Record<string, unknown>)[part]
        : undefined,
    catalog,
  );
  return typeof leaf === "string" ? leaf : undefined;
}

function translator(locale: "ko" | "en"): Translate {
  return (key, values) => {
    const raw = catalogValue(locale, key);
    assert.ok(raw !== undefined, `messages/${locale}/playground.json 에 ${key} 가 없어요`);
    let out = raw;
    for (const [name, value] of Object.entries(values ?? {})) {
      out = out.split(`{${name}}`).join(String(value));
    }
    return out;
  };
}

const t = translator("ko");

test("MO-70: pending span diagnosis never flashes a generic error before its invocation denial", () => {
  const failed = turn({
    invocationId: "inv-A",
    usage: usage({
      "orders___update_order": { call_count: 1, error_count: 1 },
    }),
  });
  const pending = buildRunRecordTurn(t, failed);
  assert.equal(pending.spanObservation?.phase, "pending");
  assert.deepEqual(pending.alerts, []);
  assert.match(pending.lines[0].text, /update_order/);
  const observed = buildRunRecordTurn(t, failed, {
    phase: "observed",
    response: {
      status: "observed", reason: "", more_available: false,
      denials: [{ tool_name: "orders___update_order", denial_reason: "human_grant_missing" }],
    },
  });
  assert.equal(observed.alerts.length, 1);
  assert.equal(observed.alerts[0].title, "이 사용자에게 도구 권한이 없어요");
});

test("MO-70: delayed invocation A cannot rewrite B and completed invocations are cached", async () => {
  const requests: string[] = [];
  let resolveA!: (value: import("../api/playground.ts").InvocationToolDenials) => void;
  const observer = new InvocationSpanObserver(async (id) => {
    requests.push(id);
    if (id === "A") return new Promise((resolve) => { resolveA = resolve; });
    return {
      status: "observed", more_available: false,
      denials: [{ tool_name: "other___delete_order", denial_reason: "human_grant_missing" }],
    };
  });
  observer.ensure("A");
  observer.ensure("B");
  await flushPromises();
  assert.equal(observer.getSnapshot().A.phase, "pending");
  assert.equal(observer.getSnapshot().B.phase, "observed");
  resolveA({
    status: "observed", more_available: false,
    denials: [{ tool_name: "orders___update_order", denial_reason: "human_grant_missing" }],
  });
  await flushPromises();
  const records = buildRunRecord(t, [
    turn({ index: 1, invocationId: "A", usage: usage({ "orders___update_order": { error_count: 1 } }) }),
    turn({ index: 2, invocationId: "B", usage: usage({ "orders___update_order": { error_count: 1 } }) }),
    turn({ index: 3, invocationId: "C", usage: usage({ "orders___update_order": { success_count: 1 } }) }),
  ], observer.getSnapshot());
  assert.match(records[0].alerts[0].title, /권한이 없어요/);
  assert.match(records[0].alerts[0].why, /update_order/);
  assert.match(records[1].alerts[0].why, /delete_order/);
  assert.doesNotMatch(records[1].alerts[0].why, /update_order/);
  assert.deepEqual(records[2].alerts, []);
  observer.ensure("A");
  observer.ensure("B");
  assert.deepEqual(requests, ["A", "B"]);
  observer.dispose();
});

async function flushPromises() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

test("MO-70: successful payloads arriving before a denial keep the card pending", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let reads = 0;
  const observer = new InvocationSpanObserver(async () => {
    reads += 1;
    return reads === 1
      ? { status: "observed", denials: [], more_available: false }
      : {
        status: "observed", more_available: false,
        denials: [{ tool_name: "orders___update_order", denial_reason: "human_grant_missing" }],
      };
  });
  observer.ensure("A");
  await flushPromises();
  assert.deepEqual(observer.getSnapshot().A, { phase: "pending" });
  context.mock.timers.tick(4_000);
  await flushPromises();
  assert.equal(observer.getSnapshot().A.phase, "observed");
  context.mock.timers.tick(60_000);
  assert.equal(reads, 2);
  observer.dispose();
});

test("MO-70: empty, successful-only, truncated and companion-only batches have finite independent budgets", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const responses: Record<string, import("../api/playground.ts").InvocationToolDenials> = {
    empty: { status: "empty", denials: [], more_available: false },
    success: { status: "observed", denials: [], more_available: false },
    partial: { status: "observed", denials: [], more_available: true },
    companion: { status: "unavailable", reason: "payload_spans_missing", denials: [], more_available: false },
    root: { status: "unavailable", reason: "invocation_root_unobserved", denials: [], more_available: false },
  };
  const reads: Record<string, number> = {};
  const observer = new InvocationSpanObserver(async (id) => {
    reads[id] = (reads[id] ?? 0) + 1;
    return responses[id];
  });
  for (const id of Object.keys(responses)) observer.ensure(id);
  await flushPromises();
  for (let i = 0; i < 7; i += 1) {
    assert.ok(Object.values(observer.getSnapshot()).every((state) => state.phase === "pending"));
    context.mock.timers.tick(4_000);
    await flushPromises();
  }
  for (const id of Object.keys(responses)) {
    assert.deepEqual(observer.getSnapshot()[id], { phase: "unobserved", reason: "retry_budget_exhausted" });
    assert.equal(reads[id], 8);
    observer.ensure(id);
  }
  context.mock.timers.tick(60_000);
  await flushPromises();
  assert.ok(Object.values(reads).every((count) => count === 8));
  observer.retry("success");
  await flushPromises();
  assert.equal(reads.success, 9);
  assert.equal(observer.getSnapshot().success.phase, "pending");
  observer.dispose();
});

test("MO-70: deadline aborts hanging requests; retries and conversation cleanup reject stale responses", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const pending: { signal: AbortSignal; resolve: (response: import("../api/playground.ts").InvocationToolDenials) => void }[] = [];
  const observer = new InvocationSpanObserver(async (_id, signal) => new Promise((resolve) => {
    pending.push({ signal, resolve });
  }));
  observer.ensure("A");
  context.mock.timers.tick(32_000);
  assert.equal(pending[0].signal.aborted, true);
  assert.deepEqual(observer.getSnapshot().A, { phase: "unobserved", reason: "deadline_exceeded" });
  observer.retry("A");
  pending[0].resolve({
    status: "observed", more_available: false,
    denials: [{ tool_name: "orders___update_order", denial_reason: "human_grant_missing" }],
  });
  await flushPromises();
  assert.equal(observer.getSnapshot().A.phase, "pending");
  observer.dispose();
  assert.equal(pending[1].signal.aborted, true);
  pending[1].resolve({ status: "observed", denials: [], more_available: false });
  await flushPromises();
  assert.deepEqual(observer.getSnapshot(), {});
});

test("MO-70: terminal API statuses stop immediately and disclose missing evidence in both locales", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const response of [
    { status: "retention_expired", reason: "retention_expired" },
    { status: "no_session", reason: "session_id_missing" },
    { status: "unavailable", reason: "invocation_scope_missing" },
    { status: "unavailable", reason: "access_denied" },
    // A drifted API contract cannot silently become an endless pending state.
    { status: "reported", reason: "old-test-fixture-status" },
  ]) {
    let reads = 0;
    const observer = new InvocationSpanObserver(async () => {
      reads += 1;
      return { ...response, denials: [], more_available: false } as import("../api/playground.ts").InvocationToolDenials;
    });
    observer.ensure("A");
    await flushPromises();
    assert.deepEqual(observer.getSnapshot().A, { phase: "unobserved", reason: response.reason });
    context.mock.timers.tick(60_000);
    assert.equal(reads, 1);
    for (const locale of ["ko", "en"] as const) {
      assert.ok(translator(locale)(spanObservationReasonKey(response.reason)));
      const record = buildRunRecordTurn(translator(locale), turn({
        invocationId: "A", usage: usage({ "orders___update_order": { error_count: 1 } }),
      }), observer.getSnapshot().A);
      assert.equal(record.alerts[0].tone, "info");
      assert.equal(record.alerts[0].title, locale === "ko" ? "로그를 확인하지 못했어요" : "Could not check the logs");
    }
    observer.dispose();
  }
});

test("MO-70: inaccessible requests never claim an empty successful observation", async () => {
  for (const status of [401, 403, 404, 500]) {
    const observer = new InvocationSpanObserver(async () => { throw new ApiError("private backend error", status); });
    observer.ensure("A");
    await flushPromises();
    assert.deepEqual(observer.getSnapshot().A, { phase: "unobserved", reason: "read_failed" });
    observer.dispose();
  }
});

test("MO-70: unknown denial slugs stay safe, partial known denials disclose limited coverage", () => {
  for (const locale of ["ko", "en"] as const) {
    const tr = translator(locale);
    const input = turn({ invocationId: "A", usage: usage({ "orders___update_order": { error_count: 1 } }) });
    const unknown = buildRunRecordTurn(tr, input, { phase: "observed", response: {
      status: "observed", more_available: false,
      denials: [{ tool_name: "orders___update_order", denial_reason: "new-private-platform-slug" }],
    } });
    assert.equal(unknown.alerts[0].title, tr("record.span.unconfirmedTitle"));
    assert.match(unknown.alerts[0].why, /update_order/);
    assert.doesNotMatch(JSON.stringify(unknown.alerts), /new-private-platform-slug/);
    const partial = buildRunRecordTurn(tr, input, { phase: "observed", response: {
      status: "observed", more_available: true,
      denials: [{ tool_name: "orders___update_order", denial_reason: "tool_not_approved" }],
    } });
    assert.ok(partial.alerts[0].why.includes(tr("record.span.partial")));
    assert.equal(partial.alerts[0].source, tr("record.span.source"));
    const premature = buildRunRecordTurn(tr, input, { phase: "observed", response: {
      status: "observed", more_available: false, denials: [],
    } });
    assert.equal(premature.spanObservation?.phase, "pending");
    assert.deepEqual(premature.alerts, []);
  }
});

// ── fixture ────────────────────────────────────────────────────────────────────

function turn(overrides: Partial<ActivityTurn> = {}): ActivityTurn {
  return {
    index: 1,
    prompt: "지난주 주문 목록 알려줘",
    roundTripMs: 3200,
    state: "done",
    gate: "allow",
    lines: [],
    ...overrides,
  };
}

function usage(
  toolMetrics: Record<string, Partial<{
    call_count: number; success_count: number; error_count: number;
  }>> = {},
  metrics: Record<string, unknown> = {},
): InvocationUsage {
  return {
    status: "observed",
    source: "agent_report",
    reason: null,
    remediation: null,
    metrics: { tool_metrics: toolMetrics, ...metrics },
  };
}

const PAYMENT_CALLS: InvocationToolCall[] = [
  {
    event_id: "11111111111141118111111111111111",
    sequence: 1,
    tool_name: "payment-worksho-mcp___get_payment_eligibility",
    status: "cancelled",
    reason_code: "prerequisite_not_satisfied",
    required_tools: ["payment-worksho-mcp___get_payment_approval"],
  },
  {
    event_id: "22222222222242228222222222222222",
    sequence: 2,
    tool_name: "payment-worksho-mcp___get_payment_approval",
    status: "success",
  },
  {
    event_id: "33333333333343338333333333333333",
    sequence: 3,
    tool_name: "payment-worksho-mcp___get_payment_eligibility",
    status: "success",
  },
];

function paymentUsage(
  calls: unknown = PAYMENT_CALLS,
  envelope: Record<string, unknown> = {},
): InvocationUsage {
  return {
    ...usage({
      "payment-worksho-mcp___get_payment_eligibility": {
        call_count: 2, success_count: 1, error_count: 1,
      },
      "payment-worksho-mcp___get_payment_approval": {
        call_count: 1, success_count: 1, error_count: 0,
      },
    }, { tool_calls: calls }),
    tool_calls_status: "reported",
    tool_calls_discarded_count: 0,
    ...envelope,
  };
}

const MODEL_LINE =
  "DEBUG strands.event_loop.streaming model=<bedrock> | streaming messages";
const RETRIEVED_LINE =
  "INFO bedrock_agentcore.memory.integrations.strands.session_manager "
  + "Retrieved 5 customer context items";
const EVENT_LINE = "INFO bedrock_agentcore.memory.client Created event: abc123";
const ERROR_LINE = "ERROR agent.main Traceback: boom";

function only(record: RunRecordTurn[]): RunRecordTurn {
  assert.equal(record.length, 1);
  return record[0];
}

const AGENT_DECLARATIONS: DeclaredTool[] = [
  {
    kind: "agent", asset_id: "market-record", target_name: "", operation: "agent-invoke",
    label: "market-assistant", operations_declared: true,
    expected_tool_names: ["agora_agent_111111111111111111111111"],
  },
  {
    kind: "agent", asset_id: "exchange-record", target_name: "", operation: "agent-invoke",
    label: "exchange-assistant", operations_declared: true,
    expected_tool_names: ["agora_agent_222222222222222222222222"],
  },
];

test("Agent call rows resolve exact declared names without changing call identity or status", () => {
  const input = turn({
    invocationId: "agent-name-check",
    usage: paymentUsage([
      { ...PAYMENT_CALLS[1], event_id: "11111111111141118111111111111111", sequence: 1,
        tool_name: "agora_agent_111111111111111111111111" },
      { ...PAYMENT_CALLS[1], event_id: "22222222222242228222222222222222", sequence: 2,
        tool_name: "agora_agent_222222222222222222222222", status: "error" },
    ]),
  });
  const before = JSON.stringify(input);
  const rows = only(buildRunRecord(t, [input], {}, AGENT_DECLARATIONS))
    .lines.filter((line) => line.axis === "tool");
  assert.equal(rows[0].text, "1. market-assistant · 성공");
  assert.equal(rows[1].text, "2. exchange-assistant · 실패");
  assert.match(rows[0].id, /11111111111141118111111111111111$/);
  assert.match(rows[1].id, /22222222222242228222222222222222$/);
  assert.equal(JSON.stringify(input), before);
  assert.match(only(buildRunRecord(t, [input])).lines[0].text,
    /agora_agent_111111111111111111111111/);
});

test("Agent aggregate summaries use names, while MCP and unknown tools retain their labels", () => {
  const input = turn({ usage: usage({
    agora_agent_111111111111111111111111: { call_count: 1, success_count: 1, error_count: 0 },
    agora_agent_222222222222222222222222: { call_count: 2, success_count: 1, error_count: 1 },
    agora_agent_unknown: { call_count: 1, success_count: 1, error_count: 0 },
    "market-mcp___get_price": { call_count: 1, success_count: 1, error_count: 0 },
  }) });
  const declarations = [...AGENT_DECLARATIONS, {
    ...AGENT_DECLARATIONS[0], kind: "mcp", label: "Do not rename MCP operation",
    expected_tool_names: ["market-mcp___get_price"],
  }];
  const rows = only(buildRunRecord(t, [input], {}, declarations)).lines;
  assert.ok(rows.some((row) => row.text === "market-assistant 사용 · 성공 1회"));
  assert.ok(rows.some((row) => row.text.includes("exchange-assistant") && row.text.includes("실패 1회")));
  assert.ok(rows.some((row) => row.text.includes("agora_agent_unknown")));
  assert.ok(rows.some((row) => row.text.includes("get_price") && row.sub === "market-mcp"));
  assert.ok(rows.every((row) => !row.text.includes("Do not rename")));
});

// ── 「생각했어요」는 줄이 아니라 요약표 칸이에요 ───────────────────────────────

test("a model invoke makes no line, and that is a display choice not a parse failure", () => {
  const one = only(buildRunRecord(t, [turn({ lines: [MODEL_LINE] })]));
  assert.deepEqual(one.lines.map((line) => line.axis), []);

  // 계측기 확인 — 분류기는 그 줄을 **읽고 있어요.** 이걸 안 세우면 위 단정이 「파서가 못 읽어서
  // 줄이 없다」와 구분되지 않아요(이 저장소가 실제로 물린 계열이에요).
  assert.equal(classifyLogLine(t, MODEL_LINE).subject, "model.invoke");
  // 그리고 회수는 요약표에 살아 있어요 — 관측 사실을 지운 게 아니라 자리를 옮긴 거예요.
  assert.equal(activitySummary(t, [turn({ lines: [MODEL_LINE] })]).modelInvokes, 1);
});

// ── memory 줄 ─────────────────────────────────────────────────────────────────

test("retrieved context sums across lines and reads the raw count, not the rendered meta", () => {
  const one = only(buildRunRecord(t, [turn({ lines: [RETRIEVED_LINE, RETRIEVED_LINE] })]));
  const line = one.lines.find((item) => item.axis === "memory");
  assert.ok(line, "memory 줄이 없어요");
  assert.equal(line.text, t("record.line.memoryRetrieved", { count: 10 }));
  assert.equal(line.axisLabel, "memory");
  // 원값을 실어야 합산이 가능해요 — `meta` 는 「5건」으로 굳어서 숫자를 되돌릴 수 없어요.
  assert.equal(classifyLogLine(t, RETRIEVED_LINE).value, 5);
});

test("no retrieval line means silence, never 「0건」", () => {
  const one = only(buildRunRecord(t, [turn({ lines: [] })]));
  assert.equal(one.lines.filter((line) => line.axis === "memory").length, 0);
  // 음성 대조 — 줄이 있으면 실제로 그려져요. 이게 없으면 위 단정은 「이 함수는 아무것도 안
  // 그린다」를 잡은 셈이에요.
  assert.ok(
    only(buildRunRecord(t, [turn({ lines: [RETRIEVED_LINE] })]))
      .lines.some((line) => line.axis === "memory"),
  );
});

test("repeated conversation writes collapse into one line with a count", () => {
  const one = only(buildRunRecord(t, [turn({ lines: [EVENT_LINE, EVENT_LINE] })]));
  const line = one.lines.find((item) => item.text.includes("저장"));
  assert.ok(line);
  assert.equal(line.text, t("record.line.memorySavedMany", { count: 2 }));
});

// ── tool 줄은 자기보고에서 와요 ───────────────────────────────────────────────

test("tool lines come from the agent's own report and keep the target as a subtitle", () => {
  const one = only(buildRunRecord(t, [turn({
    usage: usage({
      "order-table-mcp___list_orders": { call_count: 1, success_count: 1, error_count: 0 },
    }),
  })]));
  const line = one.lines.find((item) => item.axis === "tool");
  assert.ok(line);
  assert.equal(line.axisLabel, "도구 요약");
  assert.equal(line.text, t("record.line.tool", { tool: "list_orders", success: 1 }));
  assert.equal(line.sub, "order-table-mcp");
  assert.match(one.toolCallsNote, /도구별 요약/);
  assert.match(one.toolCallsNote, /개별 호출 순서 미보고/);
  assert.match(one.toolCallsNote, /agent 자기보고/);
  assert.doesNotMatch(line.text, /^\d+\./);
});

test("tool attempts show blocked eligibility, approval, then successful eligibility in start order", () => {
  // Completion/transport order is deliberately different from the producer's start order.
  const one = buildRunRecordTurn(t, turn({
    usage: paymentUsage([PAYMENT_CALLS[2], PAYMENT_CALLS[0], PAYMENT_CALLS[1]]),
  }));
  const tools = one.lines.filter((line) => line.axis === "tool");
  assert.deepEqual(tools.map((line) => line.text), [
    "1. get_payment_eligibility · 실행 차단",
    "2. get_payment_approval · 성공",
    "3. get_payment_eligibility · 성공",
  ]);
  assert.deepEqual(tools.map((line) => line.sub), [
    "payment-worksho-mcp", "payment-worksho-mcp", "payment-worksho-mcp",
  ]);
  assert.match(one.toolCallsNote, /agent 자기보고/);
  assert.match(one.toolCallsNote, /호출 시작 순서/);
  assert.match(one.toolCallsNote, /병렬 호출의 완료 순서와 별개/);
});

test("a recovered prerequisite cancellation stays in self-report context, outside the span card", () => {
  const one = buildRunRecordTurn(t, turn({
    lines: [ERROR_LINE],
    usage: paymentUsage(),
  }));

  assert.equal(one.alerts.length, 1);
  assert.equal(one.toolReport!.id, "record-1-report-prerequisite");
  assert.equal(
    one.toolReport!.why,
    "agent 실행 기록에 따르면 get_payment_approval 성공이 확인되기 전에 get_payment_eligibility를 호출해 실행이 차단됐어요.",
  );
  assert.equal(one.toolReport!.next, "이후 get_payment_eligibility 호출은 성공했어요.");
  assert.equal(one.toolReport!.tone, "warn");
  assert.equal(one.failed, false);
  assert.match(one.alerts[0].raw, /Traceback: boom/);
  assert.doesNotMatch(one.toolReport!.next, /MCP|관리자|같은 질문|송장|invoice|업무 완료/);
});

test("partial and unknown call reporting remains visible alongside retained attempts", () => {
  for (const [status, expected] of [
    ["partial", /일부 기록만 보고됨/],
    ["unknown", /완전성 미확인/],
  ] as const) {
    const one = buildRunRecordTurn(t, turn({
      usage: paymentUsage([PAYMENT_CALLS[0], PAYMENT_CALLS[2]], {
        tool_calls_status: status,
        tool_calls_discarded_count: 2,
      }),
    }));
    assert.deepEqual(one.lines.filter((line) => line.axis === "tool").map((line) => line.text), [
      "1. get_payment_eligibility · 실행 차단",
      "3. get_payment_eligibility · 성공",
    ]);
    assert.match(one.toolCallsNote, expected);
    assert.match(one.toolCallsNote, /제외된 호출 기록 2건/);
    assert.doesNotMatch(one.toolCallsNote, /전체 호출 확인 완료/);
  }
});

test("malformed attempt records are discarded visibly without losing valid sequence gaps", () => {
  const one = buildRunRecordTurn(t, turn({
    usage: paymentUsage([
      null,
      {},
      { ...PAYMENT_CALLS[0], event_id: "not-a-producer-id" },
      { ...PAYMENT_CALLS[0], sequence: 0 },
      { ...PAYMENT_CALLS[0], sequence: 1.5 },
      { ...PAYMENT_CALLS[0], tool_name: "private\nerror text" },
      PAYMENT_CALLS[2],
      PAYMENT_CALLS[1],
    ]),
  }));
  assert.deepEqual(one.lines.filter((line) => line.axis === "tool").map((line) => line.text), [
    "2. get_payment_approval · 성공",
    "3. get_payment_eligibility · 성공",
  ]);
  assert.match(one.toolCallsNote, /일부 기록만 보고됨/);
  assert.match(one.toolCallsNote, /제외된 호출 기록 6건/);
});

test("same-name attempts retain producer IDs that are stable and scoped to the turn", () => {
  const first = buildRunRecordTurn(t, turn({
    index: 4,
    invocationId: "invoke-a",
    usage: paymentUsage([...PAYMENT_CALLS].reverse()),
  }));
  const ids = first.lines.filter((line) => line.axis === "tool").map((line) => line.id);
  assert.deepEqual(ids, [
    "record-4-tool-call-invoke-a-11111111111141118111111111111111",
    "record-4-tool-call-invoke-a-22222222222242228222222222222222",
    "record-4-tool-call-invoke-a-33333333333343338333333333333333",
  ]);
  assert.equal(new Set(ids).size, 3);
  const reordered = buildRunRecordTurn(t, turn({
    index: 4, invocationId: "invoke-a", usage: paymentUsage(),
  }));
  assert.deepEqual(reordered.lines.map((line) => line.id), ids);
  const otherTurn = buildRunRecordTurn(t, turn({
    index: 5, invocationId: "invoke-b", usage: paymentUsage(),
  }));
  assert.ok(otherTurn.lines.every((line) => !ids.includes(line.id)));
});

test("conflicting producer IDs or sequences cannot invent a success or prerequisite recovery", () => {
  for (const conflicting of [
    { ...PAYMENT_CALLS[2], event_id: PAYMENT_CALLS[0].event_id },
    { ...PAYMENT_CALLS[2], sequence: 1 },
  ]) {
    const one = buildRunRecordTurn(t, turn({
      usage: paymentUsage([PAYMENT_CALLS[0], conflicting, PAYMENT_CALLS[1]]),
    }));
    assert.deepEqual(one.lines.filter((line) => line.axis === "tool").map((line) => line.text), [
      "2. get_payment_approval · 성공",
    ]);
    assert.match(one.toolCallsNote, /일부 기록만 보고됨/);
    assert.match(one.toolCallsNote, /제외된 호출 기록 2건/);
    assert.ok(one.alerts.every((alert) => alert.id !== "record-1-alert-prerequisite"));
  }
});

test("an explicitly reported empty list differs from missing or unobservable call records", () => {
  const empty = buildRunRecordTurn(t, turn({
    usage: { ...usage({}, { tool_calls: [] }), tool_calls_status: "reported" },
  }));
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.alerts.length, 0);
  assert.equal(empty.toolCallsNote, "agent 자기보고 · 보고된 도구 호출 시도 없음");

  const absent = buildRunRecordTurn(t, turn({ usage: usage() }));
  assert.match(absent.toolCallsNote, /기록 미보고/);
  for (const status of ["partial", "unknown", "unreported"] as const) {
    const unobserved = buildRunRecordTurn(t, turn({
      usage: { ...usage({}, { tool_calls: [] }), tool_calls_status: status },
    }));
    assert.equal(unobserved.lines.length, 0);
    assert.match(unobserved.toolCallsNote, /미관측|미확인/);
    assert.doesNotMatch(unobserved.toolCallsNote, /시도 없음/);
  }
});

test("ordinary per-call errors remain tool failures without inventing a prerequisite from raw text", () => {
  for (const status of ["error", "cancelled"] as const) {
    const one = buildRunRecordTurn(t, turn({
      lines: ["ERROR agent.main prerequisite_not_satisfied: get_payment_approval"],
      usage: {
        ...usage({}, {
          tool_metrics: undefined,
          tool_calls: [{
            ...PAYMENT_CALLS[0], status, reason_code: undefined, required_tools: undefined,
          }],
        }),
        tool_calls_status: "reported",
      },
    }));
    assert.equal(one.alerts.length, 1);
    assert.equal(one.alerts[0].id, "record-1-alert-unobserved");
    assert.match(one.lines[0].text, /get_payment_eligibility/);
    assert.equal(one.toolReport, null);
    assert.doesNotMatch(one.alerts[0].why, /get_payment_approval|선행/);
    assert.equal(one.failed, true);
    assert.match(one.alerts[0].raw, /prerequisite_not_satisfied/);
  }
});

test("a success before the cancellation or on another target does not establish a later recovery", () => {
  for (const calls of [
    [PAYMENT_CALLS[0]],
    [PAYMENT_CALLS[0], PAYMENT_CALLS[1]],
    [{ ...PAYMENT_CALLS[2], sequence: 1 }, { ...PAYMENT_CALLS[0], sequence: 2 }],
    [PAYMENT_CALLS[0], {
      ...PAYMENT_CALLS[2], tool_name: "different-mcp___get_payment_eligibility",
    }],
  ]) {
    const one = buildRunRecordTurn(t, turn({ usage: paymentUsage(calls) }));
    assert.equal(one.toolReport!.id, "record-1-report-prerequisite");
    assert.equal(one.toolReport!.next, "먼저 get_payment_approval 호출의 성공 확인이 필요해요.");
    assert.equal(one.failed, true);
  }
});

test("an unresolved later cancellation takes precedence over an earlier recovered cancellation", () => {
  const one = buildRunRecordTurn(t, turn({
    usage: paymentUsage([
      ...PAYMENT_CALLS,
      { ...PAYMENT_CALLS[0], event_id: "44444444444444448444444444444444", sequence: 4 },
    ]),
  }));
  assert.equal(one.alerts.length, 1);
  assert.equal(one.toolReport!.id, "record-1-report-prerequisite");
  assert.equal(one.toolReport!.next, "먼저 get_payment_approval 호출의 성공 확인이 필요해요.");
  assert.equal(one.toolReport!.tone, "error");
  assert.equal(one.failed, true);
});

test("a recovered prerequisite call does not hide a separate reported tool failure", () => {
  const one = buildRunRecordTurn(t, turn({
    usage: paymentUsage([
      ...PAYMENT_CALLS,
      {
        ...PAYMENT_CALLS[1], event_id: "44444444444444448444444444444444",
        sequence: 4, status: "error",
      },
    ]),
  }));
  assert.equal(one.alerts.length, 1);
  assert.equal(one.toolReport!.id, "record-1-report-prerequisite");
  assert.equal(one.failed, true);
  assert.equal(one.toolReport!.tone, "error");
  assert.match(one.toolReport!.next, /이후 get_payment_eligibility 호출은 성공/);
  assert.match(one.toolReport!.next, /다른 실패 기록/);
});

test("WEB-R1: aggregate-only failures survive a retained recovered prerequisite without inventing attempt rows", () => {
  for (const [name, metric, expectedFailures] of [
    ["payment-worksho-mcp___list_invoices", { call_count: 1, success_count: 0, error_count: 1 }, "list_invoices 실패 1회"],
    ["payment-worksho-mcp___get_payment_eligibility", { call_count: 3, success_count: 1, error_count: 2 }, "get_payment_eligibility 실패 2회"],
    ["different-mcp___get_payment_eligibility", { call_count: 1, success_count: 0, error_count: 1 }, "get_payment_eligibility 실패 1회"],
  ] as const) {
    const report = paymentUsage(PAYMENT_CALLS, {
      tool_calls_status: "partial",
      tool_calls_discarded_count: 1,
    });
    assert.ok(report.metrics?.tool_metrics);
    report.metrics.tool_metrics[name] = metric;
    const one = buildRunRecordTurn(t, turn({ usage: report }));
    assert.equal(one.failed, true, name);
    assert.equal(one.alerts.length, 1);
    assert.equal(one.toolReport!.tone, "error");
    assert.match(one.toolReport!.why, /get_payment_approval/);
    assert.ok(one.toolReport!.next.includes(expectedFailures), one.toolReport!.next);
    assert.match(one.toolReport!.next, /개별 기록에 없는 실패/);
    assert.match(one.toolReport!.next, /호출 순서와 이후 성공 여부는 확인하지 못/);
    assert.deepEqual(one.lines.filter((line) => line.axis === "tool").map((line) => line.text), [
      "1. get_payment_eligibility · 실행 차단",
      "2. get_payment_approval · 성공",
      "3. get_payment_eligibility · 성공",
    ]);
    // Three retained attempts plus four aggregate calls must remain four, not seven.
    assert.equal(activitySummary(t, [turn({ usage: report })]).selfReportedToolCalls, 4);
  }
});

test("WEB-R2: invocation failure after tool recovery keeps error severity and both error details", () => {
  for (const locale of ["ko", "en"] as const) {
    for (const logs of [[], [ERROR_LINE]]) {
      const one = buildRunRecordTurn(translator(locale), turn({
        state: "error",
        gate: "unknown",
        errorText: "INDEPENDENT_INVOCATION_FAILURE",
        lines: logs,
        usage: paymentUsage(PAYMENT_CALLS, { tool_calls_status: "partial" }),
      }));
      assert.equal(one.failed, true);
      assert.equal(one.alerts.length, 1);
      assert.equal(one.alerts[0].id, "record-1-alert-invoke");
      assert.equal(one.alerts[0].tone, "error");
      assert.match(one.toolReport!.why, /get_payment_approval/);
      assert.match(one.toolReport!.next, /get_payment_eligibility/);
      assert.match(
        one.toolReport!.next,
        locale === "ko" ? /이번 agent 호출은 실패/ : /agent invocation failed/i,
      );
      assert.ok(one.alerts[0].raw.includes("INDEPENDENT_INVOCATION_FAILURE"));
      if (logs.length > 0) {
        assert.match(one.alerts[0].raw, /Traceback: boom/);
      } else {
        assert.equal(one.alerts[0].raw, "INDEPENDENT_INVOCATION_FAILURE");
      }
    }
  }
});

test("malformed reporting envelopes retain only useful legacy summaries and disclose missing order", () => {
  for (const raw of [null, {}, "private error text", 42]) {
    const one = buildRunRecordTurn(t, turn({ usage: paymentUsage(raw) }));
    const tools = one.lines.filter((line) => line.axis === "tool");
    assert.equal(tools.length, 2);
    assert.ok(tools.every((line) => line.axisLabel === "도구 요약"));
    assert.ok(tools.every((line) => !/^\d+\./.test(line.text)));
    assert.match(one.toolCallsNote, /완전성 미확인/);
    assert.match(one.toolCallsNote, /개별 호출 순서 미보고/);
    assert.doesNotMatch(JSON.stringify(one), /private error text/);
  }
  for (const envelope of [
    { tool_calls_status: "new-status" },
    { tool_calls_status: undefined },
    { tool_calls_status: "unreported" },
    { tool_calls_discarded_count: -1 },
    { tool_calls_discarded_count: "2" },
  ]) {
    const one = buildRunRecordTurn(t, turn({ usage: paymentUsage(PAYMENT_CALLS, envelope) }));
    assert.equal(one.lines.filter((line) => line.axis === "tool").length, 3);
    assert.match(one.toolCallsNote, /완전성 미확인/);
  }
});

test("unknown and retry results never render as successful attempts", () => {
  for (const [status, text] of [
    ["unknown", "결과 미관측"],
    ["not-a-known-status", "결과 미관측"],
    [null, "결과 미관측"],
    ["retry", "재시도 예정"],
    ["cancelled", "취소"],
    ["error", "실패"],
  ]) {
    const one = buildRunRecordTurn(t, turn({
      usage: paymentUsage([{ ...PAYMENT_CALLS[1], sequence: 1, status }]),
    }));
    const tools = one.lines.filter((line) => line.axis === "tool");
    assert.deepEqual(tools.map((line) => line.text), [`1. get_payment_approval · ${text}`]);
    assert.doesNotMatch(tools[0].text, /성공/);
  }
});

test("only a known cancellation with an entire valid prerequisite list can explain PRECEDES", () => {
  for (const details of [
    { reason_code: "unknown_reason" },
    { reason_code: "prerequisite_not_satisfied: get_payment_approval" },
    { required_tools: undefined },
    { required_tools: [] },
    { required_tools: ["payment-worksho-mcp___get_payment_approval", null] },
    { required_tools: ["unqualified_tool"] },
    { required_tools: Array.from({ length: 33 }, () => "payment-worksho-mcp___get_payment_approval") },
    { status: "error" },
    { status: "success" },
  ]) {
    const one = buildRunRecordTurn(t, turn({
      usage: paymentUsage([{ ...PAYMENT_CALLS[0], ...details }]),
    }));
    assert.ok(one.alerts.every((alert) => alert.id !== "record-1-alert-prerequisite"));
    assert.ok(one.lines.every((line) => !line.text.includes("실행 차단")));
  }
});

test("ko and en explain every required tool and distinguish a later call's success", () => {
  for (const locale of ["ko", "en"] as const) {
    const tr = translator(locale);
    const one = buildRunRecordTurn(tr, turn({
      usage: paymentUsage([{
        ...PAYMENT_CALLS[0],
        required_tools: [
          "payment-worksho-mcp___get_payment_approval",
          "orders-mcp___get_order_receipt",
        ],
      }, PAYMENT_CALLS[2]]),
    }));
    assert.equal(one.alerts.length, 1);
    const alert = one.toolReport!;
    assert.match(alert.why, /get_payment_eligibility/);
    assert.match(alert.why, /get_payment_approval, get_order_receipt/);
    assert.match(alert.next, /get_payment_eligibility/);
    if (locale === "en") {
      assert.equal(
        alert.why,
        "The agent's execution record reports that get_payment_eligibility was blocked because get_payment_approval, get_order_receipt had not yet succeeded.",
      );
      assert.equal(alert.next, "A later call to get_payment_eligibility succeeded.");
      assert.match(one.toolCallsNote, /call-start order/);
      assert.match(one.toolCallsNote, /parallel calls may finish in a different order/);
    }
    assert.doesNotMatch(alert.next, /invoice|same arguments|business complete|같은 인자|업무 완료/);
  }
});

test("an invocation gate denial still outranks a reported prerequisite cancellation", () => {
  const one = buildRunRecordTurn(t, turn({ gate: "deny", usage: paymentUsage() }));
  assert.deepEqual(one.alerts.map((alert) => alert.id), ["record-1-alert-gate"]);
  assert.equal(one.failed, true);
});

test("per-call rows never change aggregate summary counts or merge runtime-log counts", () => {
  const report = paymentUsage([...PAYMENT_CALLS].reverse());
  const before = structuredClone(report);
  const input = turn({
    usage: report,
    lines: [MODEL_LINE, EVENT_LINE, ERROR_LINE, "Tool #1: get_payment_eligibility"],
  });
  const record = buildRunRecordTurn(t, input);
  assert.equal(record.lines.filter((line) => line.axis === "tool").length, 3);
  assert.deepEqual(activitySummary(t, [input]), {
    turnCount: 1,
    modelInvokes: 1,
    toolCalls: 1,
    selfReportedToolCalls: 3,
    selfReportedAvailable: true,
    memoryHits: 1,
    errors: 1,
  });
  assert.deepEqual(report, before);
  const legacy = { ...report, metrics: { tool_metrics: report.metrics?.tool_metrics } };
  assert.deepEqual(
    activitySummary(t, [turn({ ...input, usage: legacy })]),
    activitySummary(t, [input]),
  );
});

test("the attempt list is bounded and truncation remains visible", () => {
  const calls = Array.from({ length: 201 }, (_, index) => ({
    ...PAYMENT_CALLS[1],
    event_id: (index + 1).toString(16).padStart(32, "0"),
    sequence: index + 1,
  }));
  const one = buildRunRecordTurn(t, turn({ usage: paymentUsage(calls) }));
  const tools = one.lines.filter((line) => line.axis === "tool");
  assert.equal(tools.length, 200);
  assert.equal(tools[199].text, "200. get_payment_approval · 성공");
  assert.match(one.toolCallsNote, /일부 기록만 보고됨/);
  assert.match(one.toolCallsNote, /제외된 호출 기록 1건/);
});

test("the API's explicit unreported state survives an absent usage report", () => {
  const one = buildRunRecordTurn(t, turn({
    usage: {
      status: "unknown",
      source: null,
      reason: "agent_usage_not_reported",
      remediation: null,
      metrics: null,
      tool_calls_status: "unreported",
      tool_calls_discarded_count: 0,
    },
  }));
  assert.equal(one.toolCallsNote, "개별 도구 호출 기록 미보고 · 호출 순서 미관측");
  assert.equal(one.lines.length, 0);
});

test("a parsed invocation error retains ordered attempts, partial status, scope, and invocation identity", async (context) => {
  const report = paymentUsage(PAYMENT_CALLS, {
    tool_calls_status: "partial",
    tool_calls_discarded_count: 1,
    tool_calls_scope_status: "reported",
  });
  assert.ok(report.metrics);
  report.metrics.tool_calls_scope = {
    trace_id: "11111111111111111111111111111111",
    root_span_id: "2222222222222222",
  };
  const detail = {
    message: "runtime failed",
    usage: report,
    invocation_id: "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa",
  };
  context.mock.method(globalThis, "fetch", async () =>
    Response.json({ detail }, { status: 502 }),
  );

  await assert.rejects(request("/api/playground/invoke"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    // Exercise the real request parser: responseDetail is already FastAPI's inner detail.
    assert.deepEqual(error.responseDetail, detail);
    const observation = invokeFailureObservation(error);
    assert.deepEqual(observation, {
      usage: report,
      invocationId: "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa",
    });
    const one = buildRunRecordTurn(t, turn({
      ...observation,
      state: "error",
      gate: gateFromStatus(error.status),
      errorText: error.message,
    }));
    assert.deepEqual(one.lines.filter((line) => line.axis === "tool").map((line) => line.text), [
      "1. get_payment_eligibility · 실행 차단",
      "2. get_payment_approval · 성공",
      "3. get_payment_eligibility · 성공",
    ]);
    assert.equal(
      one.lines[0].id,
      "record-1-tool-call-aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa-11111111111141118111111111111111",
    );
    assert.match(one.toolCallsNote, /일부 기록만 보고됨/);
    assert.match(one.toolCallsNote, /제외된 호출 기록 1건/);
    assert.match(one.toolReport!.why, /get_payment_approval/);
    assert.equal(one.failed, true, "A later tool success must not turn the failed invocation into success");
    assert.equal(one.alerts[0].tone, "error");
    assert.equal(one.alerts[0].raw, "runtime failed");
    return true;
  });
});

test("error observations accept a wrapped detail without mixing fields from different envelopes", () => {
  const report = paymentUsage();
  const detail = { usage: report, invocation_id: "same-invocation" };
  const expected = { usage: report, invocationId: "same-invocation" };
  assert.deepEqual(
    invokeFailureObservation(new ApiError("runtime failed", 502, undefined, detail)),
    expected,
  );
  assert.deepEqual(
    invokeFailureObservation(new ApiError("runtime failed", 502, undefined, {
      detail,
      usage: usage(),
      invocation_id: "wrong-outer-invocation",
    })),
    expected,
  );
  assert.deepEqual(
    invokeFailureObservation(new ApiError("runtime failed", 502, undefined, {
      detail: {},
      ...detail,
    })),
    {},
  );
});

test("unknown error usage stays unknown and never overrides invocation gate denial", () => {
  const report: InvocationUsage = {
    status: "unknown",
    source: null,
    reason: "invocation_failed",
    remediation: null,
    metrics: null,
    tool_calls_status: "unknown",
    tool_calls_discarded_count: 0,
  };
  const error = new ApiError("not allowed", 403, undefined, {
    usage: report, invocation_id: "denied-invocation",
  });
  const observation = invokeFailureObservation(error);
  assert.deepEqual(observation, { usage: report, invocationId: "denied-invocation" });
  const one = buildRunRecordTurn(t, turn({
    ...observation,
    state: "error",
    gate: gateFromStatus(error.status),
    errorText: error.message,
  }));
  assert.equal(one.lines.length, 0);
  assert.match(one.toolCallsNote, /완전성 미확인/);
  assert.deepEqual(one.alerts.map((alert) => alert.id), ["record-1-alert-gate"]);
  assert.equal(one.failed, true);
});

test("absent and malformed failure metadata never manufactures usage or an invocation ID", () => {
  for (const error of [
    new Error("network failed"),
    new Error(JSON.stringify({ usage: paymentUsage(), invocation_id: "from-error-text" })),
    new ApiError("legacy failure", 502),
    new ApiError("legacy failure", 502, undefined, "error text"),
    new ApiError("invalid detail", 502, undefined, []),
    { responseDetail: { usage: paymentUsage(), invocation_id: "not-an-api-error" } },
  ]) {
    assert.deepEqual(invokeFailureObservation(error), {});
  }
  for (const malformedUsage of [null, [], "usage text", {}, { status: "observed", metrics: [] }]) {
    assert.deepEqual(
      invokeFailureObservation(new ApiError("runtime failed", 502, undefined, {
        usage: malformedUsage, invocation_id: "still-known",
      })),
      { invocationId: "still-known" },
    );
  }
  for (const invalidId of [undefined, null, "", "  ", 23, {}, []]) {
    const report = paymentUsage();
    assert.deepEqual(
      invokeFailureObservation(new ApiError("runtime failed", 502, undefined, {
        usage: report, invocation_id: invalidId,
      })),
      { usage: report },
    );
  }
});

test("a running turn says nothing about tools — no report is not 「no tools」", () => {
  const running = only(buildRunRecord(t, [turn({ state: "running", roundTripMs: null })]));
  assert.equal(running.lines.length, 0);
  assert.equal(running.elapsed, null);
  assert.equal(running.running, true);
});

// ── 분량·종료 ─────────────────────────────────────────────────────────────────

test("tokens print only when reported, and are never folded to 0", () => {
  const withTokens = only(buildRunRecord(t, [turn({
    usage: usage({}, { total_tokens: 1240 }),
  })]));
  const line = withTokens.lines.find((item) => item.axis === "usage");
  assert.ok(line);
  // 자리 구분이 들어가야 해요 — 라이브에서 `16156 토큰` 으로 붙어 나온 걸 잡은 자리예요.
  assert.equal(line.text, t("record.line.tokens", { tokens: "1,240" }));
  assert.match(line.text, /1,240/);

  // 보고가 없으면 줄이 아예 없어요 — 「0 토큰」으로 그리면 없는 사실을 만들어요.
  const without = only(buildRunRecord(t, [turn({ usage: usage({}) })]));
  assert.equal(without.lines.filter((item) => item.axis === "usage").length, 0);
});

test("a normal end makes no stop line; a limit does", () => {
  // ⚠️ 토큰 카운터가 하나라도 있어야 `selfReportedUsage` 가 `observed` 로 판정해요 —
  // 카운터가 0 개면 「사용량은 왔는데 셀 게 없다」라서 중단 사유도 미관측으로 남아요.
  const normal = only(buildRunRecord(t, [turn({
    usage: usage({}, { total_tokens: 10, stop_reason: "end_turn" }),
  })]));
  assert.equal(normal.lines.filter((item) => item.axis === "stop").length, 0);

  const limited = only(buildRunRecord(t, [turn({
    usage: usage({}, { total_tokens: 10, limit_hit: "iteration_limit" }),
  })]));
  const stop = limited.lines.find((item) => item.axis === "stop");
  assert.ok(stop, "한도 종료가 줄로 안 나왔어요");
  assert.equal(stop.axisLabel, t("record.axis.stop"));
});

// ── 오류 카드 ─────────────────────────────────────────────────────────────────

test("a denied invoke gate is an alert that names no rule it did not observe", () => {
  const denied = only(buildRunRecord(t, [turn({ state: "error", gate: "deny" })]));
  assert.deepEqual(denied.alerts.map((alert) => alert.id), ["record-1-alert-gate"]);
  const alert = denied.alerts[0];
  assert.equal(alert.tone, "error");
  assert.ok(alert.title && alert.why && alert.next, "세 조각이 다 있어야 카드예요");
  // 사유 코드는 응답에 없어요 — 소유자·allowlist·group 중 무엇이었는지 말하지 않아요.
  assert.doesNotMatch(alert.why, /OWNER|PRINCIPAL_ALLOWED|GROUP_ALLOWED/);
});

test("a non-403 failure keeps the raw text reachable", () => {
  const failed = only(buildRunRecord(t, [turn({
    state: "error",
    gate: "unknown",
    errorText: "502 Bad Gateway — upstream closed",
  })]));
  const alert = failed.alerts.find((item) => item.id === "record-1-alert-invoke");
  assert.ok(alert);
  assert.equal(alert.raw, "502 Bad Gateway — upstream closed");
});

test("a tool that errored raises an alert and marks the line", () => {
  const one = only(buildRunRecord(t, [turn({
    usage: usage({
      "order-table-mcp___request_return": { call_count: 1, success_count: 0, error_count: 1 },
    }),
  })]));
  const alert = one.alerts.find((item) => item.id === "record-1-alert-unobserved");
  assert.ok(alert, "도구 실패 카드가 없어요");
  assert.match(alert.why, /확인하지 못했어요/);
  assert.equal(one.failed, true);
  const line = one.lines.find((item) => item.axis === "tool");
  assert.ok(line);
  assert.equal(
    line.text,
    t("record.line.toolWithErrors", { tool: "request_return", success: 0, errors: 1 }),
  );
  // 음성 대조 — 성공만 한 도구는 카드를 만들지 않아요.
  const clean = only(buildRunRecord(t, [turn({
    usage: usage({
      "order-table-mcp___list_orders": { call_count: 1, success_count: 1, error_count: 0 },
    }),
  })]));
  assert.equal(clean.alerts.length, 0);
  assert.equal(clean.failed, false);
});

test("one failure prints one card, and the log raw rides along (regression contract, 2026-09-12)", () => {
  // 한 번의 도구 실패가 자기보고 `errorCount` 와 런타임 ERROR 로그에 «둘 다» 남아서 같은 사건이
  // 두 장으로 그려졌어요(라이브 스크린샷). 이제 한 장이고 원문은 그 카드에 붙어요.
  const one = only(buildRunRecord(t, [turn({
    lines: [ERROR_LINE],
    usage: usage({
      "user-table-mcp___update_user": { call_count: 1, success_count: 0, error_count: 1 },
    }),
  })]));
  assert.equal(one.alerts.length, 1, "오류 카드가 한 장이 아니에요");
  assert.equal(one.alerts[0].id, "record-1-alert-unobserved");
  assert.match(one.alerts[0].raw, /Traceback: boom/, "런타임 원문이 버려졌어요");
});

test("a span-proven approval denial supplies guidance; without evidence the same turn stays pending", () => {
  const failing = turn({
    invocationId: "A",
    usage: usage({
      "user-table-mcp___update_user": { call_count: 1, success_count: 0, error_count: 1 },
    }),
  });
  const withCause = only(buildRunRecord(t, [failing], {
    A: { phase: "observed", response: {
      status: "observed", more_available: false,
      denials: [{ tool_name: "user-table-mcp___update_user", denial_reason: "tool_pending_approval" }],
    } },
  }));
  assert.equal(withCause.alerts.length, 1);
  assert.equal(withCause.alerts[0].id, "record-1-alert-span");
  assert.equal(withCause.alerts[0].tone, "warn");
  assert.match(withCause.alerts[0].why, /update_user/);
  assert.doesNotMatch(withCause.alerts[0].next, /MCP/);
  assert.match(withCause.alerts[0].next, /관리자/);
  const withoutCause = only(buildRunRecord(t, [failing]));
  assert.deepEqual(withoutCause.alerts, []);
  assert.equal(withoutCause.spanObservation?.phase, "pending");
});

test("a denied gate outranks a tool cause — still one card", () => {
  const denied = only(buildRunRecord(t, [turn({
    state: "error",
    gate: "deny",
    usage: usage({
      "user-table-mcp___update_user": { call_count: 1, success_count: 0, error_count: 1 },
    }),
  })]));
  assert.deepEqual(denied.alerts.map((a) => a.id), ["record-1-alert-gate"]);
});

test("the three observed causes each have ko·en copy with the tool placeholder", () => {
  const en = translator("en");
  for (const cause of ["pending_approval", "not_requested", "missing"] as const) {
    for (const [locale, tr] of [["ko", t], ["en", en]] as const) {
      const why = catalogValue(locale, `record.alert.toolCause.${cause}.why`);
      assert.ok(why?.includes("{tool}"), `${locale}/${cause}: {tool} 자리가 없어요`);
      assert.ok(tr(`record.alert.toolCause.${cause}.title`).trim().length > 0);
      assert.ok(tr(`record.alert.toolCause.${cause}.next`).trim().length > 0);
    }
  }
});

test("a runtime error log becomes an alert that carries the raw line", () => {
  const one = only(buildRunRecord(t, [turn({ lines: [ERROR_LINE] })]));
  const alert = one.alerts.find((item) => item.id === "record-1-alert-unobserved");
  assert.ok(alert);
  assert.match(alert.raw, /Traceback: boom/);
});

// ── 배선 검사 ──────────────────────────────────────────────────────────────────

const REPO_ROOT = new URL("../../../../", import.meta.url);

function source(path: string): string {
  const url = new URL(path, REPO_ROOT);
  assert.ok(existsSync(url), `대상 파일이 없어요: ${path}`);
  const text = readFileSync(url, "utf8");
  assert.ok(text.length > 0, `${path} 를 읽지 못했어요`);
  return text;
}

function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

test("the chat error finishTurn forwards response observations while retaining failure state and message", () => {
  const code = codeOnly(source("web/src/components/playground/PlaygroundChat.tsx"));
  const errorPatch = [...code.matchAll(/finishTurn\(\{([\s\S]*?)\}\);/g)]
    .map((match) => match[1])
    .find((patch) => /state:\s*"error"/.test(patch));
  assert.ok(errorPatch, "The production error finishTurn call must be present");
  assert.match(errorPatch, /\.\.\.invokeFailureObservation\(e\)/);
  assert.match(errorPatch, /errorText:\s*errText/);
  assert.match(errorPatch, /gate:\s*gateFromStatus\(e instanceof ApiError \? e\.status : 0\)/);
});

test("the Playground renders the new screens and not the retired ones", () => {
  const code = codeOnly(source("web/src/components/playground/PlaygroundChat.tsx"));

  // 계측기 확인 — 주석을 잡으면 아래 `doesNotMatch` 가 공허하게 통과해요.
  assert.match(code, /export function PlaygroundChat/);
  assert.doesNotMatch(
    codeOnly("// <ActivityTree nodes={nodes}"),
    /<ActivityTree/,
    "계측기가 주석을 잡으면 아래 단정이 공허해요",
  );

  assert.match(code, /<RunRecord/);
  assert.match(code, /<AgentStatusCards/);
  // 폐기 화면이 되살아나면 두 벌이 나란히 렌더돼요.
  assert.doesNotMatch(code, /<ActivityTree/);
  assert.doesNotMatch(code, /<RunConfigPanel/);
});

test("MO-70: production wiring keeps invocation scope, cancellation, accessible pending and retry", () => {
  const chat = codeOnly(source("web/src/components/playground/PlaygroundChat.tsx"));
  const hook = codeOnly(source("web/src/components/playground/useToolSpanObservations.ts"));
  const record = codeOnly(source("web/src/components/playground/RunRecord.tsx"));
  const api = codeOnly(source("web/src/lib/api/playground.ts"));
  assert.match(chat, /useToolSpanObservations\(\s*JSON\.stringify\(\[recordId, sessionId\]\), turns, t/);
  assert.match(chat, /buildRunRecord\(t, turns, toolSpans\.observations, config\?\.declared\.tools\)/);
  assert.doesNotMatch(chat, /mergeObservedDenials|observedToolFailureCauses|denialInvocationId|useSWR/);
  assert.match(hook, /new InvocationSpanObserver\(listInvocationToolDenials\)/);
  assert.match(hook, /observer\.dispose\(\)/);
  assert.match(hook, /observer\.ensure\(turn\.invocationId\)/);
  assert.match(record, /role="progressbar"/);
  assert.match(record, /aria-label=\{t\("record\.span\.pending"\)\}/);
  assert.doesNotMatch(record, /aria-valuenow|aria-valuemax/);
  assert.match(record, /onRetryObservation\(turn\.invocationId!\)/);
  assert.match(chat, /onRetryObservation=\{toolSpans\.retry\}/);
  assert.match(api, /listInvocationToolDenials\([\s\S]*?signal\?: AbortSignal[\s\S]*?\/tool-denials`,\s*\{ signal \}/);
});

test("the record screen still discloses why the log read is not everything (IH-186)", () => {
  const code = codeOnly(source("web/src/components/playground/RunRecord.tsx"));
  assert.match(code, /export function RunRecord/);
  // 서버 사유를 안 읽으면 `empty` + `session_stream_not_found` 가 「관측 가능」으로 그려져요.
  assert.match(code, /runtimeLogReasonMessage\(t, runtimeLogs\.reason\)/);
  // 도구마다 반복되던 Cedar 미관측 노드를 뺀 대신, 「어디에 기록이 있나」를 한 문장으로 남겨요.
  assert.match(code, /t\("record\.decisionAudit"\)/);
  assert.ok(catalogValue("ko", "record.decisionAudit")?.includes("감사"));
  assert.ok(catalogValue("en", "record.decisionAudit")?.includes("audit"));
});

test("the record screen never merges the two tool-count sources", () => {
  const code = codeOnly(source("web/src/components/playground/RunRecord.tsx"));
  // 요약표 도구 칸은 자기보고 하나만 읽어요.
  assert.match(code, /summary\.selfReportedToolCalls/);
  assert.match(code, /summary\.selfReportedAvailable/);
  // 두 축을 더하는 코드가 있으면 화면이 조용히 「총계」를 주장해요.
  assert.doesNotMatch(code, /selfReportedToolCalls\s*\+\s*summary\.toolCalls/);
  assert.doesNotMatch(code, /summary\.toolCalls\s*\+/);
});

test("the run-record module reads the subject, not the rendered label", () => {
  const code = codeOnly(source("web/src/lib/playground/runRecord.ts"));
  // 라벨 비교로 사건을 판정하면 문구를 다듬는 순간 조용히 어긋나요.
  assert.match(code, /\.subject === "memory\.retrieved"/);
  assert.doesNotMatch(code, /=== t\("node\.memory/);
});

test("the English record vocabulary exists for every key the module reads", () => {
  const en = translator("en");
  for (const key of [
    "record.title", "record.live", "record.empty", "record.turnLabel", "record.elapsed",
    "record.rawLabel", "record.decisionAudit", "record.axis.usage", "record.axis.stop",
    "record.line.memoryRetrieved", "record.line.tool", "record.line.toolWithErrors",
    "record.line.memorySaved", "record.line.memorySavedMany", "record.line.tokens",
    "record.pendingHint.title", "record.pendingHint.why", "record.pendingHint.next",
  ]) {
    assert.ok(en(key).trim().length > 0, `en 문구가 비었어요: ${key}`);
  }
});

test("the pending-approval hint never claims it caused the failure", () => {
  for (const locale of ["ko", "en"] as const) {
    const why = catalogValue(locale, "record.pendingHint.why");
    assert.ok(why, `${locale} 힌트 문구가 없어요`);
    // 도구 인가 거부 사유는 이 화면으로 오지 않아요 — 「막혔어요」로 단정하면 관측하지 않은
    // 인과를 주장하는 거예요.
    if (locale === "ko") {
      assert.match(why, /막힐 수 있어요/);
      assert.doesNotMatch(why, /때문에 막혔어요/);
    } else {
      assert.match(why, /may be blocked/);
      assert.doesNotMatch(why, /\bwas blocked by\b/);
    }
  }
});

test("buildRunRecordTurn and buildRunRecord agree", () => {
  const single = buildRunRecordTurn(t, turn());
  assert.deepEqual(buildRunRecord(t, [turn()]), [single]);
});
