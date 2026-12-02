import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  type AgentRunConfig,
  type ObservedRunConfig,
  type Translate,
  UNOBSERVED_LABEL_KEY,
  isObserved,
  limitRows,
  limitView,
  memoryDeclarationView,
  memoryObservationView,
  modelDeclarationLabel,
  reconciliationStatusLabel,
  observationRequestAction,
  observationRetryAfter,
  requestGenerationMatches,
  observedStatusLabel,
  sessionMemoryAttached,
  toolRowApprovalIsNoteworthy,
  toolRowApprovalLabel,
  toolRowStatusLabel,
  toolRows,
  mergeToolAuthorization,
  unobservedLabel,
} from "./runConfig.ts";

// ── 번역기는 «실물 카탈로그» 에서 만들어요 ─────────────────────────────────────
//
// 문구가 `messages/{ko,en}/playground.json` 으로 옮겨갔어요. ⚠️ **키 이름을 돌려주는 stub 을
// 쓰면 안 돼요** — 이 파일의 문장 단정이 전부 공허해져요. 없는 키는 던져요.
// 공유 helper 로 빼지 않는 건 의도예요(병행 브랜치가 같은 파일을 건드리면 충돌해요).

const CATALOG_ROOT = new URL("../../../messages/", import.meta.url);

function catalog(locale: "ko" | "en"): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`${locale}/playground.json`, CATALOG_ROOT), "utf8"),
  ) as Record<string, unknown>;
}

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

test("permission refresh replaces stale grants without inventing a new runtime observation", () => {
  const previous = config();
  const latest = config({ tool_authorization: [], observed: { ...OBSERVED, status: "not_probed" } });
  const merged = mergeToolAuthorization(previous, latest);
  assert.deepEqual(merged.tool_authorization, []);
  assert.equal(merged.observed, previous.observed);
  assert.equal(merged.model_reconciliation, previous.model_reconciliation);
  const changed = { ...latest, declared: { ...latest.declared, tools: [] } };
  assert.equal(mergeToolAuthorization(previous, changed), changed);
});

/** 이관 전 상수 자리 — 이제 값은 카탈로그에서 와요(이름은 그대로 둬서 단정을 보존해요). */
const UNOBSERVED_LABEL = unobservedLabel(t);

test("negative control: the translator resolves real Korean and throws on a missing key", () => {
  // 이 파일의 계측기예요. 번역기가 키 이름을 돌려주면 아래 문장 단정이 전부 공허해져요.
  assert.equal(UNOBSERVED_LABEL, t(UNOBSERVED_LABEL_KEY));
  assert.notEqual(UNOBSERVED_LABEL, UNOBSERVED_LABEL_KEY);
  assert.equal(t("runConfig.memory.retention", { days: 30 }), "보존 30일");
  assert.throws(() => t("runConfig.thisKeyDoesNotExist"));
});

test("request generation rejects an old A response after A-B-A selection", () => {
  assert.equal(
    requestGenerationMatches(
      { recordId: "agent-a", generation: 3 },
      { recordId: "agent-a", generation: 1 },
    ),
    false,
  );
  assert.equal(
    requestGenerationMatches(
      { recordId: "agent-a", generation: 3 },
      { recordId: "agent-a", generation: 3 },
    ),
    true,
  );
});

test("picker request generation rejects load-more from the previous query", () => {
  assert.equal(
    requestGenerationMatches(
      { recordId: "finance", generation: 8 },
      { recordId: "weather", generation: 7 },
    ),
    false,
  );
});

test("failed observation creates only a retry timestamp", () => {
  assert.equal(observationRetryAfter("ok", 10_000, 60_000), null);
  assert.equal(observationRetryAfter("unsupported", 10_000, 60_000), 70_000);
  assert.equal(observationRetryAfter("unavailable", 10_000, 60_000), 70_000);
});

