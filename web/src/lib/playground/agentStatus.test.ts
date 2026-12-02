import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  type AgentStatusCard,
  agentStatusCards,
  MODEL_DISPLAY_NAMES,
  modelDisplayName,
  mergeObservedDenials,
  pendingApprovalToolCount,
  toolKey,
  toolLineLevel,
  type ToolFailureCause,
} from "./agentStatus.ts";
import type {
  AgentRunConfig,
  ObservedRunConfig,
  ReconciliationVerdict,
  ToolApproval,
  ToolGrant,
  ToolRowStatus,
  Translate,
} from "./runConfig.ts";

// ── 번역기는 «실물 카탈로그» 에서 만들어요 ─────────────────────────────────────
//
// 키 이름을 돌려주는 stub 을 쓰면 아래 문장 단정이 한꺼번에 공허해져요. 없는 키는 던져요.
// 공유 helper 로 빼지 않는 건 의도예요(병행 브랜치가 같은 파일을 건드리면 충돌해요).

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

// ── fixture ────────────────────────────────────────────────────────────────────

const OBSERVED_OK: ObservedRunConfig = {
  status: "ok",
  reason: "",
  model: { status: "ok", model_id: "global.anthropic.claude-sonnet-5" },
  tools: ["order-table-mcp___list_orders"],
  conversation_manager: { name: "SlidingWindowConversationManager", parameters: {} },
  memory: { mode: "MANAGED", session_manager_attached: true, configuration_status: "ok",
    runtime_retrieval_namespaces: ["/strategies/SEMANTIC/actors/x"] },
  memory_resource: { status: "ok", reason: "", strategies: ["SEMANTIC"] },
  limits: { max_iterations: 15 },
};

const NOT_PROBED: ObservedRunConfig = {
  status: "not_probed",
  reason: "아직 확인하지 않았어요",
  model: null,
  tools: null,
  conversation_manager: null,
  memory: null,
  memory_resource: null,
  limits: null,
};

function config(overrides: Partial<AgentRunConfig> = {}): AgentRunConfig {
  return {
    record_id: "rec-1",
    declared: {
      model: { alias: "sonnet-5", bedrock_model_id: "global.anthropic.claude-sonnet-5" },
      tools: [{
        kind: "mcp",
        asset_id: "asset-1",
        target_name: "order-table-mcp",
        operation: "list_orders",
        label: "order-table-mcp:list_orders",
        operations_declared: true,
        expected_tool_names: ["order-table-mcp___list_orders"],
      }],
      memory: {
        mode: "MANAGED",
        strategies: ["SEMANTIC"],
        namespaces: { SEMANTIC: ["/strategies/SEMANTIC/actors/x"] },
        retention_days: 90,
        memory_id_present: true,
      },
      conversation_manager: { declared: null, actual: null, verdict: "coherent" },
    },
    observed: OBSERVED_OK,
    model_reconciliation: {
      expected_model_id: "global.anthropic.claude-sonnet-5",
      observed_model_id: "global.anthropic.claude-sonnet-5",
      verdict: "coherent",
    },
    memory_reconciliation: {
      expected: { mode: "MANAGED", strategies: ["SEMANTIC"] },
      observed: { mode: "MANAGED", strategies: ["SEMANTIC"] },
      verdict: "coherent",
    },
    reconciliation: [{
      kind: "mcp",
      label: "order-table-mcp:list_orders",
      expected_tool_names: ["order-table-mcp___list_orders"],
      observed: true,
    }],
    tool_authorization: [{
      kind: "mcp",
      label: "order-table-mcp:list_orders",
      expected_tool_names: ["order-table-mcp___list_orders"],
      approval: "approved", grant: "granted",
    }],
    unexpected_tools: { status: "judged", names: [] },
    logging_outlet: { status: "unknown", reason: "", source: "unobserved", as_of: null },
    ...overrides,
  };
}

function card(cfg: AgentRunConfig, id: AgentStatusCard["id"]): AgentStatusCard {
  const found = agentStatusCards(t, cfg).find((item) => item.id === id);
  assert.ok(found, `${id} 카드가 없어요`);
  return found;
}

// ── 모델 카드 ──────────────────────────────────────────────────────────────────