test("automatic observation reuses success and cools down failures separately", () => {
  assert.equal(
    observationRequestAction({
      now: 10_000,
      successfulObservedAt: 9_500,
      retryAfter: null,
      successCacheMs: 1_000,
    }),
    "reuse_success",
  );
  assert.equal(
    observationRequestAction({
      now: 10_000,
      successfulObservedAt: null,
      retryAfter: 10_500,
      successCacheMs: 1_000,
    }),
    "cooldown",
  );
  assert.equal(
    observationRequestAction({
      now: 10_000,
      successfulObservedAt: null,
      retryAfter: 9_999,
      successCacheMs: 1_000,
    }),
    "probe",
  );
});

test("a newer failure cooldown takes precedence over an older success cache", () => {
  assert.equal(
    observationRequestAction({
      now: 10_000,
      successfulObservedAt: 9_500,
      retryAfter: 10_500,
      successCacheMs: 1_000,
    }),
    "cooldown",
  );
});

test("manual observation bypasses success reuse and failure cooldown", () => {
  assert.equal(
    observationRequestAction({
      now: 10_000,
      successfulObservedAt: 9_500,
      retryAfter: 10_500,
      successCacheMs: 1_000,
      force: true,
    }),
    "probe",
  );
});

const OBSERVED: ObservedRunConfig = {
  status: "ok",
  reason: "",
  model: {
    status: "ok",
    model_id: "global.anthropic.claude-sonnet-5",
  },
  tools: ["catalog_mcp___list_assets", "browser"],
  conversation_manager: {
    name: "SlidingWindowConversationManager",
    parameters: { window_size: 10 },
  },
  memory: {
    configuration_status: "ok",
    mode: "MANAGED",
    runtime_retrieval_namespaces: [
      "/agora/{actorId}/semantic",
      "/agora/{actorId}/summaries/{sessionId}",
    ],
    session_manager_attached: true,
  },
  memory_resource: {
    status: "ok",
    reason: "",
    strategies: ["SEMANTIC", "SUMMARIZATION"],
  },
  limits: { max_tokens: 4096, max_iterations: null },
};

function config(overrides: Partial<AgentRunConfig> = {}): AgentRunConfig {
  return {
    record_id: "rec1",
    declared: {
      model: { alias: "sonnet-5", bedrock_model_id: "global.anthropic.claude-sonnet-5" },
      tools: [
        {
          kind: "mcp",
          asset_id: "team/catalog-mcp",
          target_name: "catalog-mcp",
          operation: "list_assets",
          label: "catalog-mcp:list_assets",
          operations_declared: true,
          expected_tool_names: ["catalog-mcp___list_assets", "catalog_mcp___list_assets"],
        },
        {
          kind: "builtin",
          asset_id: "",
          target_name: "",
          operation: "",
          label: "browser",
          operations_declared: true,
          expected_tool_names: ["browser"],
        },
      ],
      memory: {
        mode: "MANAGED",
        strategies: ["SEMANTIC", "SUMMARIZATION"],
        namespaces: { SEMANTIC: ["/agora/{actorId}/semantic"] },
        retention_days: 30,
        memory_id_present: true,
      },
      conversation_manager: null,
    },
    observed: OBSERVED,
    model_reconciliation: {
      expected_model_id: "global.anthropic.claude-sonnet-5",
      observed_model_id: "global.anthropic.claude-sonnet-5",
      verdict: "coherent",
    },
    memory_reconciliation: {
      expected: {
        mode: "MANAGED",
        strategies: ["SEMANTIC", "SUMMARIZATION"],
      },
      observed: {
        mode: "MANAGED",
        strategies: ["SEMANTIC", "SUMMARIZATION"],
      },
      verdict: "diverged",
    },
    reconciliation: [
      {
        kind: "mcp",
        label: "catalog-mcp:list_assets",
        expected_tool_names: ["catalog-mcp___list_assets", "catalog_mcp___list_assets"],
        observed: true,
      },
      { kind: "builtin", label: "browser", expected_tool_names: ["browser"], observed: true },
    ],
    tool_authorization: [
      {
        kind: "mcp",
        label: "catalog-mcp:list_assets",
        expected_tool_names: ["catalog-mcp___list_assets", "catalog_mcp___list_assets"],
        approval: "approved" as const,
      },
      {
        kind: "builtin",
        label: "browser",
        expected_tool_names: ["browser"],
        approval: "not_applicable" as const,
      },
    ],
    unexpected_tools: { status: "judged" as const, names: [] },
    logging_outlet: {
      status: "unknown" as const,
      reason: "이 배포본에 logging 출구가 있는지 관측할 수단이 없어요.",
      source: "unobserved" as const,
      as_of: null,
    },
    ...overrides,
  };
}

test("the model keeps declaration and runtime observation separate", () => {
  assert.equal(
    modelDeclarationLabel(config().declared.model),
    "sonnet-5 · global.anthropic.claude-sonnet-5",
  );
  assert.equal(config().observed.model?.model_id, "global.anthropic.claude-sonnet-5");
  assert.equal(reconciliationStatusLabel(t, config().model_reconciliation.verdict), "일치");
  assert.equal(modelDeclarationLabel(null), null);
});

test("model mismatch and unknown observation are not shown as a match", () => {
  assert.equal(reconciliationStatusLabel(t, "diverged"), "불일치");
  assert.equal(reconciliationStatusLabel(t, "unknown"), UNOBSERVED_LABEL);
});

// ── 「미관측 ≠ 없음」은 **두 로케일에서** 지켜져야 해요 (ADR-0111 결정 2) ─────────────
//
// 이 라벨은 원래 「실제 배선 정보 없음」이었어요. 내부 용어 「배선」을 뺐고, **「없음」으로
// 바꾸지는 않았어요** — 뜻이 부재가 아니라 미관측이니까요(ADR-0037 §4).
//
// 이관 뒤 그 결정의 주인은 `messages/{ko,en}/playground.json` 이에요. ko 만 보면 en 쪽에서
// 조용히 뒤집혀요 — `None`·`OK` 가 이 자리에서 가장 «자연스러운» 오역이고, 그 한 단어가
// 「관측을 못 했다」를 「그런 게 없다」·「이상 없다」로 바꿔요.

/** 「미관측」이어야 하는 문구가 «부재» 나 «통과» 로 읽히나. */
function readsAsAbsenceOrPass(locale: "ko" | "en", value: string): boolean {
  const banned =
    locale === "ko"
      ? /배선|없음|없어요|정상|이상 ?없/
      : /^\s*(?:none|n\/?a|ok|okay|normal|fine|empty|absent|not applicable|healthy)\s*$|\bno (?:data|value|wiring|information)\b|\bnot applicable\b/i;
  return banned.test(value);
}

test("the unobserved label says unobserved — not absence, not a pass, in both locales", () => {
  const UNOBSERVED_EN = catalogValue("en", UNOBSERVED_LABEL_KEY);
  assert.ok(UNOBSERVED_EN, `en 카탈로그에 ${UNOBSERVED_LABEL_KEY} 가 없어요`);

  assert.equal(UNOBSERVED_LABEL, "실체 미관측");
  assert.equal(
    readsAsAbsenceOrPass("ko", UNOBSERVED_LABEL),
    false,
    "ko 라벨이 「배선」·「없음」으로 되돌아갔어요",
  );
  assert.equal(
    readsAsAbsenceOrPass("en", UNOBSERVED_EN),
    false,
    `en 라벨이 부재·통과로 읽혀요: ${UNOBSERVED_EN}`,
  );
  // 부재가 아니라 «관측하지 못했다» 를 말해야 해요.
  assert.match(UNOBSERVED_EN, /not observed/i);

  // 그리고 등록 축과 승인 축의 미관측 칩은 **로케일마다** 서로 달라야 해요 — 나란히 붙는
  // 두 칩이 같은 말을 하면 어느 축이 미관측인지 알 수 없어요.
  for (const locale of ["ko", "en"] as const) {
    const chain = catalogValue(locale, UNOBSERVED_LABEL_KEY);
    const ledger = catalogValue(locale, "runConfig.approval.unobserved");
    assert.ok(chain && ledger, `${locale}: 미관측 칩 문구가 비었어요`);
    assert.notEqual(chain, ledger, `${locale}: 두 축의 미관측 칩이 같은 문구예요`);
    assert.equal(
      readsAsAbsenceOrPass(locale, ledger),
      false,
      `${locale}: 권한 원장 미관측 칩이 부재·통과로 읽혀요: ${ledger}`,
    );
  }
});