test("the model card folds the reconciliation verdict into one tag", () => {
  assert.equal(card(config(), "model").level, "ok");
  assert.equal(card(config(), "model").value, "Claude Sonnet 5");

  const diverged = config({
    model_reconciliation: {
      expected_model_id: "global.anthropic.claude-sonnet-5",
      observed_model_id: "global.anthropic.claude-sonnet-4-6",
      verdict: "diverged",
    },
  });
  assert.equal(card(diverged, "model").level, "attention");
  // 상세에는 두 원문이 살아 있어야 해요 — 태그로 접었다고 값을 버리면 진단이 끊겨요.
  assert.ok(
    card(diverged, "model").detail.some(
      (row) => row.value === "global.anthropic.claude-sonnet-4-6",
    ),
    "관측 모델 ID 원문이 상세에서 사라졌어요",
  );
});

test("an unobserved model is never drawn as healthy (ADR-0037 §4)", () => {
  const unknown = config({
    observed: NOT_PROBED,
    model_reconciliation: {
      expected_model_id: "global.anthropic.claude-sonnet-5",
      observed_model_id: null,
      verdict: "unknown",
    },
  });
  const model = card(unknown, "model");
  assert.equal(model.level, "unknown");
  // 음성 대조 — 「확인 중」 문구가 「정상」과 **다른 값**이어야 규율이 성립해요. 같아지면
  // 미관측이 통과로 그려져요.
  assert.notEqual(t("status.level.unknown"), t("status.level.ok"));
  assert.equal(model.levelLabel, t("status.level.unknown"));
  assert.ok(
    model.detail.some((row) => row.value === t("status.value.unchecked")),
    "관측 못 한 모델 ID 자리가 「확인 못 했어요」가 아니에요",
  );
});

test("a missing model declaration is a look-at-me, not a pass", () => {
  const none = config({ declared: { ...config().declared, model: null } });
  assert.equal(card(none, "model").level, "attention");
});

// ── 모델 표시 이름 ─────────────────────────────────────────────────────────────

test("the display-name table covers the closed alias set and never invents a name", () => {
  // alias 는 `api/src/agora/shared/bedrock_models.py` 의 `MODEL_ID_MAP` 4값이에요.
  assert.deepEqual(
    Object.keys(MODEL_DISPLAY_NAMES).sort(),
    ["haiku-4-5", "opus-4-8", "sonnet-4-6", "sonnet-5"],
  );
  assert.equal(modelDisplayName("haiku-4-5"), "Claude Haiku 4.5");
  // 음성 대조 — 표에 없는 alias 는 **원문 그대로**예요. 지어낸 이름을 인쇄하면 새 모델이
  // 추가된 순간 화면이 거짓을 말해요.
  assert.equal(modelDisplayName("sonnet-9"), "sonnet-9");
});

// ── 도구 카드 ──────────────────────────────────────────────────────────────────

test("the tool row level keeps registration, approval and the caller grant separate", () => {
  const cases: [ToolRowStatus, ToolApproval, ToolGrant, string][] = [
    ["registered", "approved", "granted", "ok"],
    ["registered", "not_applicable", "not_applicable", "ok"],
    ["registered", "pending_approval", "missing", "waiting"],
    ["registered", "not_requested", "missing", "attention"],
    ["missing", "approved", "granted", "attention"],
    ["undetermined", "approved", "granted", "unknown"],
    ["unobserved", "approved", "granted", "unknown"],
    ["registered", "unobserved", "granted", "unknown"],
    // ⑦ 축 (IH-195) — ④ 는 승인인데 사용자 권한만 없는 상태. 예전에는 이게 `ok` 였어요.
    ["registered", "approved", "missing", "ungranted"],
    ["registered", "approved", "unobserved", "unknown"],
  ];
  for (const [status, approval, grant, expected] of cases) {
    assert.equal(
      toolLineLevel(status, approval, grant),
      expected,
      `${status}/${approval}/${grant} 판정이 달라요`,
    );
  }
  // 승인 대기는 «오류가 아니라» 정상 상태예요(«listed but denied»). 그래서 `attention` 과
  // 다른 값이어야 해요 — 같으면 정상 상태가 빨간 점검 대상으로 그려져요.
  assert.notEqual(toolLineLevel("registered", "pending_approval", "granted"), "attention");
  // ⚠️ 2026-09-20 관측의 회귀 가드: ④ 승인만 보고 초록을 주면 권한이 회수된 사람에게
  //    「부를 수 있어요」를 보여줘요. ④ 를 고정한 채 ⑦ 만 뒤집어 판정이 «바뀌는지» 봐요.
  assert.notEqual(
    toolLineLevel("registered", "approved", "granted"),
    toolLineLevel("registered", "approved", "missing"),
    "⑦ 를 뒤집었는데 판정이 같아요 — 한 축만 보고 있어요",
  );
  // ⑦ 미관측은 「부여됨」이 아니에요.
  assert.notEqual(toolLineLevel("registered", "approved", "unobserved"), "ok");
});