test("negative control: the absence/pass ban trips on the wordings it exists to stop", () => {
  // 심은 위반 — 이 판정기가 실제로 이빨을 가졌는지 확인해요.
  for (const planted of ["실제 배선 정보 없음", "관측 정보 없음", "정상"]) {
    assert.equal(readsAsAbsenceOrPass("ko", planted), true, `못 잡았어요: ${planted}`);
  }
  for (const planted of ["None", "N/A", "OK", "Normal", "No data", "Not applicable"]) {
    assert.equal(readsAsAbsenceOrPass("en", planted), true, `못 잡았어요: ${planted}`);
  }
  // 그리고 정상 문구는 지나쳐야 해요 — 너무 넓은 금지는 다음 사람이 지워요.
  for (const spared of ["실체 미관측", "권한 원장 미관측", "실체 관측 실패"]) {
    assert.equal(readsAsAbsenceOrPass("ko", spared), false, `정상 문구를 잡아요: ${spared}`);
  }
  for (const spared of [
    "Actual state not observed",
    "Authorization ledger not observed",
    "Failed to observe the actual state",
  ]) {
    assert.equal(readsAsAbsenceOrPass("en", spared), false, `정상 문구를 잡아요: ${spared}`);
  }
});

test("memory declaration exposes long-term strategies with their namespaces", () => {
  const view = memoryDeclarationView(t, config().declared.memory);
  assert.equal(view.enabled, true);
  assert.match(view.modeLabel, /사용/);
  assert.deepEqual(view.strategies, [
    { name: "SEMANTIC", namespaces: ["/agora/{actorId}/semantic"] },
    // namespace 선언이 없는 전략은 빈 목록 — 없는 값을 만들어 채우지 않아요.
    { name: "SUMMARIZATION", namespaces: [] },
  ]);
  assert.equal(view.retentionLabel, "보존 30일");
});

test("memory strategy and retrieval namespaces retain their independent owners", () => {
  assert.deepEqual(memoryObservationView(OBSERVED), {
    mode: "MANAGED",
    strategies: ["SEMANTIC", "SUMMARIZATION"],
    strategyReason: "",
    runtimeRetrievalNamespaces: [
      "/agora/{actorId}/semantic",
      "/agora/{actorId}/summaries/{sessionId}",
    ],
  });
  assert.deepEqual(memoryObservationView({
    ...OBSERVED,
    memory_resource: {
      status: "unknown",
      reason: "GetMemory AccessDeniedException",
      strategies: null,
    },
  }), {
    mode: "MANAGED",
    strategies: null,
    strategyReason: "GetMemory AccessDeniedException",
    runtimeRetrievalNamespaces: [
      "/agora/{actorId}/semantic",
      "/agora/{actorId}/summaries/{sessionId}",
    ],
  });
});

test("a disabled-memory agent reads as not using memory", () => {
  const view = memoryDeclarationView(t, {
    mode: "DISABLED",
    strategies: [],
    namespaces: {},
    retention_days: null,
    memory_id_present: false,
  });
  assert.equal(view.enabled, false);
  assert.equal(view.modeLabel, "사용 안 함");
  assert.equal(view.retentionLabel, null);
});

test("an unknown memory mode is labelled unobserved, not 'disabled'", () => {
  const view = memoryDeclarationView(t, {
    mode: "",
    strategies: [],
    namespaces: {},
    retention_days: null,
    memory_id_present: false,
  });
  assert.equal(view.modeLabel, UNOBSERVED_LABEL);
});