test("the tool card summarises usable tools and flags pending approval separately", () => {
  const declared = config().declared;
  const mixed = config({
    declared: {
      ...declared,
      tools: [
        declared.tools[0],
        { ...declared.tools[0], label: "order-table-mcp:request_return",
          operation: "request_return" },
        { ...declared.tools[0], kind: "builtin", label: "calculator", operation: "calculator" },
      ],
    },
    reconciliation: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        observed: true },
      { kind: "mcp", label: "order-table-mcp:request_return", expected_tool_names: [],
        observed: true },
      { kind: "builtin", label: "calculator", expected_tool_names: [], observed: false },
    ],
    tool_authorization: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        approval: "approved", grant: "granted" },
      { kind: "mcp", label: "order-table-mcp:request_return", expected_tool_names: [],
        approval: "pending_approval", grant: "missing" },
      { kind: "builtin", label: "calculator", expected_tool_names: [],
        approval: "not_applicable", grant: "not_applicable" },
    ],
  });
  const tools = card(mixed, "tools");
  assert.equal(tools.level, "attention");
  assert.equal(tools.extraLabel, t("status.tool.waiting", { count: 1 }));
  assert.equal(tools.value, t("status.tool.someUsable", { count: 3, usable: 1 }));
  // 이름과 출처가 갈려 있어야 비개발자가 「무슨 도구인지」를 읽어요.
  assert.deepEqual(
    tools.tools.map((line) => [line.name, line.source, line.level]),
    [
      ["list_orders", "order-table-mcp", "ok"],
      ["request_return", "order-table-mcp", "waiting"],
      ["calculator", t("status.tool.builtinSource"), "attention"],
    ],
  );
  assert.equal(pendingApprovalToolCount(mixed), 1);
  assert.equal(pendingApprovalToolCount(null), 0);
});

test("a green tag is suppressed when tools are only awaiting approval", () => {
  // 라이브에서 「19개 중 9개 사용 가능 · 정상 · 승인 대기 10개」로 나왔어요 — 「정상」이 옆의
  // 「9개만 사용 가능」과 모순되게 읽혀요. 대기 태그 하나만 말해요.
  const declared = config().declared;
  const waiting = config({
    declared: {
      ...declared,
      tools: [
        declared.tools[0],
        { ...declared.tools[0], label: "order-table-mcp:request_return",
          operation: "request_return" },
      ],
    },
    reconciliation: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        observed: true },
      { kind: "mcp", label: "order-table-mcp:request_return", expected_tool_names: [],
        observed: true },
    ],
    tool_authorization: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        approval: "approved", grant: "granted" },
      { kind: "mcp", label: "order-table-mcp:request_return", expected_tool_names: [],
        approval: "pending_approval", grant: "missing" },
    ],
  });
  const tools = card(waiting, "tools");
  assert.equal(tools.level, "ok");
  assert.equal(tools.levelLabel, "");
  assert.equal(tools.extraLabel, t("status.tool.waiting", { count: 1 }));
  // 음성 대조 — 대기가 없으면 초록 태그를 «그려요». 이게 없으면 위 단정은 「도구 카드는 늘
  // 태그가 없다」를 잡은 셈이에요.
  assert.equal(card(config(), "tools").levelLabel, t("status.level.ok"));
});