test("session memory attachment is only claimed when it was observed", () => {
  assert.equal(sessionMemoryAttached(OBSERVED), true);
  assert.equal(
    sessionMemoryAttached({ ...OBSERVED, memory: { session_manager_attached: false } }),
    false,
  );
  const notProbed: ObservedRunConfig = {
    status: "not_probed",
    reason: "",
    model: null,
    tools: null,
    conversation_manager: null,
    memory: null,
    memory_resource: null,
    limits: null,
  };
  assert.equal(sessionMemoryAttached(notProbed), null);
  assert.equal(isObserved(notProbed), false);
  assert.match(observedStatusLabel(t, notProbed), /미관측/);
});

test("tool rows report runtime registration against the declared expectation", () => {
  const rows = toolRows(config());
  assert.deepEqual(
    rows.map((row) => [row.label, row.status]),
    [
      ["catalog-mcp:list_assets", "registered"],
      ["browser", "registered"],
    ],
  );
  assert.equal(toolRowStatusLabel(t, "registered"), "런타임 등록 확인");
});

test("a tool row carries its axis so the panel can label it without guessing", () => {
  // 화면 뱃지는 `kind` 로 갈라져요(`RunConfigPanel`). `kind` 가 유실되면 첨부 skill 이
  // MCP Target 처럼 렌더돼서, 인가 축이 있는 것처럼 읽혀요.
  const base = config();
  const skillRow = {
    kind: "skill",
    asset_id: "",
    target_name: "",
    operation: "",
    label: "humanizer",
    operations_declared: true,
    expected_tool_names: ["skills"],
  };
  const rows = toolRows({
    ...base,
    declared: { ...base.declared, tools: [...base.declared.tools, skillRow] },
    reconciliation: [
      ...base.reconciliation,
      { kind: "skill", label: "humanizer", expected_tool_names: ["skills"], observed: true },
    ],
    tool_authorization: [
      ...base.tool_authorization,
      {
        kind: "skill",
        label: "humanizer",
        expected_tool_names: ["skills"],
        approval: "not_applicable" as const,
      },
    ],
  });

  assert.deepEqual(
    rows.map((row) => [row.kind, row.label, row.status, row.approval]),
    [
      ["mcp", "catalog-mcp:list_assets", "registered", "approved"],
      ["builtin", "browser", "registered", "not_applicable"],
      ["skill", "humanizer", "registered", "not_applicable"],
    ],
  );
  // ④ binding 이 있을 수 없는 축이라 뱃지를 띄우지 «않아요» — 「신청 안 됨」을 띄우면
  // 없는 문제를 만들어요.
  assert.equal(toolRowApprovalIsNoteworthy("not_applicable"), false);
});

test("a declared tool the runtime did not register reads as missing", () => {
  const base = config();
  const rows = toolRows({
    ...base,
    reconciliation: [
      { ...base.reconciliation[0], observed: false },
      base.reconciliation[1],
    ],
  });
  assert.equal(rows[0].status, "missing");
});

test("without an observation every tool row is unobserved, never a pass", () => {
  const base = config();
  const rows = toolRows({
    ...base,
    observed: {
      status: "unavailable",
      reason: "호출 실패",
      model: null,
      tools: null,
      conversation_manager: null,
      memory: null,
      // 관측이 실패한 응답에는 memory 리소스 관측도 없어요. (이 줄이 없어서 이 픽스처는
      // i18n 이관 전부터 타입이 안 맞았어요 — `ObservedRunConfig` 의 필수 필드예요.)
      memory_resource: null,
      limits: null,
    },
    reconciliation: [],
  });
  assert.deepEqual(
    rows.map((row) => row.status),
    ["unobserved", "unobserved"],
  );
  assert.equal(toolRowStatusLabel(t, "unobserved"), UNOBSERVED_LABEL);
});

test("a legacy binding with no declared operations stays undetermined", () => {
  const base = config();
  const rows = toolRows({
    ...base,
    declared: {
      ...base.declared,
      tools: [
        {
          kind: "mcp",
          asset_id: "team/x",
          target_name: "x-mcp",
          operation: "",
          label: "x-mcp",
          operations_declared: false,
          expected_tool_names: [],
        },
      ],
    },
    reconciliation: [
      { kind: "mcp", label: "x-mcp", expected_tool_names: [], observed: null },
    ],
  });
  assert.equal(rows[0].status, "undetermined");
});