test("the tool card carries no details pane (regression contract, 2026-09-12)", () => {
  // 기대 등록 이름·runtime 등록 목록·판정 불가 산문은 비개발자 화면에서 빼기로 했어요.
  assert.deepEqual(card(config(), "tools").detail, []);
  // 음성 대조 — 다른 카드는 상세를 «가지고» 있어요. 이게 0 이면 위 단정은 「전 카드가 비었다」를
  // 잡은 셈이라 아무것도 지키지 않아요.
  assert.ok(card(config(), "model").detail.length > 0);
});

test("an Agent tool retains its label and does not appear as a built-in tool", () => {
  const name = "agora_agent_" + "a".repeat(24);
  const cfg = config({
    declared: {...config().declared, tools: [{
      kind:"agent",asset_id:"B",target_name:"",operation:"agent-invoke",
      label:"Leaf: rates",operations_declared:true,expected_tool_names:[name],
    }]},
    observed:{...OBSERVED_OK,tools:[name]},
    reconciliation:[{kind:"agent",label:"Leaf: rates",expected_tool_names:[name],observed:true}],
    tool_authorization:[{kind:"agent",label:"Leaf: rates",expected_tool_names:[name],approval:"approved",grant:"granted"}],
  });
  const tools = card(cfg,"tools");
  assert.equal(tools.tools[0].name,"Leaf: rates");
  assert.equal(tools.tools[0].source,t("status.tool.agentSource"));
  assert.notEqual(tools.tools[0].source,t("status.tool.builtinSource"));
});

test("an attached skill is not labelled as an MCP target or a built-in tool", () => {
  // 첨부 skill 줄은 `target:operation` 규약을 안 따라요 — AgentSkills 가 skill 을 `skills`
  // 도구 하나로 합쳐 노출해서 `label` 에 붙인 skill 이름들이 그대로 와요. 콜론 규칙을
  // 그대로 적용하면 출처가 「내장 도구」로 잘못 읽혀요.
  const declared = config().declared;
  const withSkill = config({
    declared: {
      ...declared,
      tools: [
        declared.tools[0],
        {
          kind: "skill",
          asset_id: "",
          target_name: "",
          operation: "",
          label: "humanizer, eli8",
          operations_declared: true,
          expected_tool_names: ["skills"],
        },
      ],
    },
    observed: { ...OBSERVED_OK, tools: ["order-table-mcp___list_orders", "skills"] },
    reconciliation: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        observed: true },
      { kind: "skill", label: "humanizer, eli8", expected_tool_names: ["skills"],
        observed: true },
    ],
    tool_authorization: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        approval: "approved", grant: "granted" },
      // ④ binding 이 있을 수 없는 축이라 「신청 안 됨」이 아니라 `not_applicable` 이에요.
      { kind: "skill", label: "humanizer, eli8", expected_tool_names: ["skills"],
        approval: "not_applicable", grant: "not_applicable" },
    ],
  });
  const tools = card(withSkill, "tools");

  assert.deepEqual(
    tools.tools.map((line) => [line.name, line.source, line.level]),
    [
      ["list_orders", "order-table-mcp", "ok"],
      ["humanizer, eli8", t("status.tool.skillSource"), "ok"],
    ],
  );
  // 음성 대조 — 출처 문구가 내장 도구와 «달라야» 규율이 성립해요. 같으면 이 단정은
  // 「어떤 값이든 들어 있다」를 잡은 셈이에요.
  assert.notEqual(t("status.tool.skillSource"), t("status.tool.builtinSource"));
  assert.equal(tools.level, "ok");
  assert.equal(tools.value, t("status.tool.allUsable", { count: 2 }));
  // 승인 대기가 아니라 정상이라 보조 태그도 없어요.
  assert.equal(tools.extraLabel, "");
});

test("a skill label containing a colon keeps its whole name", () => {
  // 콜론 분리는 MCP 규약이에요. skill 이름에 콜론이 있어도 이름이 잘리면 안 돼요.
  const declared = config().declared;
  const odd = config({
    declared: {
      ...declared,
      tools: [{
        kind: "skill",
        asset_id: "",
        target_name: "",
        operation: "",
        label: "team:humanizer",
        operations_declared: true,
        expected_tool_names: ["skills"],
      }],
    },
    reconciliation: [{ kind: "skill", label: "team:humanizer",
      expected_tool_names: ["skills"], observed: true }],
    tool_authorization: [{ kind: "skill", label: "team:humanizer",
      expected_tool_names: ["skills"], approval: "not_applicable", grant: "not_applicable" }],
  });

  assert.deepEqual(
    card(odd, "tools").tools.map((line) => [line.name, line.source]),
    [["team:humanizer", t("status.tool.skillSource")]],
  );
});

test("no declared tools is a fact, not a fault", () => {
  const none = config({ declared: { ...config().declared, tools: [] } });
  const tools = card(none, "tools");
  assert.equal(tools.level, null);
  assert.equal(tools.levelLabel, "");
});

// ── 기억 카드 ──────────────────────────────────────────────────────────────────

test("memory is healthy only when declared, attached and reconciled", () => {
  assert.equal(card(config(), "memory").level, "ok");

  const detached = config({
    observed: { ...OBSERVED_OK, memory: { ...OBSERVED_OK.memory, session_manager_attached: false } },
  });
  assert.equal(card(detached, "memory").level, "attention");
  assert.equal(card(detached, "memory").support, t("status.memory.notAttachedSupport"));

  const diverged = config({
    memory_reconciliation: {
      expected: { mode: "MANAGED", strategies: ["SEMANTIC"] },
      observed: { mode: "MANAGED", strategies: [] },
      verdict: "diverged" as ReconciliationVerdict,
    },
  });
  assert.equal(card(diverged, "memory").level, "attention");

  const unobserved = config({ observed: NOT_PROBED });
  assert.equal(card(unobserved, "memory").level, "unknown");
});

test("memory switched off carries no status tag", () => {
  const off = config({
    declared: {
      ...config().declared,
      memory: { mode: "DISABLED", strategies: [], namespaces: {}, retention_days: null,
        memory_id_present: false },
    },
  });
  const memory = card(off, "memory");
  assert.equal(memory.level, null);
  assert.equal(memory.value, t("status.memory.off"));
  // 음성 대조 — 선언이 «비어» 있는 것은 끔이 아니라 미관측이에요.
  const blank = config({
    declared: {
      ...config().declared,
      memory: { mode: "", strategies: [], namespaces: {}, retention_days: null,
        memory_id_present: false },
    },
  });
  assert.equal(card(blank, "memory").level, "unknown");
});

// ── 긴 대화 카드 ───────────────────────────────────────────────────────────────

test("the long-conversation card states a fact and shows no tag", () => {
  const context = card(config(), "context");
  assert.equal(context.level, null);
  assert.equal(context.value, t("status.context.trims"));

  const unobserved = card(config({ observed: NOT_PROBED }), "context");
  assert.equal(unobserved.value, t("status.value.unchecked"));

  // 관측은 됐는데 manager 가 없는 건 «관측된 사실» 이에요 — 미관측과 다른 문구여야 해요.
  const noTrim = card(
    config({ observed: { ...OBSERVED_OK, conversation_manager: null } }),
    "context",
  );
  assert.equal(noTrim.value, t("status.context.noTrim"));
  assert.notEqual(noTrim.value, unobserved.value);
});

// ── en 카탈로그도 「없음」·「통과」로 읽히지 않아야 해요 ─────────────────────────

test("the English status vocabulary keeps unknown distinct from healthy", () => {
  const en = translator("en");
  assert.notEqual(en("status.level.unknown"), en("status.level.ok"));
  assert.doesNotMatch(en("status.value.unchecked"), /^\s*(none|n\/a|ok)\s*$/i);
});