test("limits are shown only when observed, dropping null entries", () => {
  assert.deepEqual(limitRows(OBSERVED), [{ key: "max_tokens", value: "4096" }]);
  assert.deepEqual(
    limitRows({ ...OBSERVED, status: "not_probed", limits: null }),
    [],
  );
});

test("prose *_description entries are separated from limit values", () => {
  // 실 selfcheck 는 max_iterations 와 함께 문단 설명을 같이 보고해요(실측 2026-08-22).
  const view = limitView({
    ...OBSERVED,
    limits: {
      max_tokens: 8000,
      max_iterations: 5,
      max_iterations_description: "Counts completed tool batches.",
    },
  });
  assert.deepEqual(view.rows, [
    { key: "max_tokens", value: "8000" },
    { key: "max_iterations", value: "5" },
  ]);
  assert.deepEqual(view.notes, ["Counts completed tool batches."]);
});

// ── ④ 승인 축은 등록 축과 다른 축이에요 (ADR-0104, IH-153) ──────────────────────
test("a pending-approval operation is shown as waiting, not as registered-and-usable", () => {
  const base = config();
  const rows = toolRows({
    ...base,
    tool_authorization: [
      { ...base.tool_authorization[0], approval: "pending_approval" },
      base.tool_authorization[1],
    ],
  });

  // 등록은 확인됐고 승인은 대기예요 — 미승인 도구가 목록에 보이는 건 정상이에요
  // («listed but denied», ADR-0099 §4.6). 두 축이 각자 남아야 해요.
  assert.equal(rows[0].status, "registered");
  assert.equal(rows[0].approval, "pending_approval");
  assert.equal(toolRowApprovalLabel(t, "pending_approval"), "관리자 승인 대기");
  assert.equal(toolRowApprovalIsNoteworthy("pending_approval"), true);
});

test("승인된 도구와 내장 도구에는 승인 뱃지를 띄우지 않아요", () => {
  // 모든 줄에 뱃지를 더하면 정작 막힌 줄이 안 보여요. 내장 도구는 ④ binding 이 있을 수
  // 없어서 「신청 안 됨」을 띄우면 없는 문제를 만들어요.
  assert.equal(toolRowApprovalIsNoteworthy("approved"), false);
  assert.equal(toolRowApprovalIsNoteworthy("not_applicable"), false);
  assert.equal(toolRowApprovalLabel(t, "not_applicable"), "");
});

test("승인 큐에 없음은 승인 대기와 다른 문구예요", () => {
  // 승인 큐에 있는 것과 큐에 없는 것은 관리자가 할 일이 달라요. 그리고 이 상태는 신청 없음·
  // 반려·회수를 함께 덮으니 문구가 「신청이 없어요」라고 단정하면 안 돼요.
  assert.equal(toolRowApprovalLabel(t, "not_requested"), "승인 큐에 없음");
  assert.equal(toolRowApprovalIsNoteworthy("not_requested"), true);
  assert.notEqual(
    toolRowApprovalLabel(t, "not_requested"),
    toolRowApprovalLabel(t, "pending_approval"),
  );
});

test("승인 축이 응답에 없으면 미관측이지 승인됨이 아니에요", () => {
  const base = config();
  const rows = toolRows({ ...base, tool_authorization: [] });

  assert.equal(rows[0].approval, "unobserved");
  // 등록 축의 미관측 칩과 **다른 문구**여야 해요 — 나란히 붙으면 구분이 안 돼요.
  assert.equal(toolRowApprovalLabel(t, "unobserved"), "권한 원장 미관측");
  assert.notEqual(toolRowApprovalLabel(t, "unobserved"), UNOBSERVED_LABEL);
  // 미관측은 **띄워요** — 「승인됨」으로 접으면 화면이 거짓을 말해요(ADR-0037 §3).
  assert.equal(toolRowApprovalIsNoteworthy("unobserved"), true);
});