test("the tool card stops saying every tool is usable when the caller grant is gone", () => {
  // ⚠️ 2026-09-20 사용자 피드백에 대한 회귀 가드. 사용자 권한을 회수했는데 카드가 「2개 모두
  //    사용 가능 · 정상」을 유지했어요 — ④ 만 읽고 있었기 때문이에요. 여기서는 ④ 를 승인으로
  //    «고정한 채» ⑦ 만 뒤집어서 카드 문구·태그·줄 판정이 다 바뀌는지 봐요.
  const declared = config().declared;
  const base = {
    declared: {
      ...declared,
      tools: [
        declared.tools[0],
        { ...declared.tools[0], label: "order-table-mcp:request_return",
          operation: "request_return" },
      ],
    },
    reconciliation: [
      { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
        observed: true },
      { kind: "mcp", label: "order-table-mcp:request_return", expected_tool_names: [],
        observed: true },
    ],
  };
  const authorization = (grant: ToolGrant) => [
    { kind: "mcp", label: "order-table-mcp:list_orders", expected_tool_names: [],
      approval: "approved" as const, grant: "granted" as const },
    { kind: "mcp", label: "order-table-mcp:request_return", expected_tool_names: [],
      approval: "approved" as const, grant },
  ];

  // 계측기 먼저 — 둘 다 부여된 상태가 실제로 「모두 사용 가능 · 정상」인지. 이게 아니면
  // 아래 단정이 공허해요.
  const granted = card(config({ ...base, tool_authorization: authorization("granted") }), "tools");
  assert.equal(granted.value, t("status.tool.allUsable", { count: 2 }));
  assert.equal(granted.level, "ok");

  // ⑦ 하나만 회수. ④ 는 그대로 승인이에요.
  const revoked = card(config({ ...base, tool_authorization: authorization("missing") }), "tools");
  assert.notEqual(revoked.value, t("status.tool.allUsable", { count: 2 }));
  assert.equal(revoked.value, t("status.tool.someUsable", { count: 2, usable: 1 }));
  assert.notEqual(revoked.level, "ok");
  assert.equal(revoked.extraLabel, t("status.tool.ungranted", { count: 1 }));
  assert.deepEqual(
    revoked.tools.map((line) => [line.name, line.level]),
    [["list_orders", "ok"], ["request_return", "ungranted"]],
  );
  // ④ 승인 대기와 **다른 말**을 해야 해요 — 처방이 달라요(도구 승인 vs 사람 권한 부여).
  assert.notEqual(revoked.extraLabel, t("status.tool.waiting", { count: 1 }));

  // ⑦ 미관측은 「부여됨」이 아니에요 — 조회 실패가 초록이 되면 안 돼요.
  const unchecked = card(
    config({ ...base, tool_authorization: authorization("unobserved") }), "tools",
  );
  assert.notEqual(unchecked.value, t("status.tool.allUsable", { count: 2 }));
});

test("an observed authorization denial overrides the ledger cause and prescribes the admin", () => {
  // ⚠️ 2026-09-20 관측: 사용자 권한을 회수했더니 실행 기록이 「사유는 이 화면에 오지 않아
  //    확인 못 했어요」로 떨어지고 처방을 «재시도·MCP 담당자» 로 안내했어요. 그 처방은
  //    틀려요 — 어드민이 권한을 부여해야 해요. span 관측이 그 사유를 실어 와요(IH-195).
  const ledger: Record<string, ToolFailureCause> = {};
  const merged = mergeObservedDenials(ledger, [
    { tool_name: "user-table-mcp___update_user", denial_reason: "human_grant_missing" },
  ]);
  assert.equal(merged[toolKey("user-table-mcp", "update_user")], "human_grant_missing");
  // 입력을 제자리에서 바꾸지 않아요 — 원장 표는 다른 곳도 읽어요.
  assert.deepEqual(ledger, {});

  // span 이 원장보다 우선해요. 원장은 「지금 이런 상태」고 span 은 「그 호출이 실제로 이 사유로
  // 거부됐다」예요. 갈리면 실제로 일어난 일을 말해요.
  const overridden = mergeObservedDenials(
    { [toolKey("user-table-mcp", "update_user")]: "pending_approval" },
    [{ tool_name: "user-table-mcp___update_user", denial_reason: "human_grant_missing" }],
  );
  assert.equal(overridden[toolKey("user-table-mcp", "update_user")], "human_grant_missing");

  // 알아보지 못한 슬러그는 버려요 — 서버가 새 사유를 보내도 화면이 키 조각을 그리지 않아요.
  assert.deepEqual(
    mergeObservedDenials({}, [
      { tool_name: "user-table-mcp___update_user", denial_reason: "some_future_reason" },
    ]),
    {},
  );
  // 도구 이름 규약(`target___tool`)을 못 지키는 값도 버려요.
  assert.deepEqual(
    mergeObservedDenials({}, [
      { tool_name: "update_user", denial_reason: "human_grant_missing" },
      { tool_name: "___update_user", denial_reason: "human_grant_missing" },
    ]),
    {},
  );
});
