import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import type { InvocationUsage } from "../api/playground.ts";
import { selfReportedToolCalls } from "./selfReportedToolCalls.ts";
import {
  SELF_REPORTED_TOOLS_FAILED_TURN_DETAIL_KEY,
  type Translate,
  logObservedToolsSourceLabel,
  selfReportedToolLabel,
  selfReportedTools,
  selfReportedToolsFootnote,
  selfReportedToolsSourceLabel,
  selfReportedToolsSummaryText,
  toolObservationDisagreement,
  toolSourceDisagreementText,
} from "./selfReportedTools.ts";

test("Agent attempt names retain per-call observations without accepting arbitrary labels", () => {
  const name = "agora_agent_" + "a".repeat(24);
  const input: InvocationUsage = {
    status: "observed", source: "agent_report", reason: null, remediation: null, tool_calls_status: "reported",
    tool_calls_discarded_count: 0,
    metrics: { tool_calls: [{ event_id: "b".repeat(32), sequence: 1, tool_name: name, status: "success" }] },
  };
  const result = selfReportedToolCalls(input);
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].tool_name, name);
  assert.equal(result.discardedCount, 0);
  const malformed = selfReportedToolCalls({
    ...input, metrics: {tool_calls: [{event_id:"b".repeat(32),sequence:1,tool_name:"agora_agent_private_text",status:"success"}]},
  });
  assert.equal(malformed.calls.length, 0);
  assert.equal(malformed.discardedCount, 1);
});

// ── 번역기는 «실물 카탈로그» 에서 만들어요 ─────────────────────────────────────
//
// 이관으로 출처 라벨·각주 상수가 «키 + 번역 함수» 로 갈라졌어요. ⚠️ **키 이름을 돌려주는
// stub 을 쓰면 안 돼요** — 「자기보고를 독립 관측처럼 말하지 않는다」는 이 파일의 알맹이가
// 전부 공허해져요. 없는 키는 던져요.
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

test("negative control: the translator resolves real Korean and throws on a missing key", () => {
  // 이 파일의 계측기예요 — 번역기가 키를 그대로 돌려주면 아래 문장 단정이 전부 공허해져요.
  assert.equal(selfReportedToolsSourceLabel(t), "agent 자기보고");
  assert.notEqual(selfReportedToolsSourceLabel(t), "source.selfReported");
  assert.throws(() => t("selfReport.thisKeyDoesNotExist"));
});

/**
 * 서버가 실제로 내려주는 형태예요 — `invoke_service._extract_agent_usage` 가 만들고
 * `playground/router.py` 의 invoke 응답이 `usage` 로 실어 보내요.
 *
 * 도구 이름은 라이브에서 관측한 것을 그대로 써요(`item-table-mcp-read___list_items`,
 * 2026-09-06 `cs_bot_ver3` 로그).
 */
function observed(
  toolMetrics: Record<string, Record<string, number>> | undefined,
  extra: Partial<InvocationUsage> = {},
): InvocationUsage {
  return {
    status: "observed",
    source: "agent_report",
    reason: null,
    remediation: null,
    metrics: {
      input_tokens: 120,
      output_tokens: 80,
      ...(toolMetrics ? { tool_metrics: toolMetrics } : {}),
    },
    ...extra,
  };
}

// ── ⑹ 「자기보고 없음」과 「도구 안 씀」을 갈라요 ────────────────────────────────

test("a missing usage payload is unobserved, never 'used no tools'", () => {
  const reported = selfReportedTools(t, undefined);
  assert.equal(reported.kind, "not_reported");
  // IH-187 으로 표시 문자열에서 출처 이름을 걷었어요. **구분의 주인은 `kind`** 라서 문구가
  // 바뀌어도 「보고 없음」과 「도구 안 씀」은 계속 갈려요 — 아래 두 단정이 그걸 지켜요.
  assert.equal(reported.label, "보고 없음");
  assert.notEqual(reported.label, "도구 미사용");
  assert.notEqual(reported.kind, "no_tools");
  assert.equal(reported.callCount, 0);
});

test("a failed turn says why the report is absent instead of guessing", () => {
  const reported = selfReportedTools(t, undefined, { turnFailed: true });
  assert.equal(reported.kind, "not_reported");
  // 실패한 턴은 «전용» 키를 써야 해요 — 일반 「보고 없음」 문구로 접으면 이유가 사라져요.
  assert.equal(reported.detail, t(SELF_REPORTED_TOOLS_FAILED_TURN_DETAIL_KEY));
  assert.notEqual(reported.detail, t("selfReport.noUsageReport"));
  // 실패한 턴의 부재는 「agent 가 안 보냈다」가 아니라 「오류 응답에는 안 실린다」예요.
  assert.match(reported.detail, /오류 응답/);
  assert.match(reported.detail, /서버 기록에 남지 않/);
  assert.doesNotMatch(reported.detail, /admin|감사 조회/i);

  const en = catalogValue("en", "selfReport.failedTurnDetail");
  assert.ok(en);
  assert.match(en, /not retained in the server record/i);
  assert.doesNotMatch(en, /admin|audit view/i);
});

test("an unknown-status usage carries the backend reason, not a made-up one", () => {
  const reported = selfReportedTools(t, {
    status: "unknown",
    source: null,
    reason: "agent_usage_not_reported",
    remediation: null,
    metrics: null,
  });
  assert.equal(reported.kind, "not_reported");
  // 사유 문구는 감사 화면과 같은 표를 재사용해요 — 여기서 베끼면 두 화면이 갈라져요.
  assert.match(reported.detail, /사용량을 보고하지 않았어요/);
});

test("metrics without a tool_metrics key is unobserved, not zero tools", () => {
  // `invoke_service._sanitize_agent_usage` 는 `isinstance(raw_tools, dict)` 일 때만
  // `metrics["tool_metrics"]` 를 채워요. 키가 없는 건 「안 썼다」가 아니에요.
  const reported = selfReportedTools(t, observed(undefined));
  assert.equal(reported.kind, "not_reported");
  assert.match(reported.detail, /도구 사용량 항목을 보고하지 않았어요/);
});

test("an empty tool_metrics object IS a reported 'used no tools'", () => {
  const reported = selfReportedTools(t, observed({}));
  assert.equal(reported.kind, "no_tools");
  assert.equal(reported.label, "도구 미사용");
  assert.match(reported.detail, /agent 가 보고했어요/);
  assert.equal(reported.callCount, 0);
});

// ── ⑸ 목록과 출처 라벨 ─────────────────────────────────────────────────────────

test("reported tools are split into target and tool with their counters", () => {
  const reported = selfReportedTools(
    t,
    observed({
      "item-table-mcp-read___list_items": {
        call_count: 2,
        success_count: 2,
        error_count: 0,
        total_time: 0.42,
      },
      "item-table-mcp-read___get_item": { call_count: 1, success_count: 1 },
    }),
  );

  assert.equal(reported.kind, "tools");
  assert.equal(reported.callCount, 3);
  assert.equal(reported.source, "agent_report");
  // 이름 순 정렬 — 응답의 키 순서에 화면이 흔들리지 않게요.
  assert.deepEqual(
    reported.tools.map((tool) => tool.toolName),
    ["get_item", "list_items"],
  );
  assert.equal(reported.tools[1].targetName, "item-table-mcp-read");
  assert.equal(reported.tools[1].fullName, "item-table-mcp-read___list_items");
  // 브리프가 요청한 표시 형태예요.
  assert.equal(selfReportedToolLabel(reported.tools[1]), "list_items ×2");
  assert.equal(
    selfReportedToolsSummaryText(reported),
    "item-table-mcp-read___get_item ×1 | item-table-mcp-read___list_items ×2",
  );
});

test("the source footnote says this is the agent reporting on itself", () => {
  assert.equal(selfReportedToolsSourceLabel(t), "agent 자기보고");
  const footnote = selfReportedToolsFootnote(t);
  assert.match(footnote, /스스로 보고한 값/);
  assert.match(footnote, /source=agent_report/);
  // ⚠️ 「Agora 가 관측했다」로 읽히면 안 돼요 — 그게 이 각주의 존재 이유예요.
  assert.match(footnote, /독립 관측한 호출 기록이 아니에요/);
  assert.equal(logObservedToolsSourceLabel(t), "런타임 로그 관측");
  assert.notEqual(selfReportedToolsSourceLabel(t), logObservedToolsSourceLabel(t));
});

test("the footnote keeps its three parts in en too — machine marker included", () => {
  // 각주의 알맹이 셋(⒜ 자기보고라는 사실 ⒝ `source=agent_report` 기계 표기 ⒞ 「독립 관측이
  // 아니다」는 부정)은 로케일마다 따로 번역돼요. ko 만 보면 en 이 「Agora observed…」로
  // 뒤집혀도 초록이에요 — 그 문장이 이 화면의 유일한 출처 공시예요.
  const en = catalogValue("en", "source.selfReportedFootnote");
  assert.ok(en, "en 각주가 없어요");
  assert.match(en, /self-report(?:ed)?/i);
  assert.match(en, /source=agent_report/);
  assert.match(en, /\bnot\b[^.]*\bobserved\b/i);
  // 두 출처 라벨은 로케일마다 서로 달라야 해요 — 같으면 나란히 뜬 두 축을 못 가려요.
  for (const locale of ["ko", "en"] as const) {
    const self = catalogValue(locale, "source.selfReported");
    const log = catalogValue(locale, "source.logObserved");
    assert.ok(self && log, `${locale}: 출처 라벨이 비었어요`);
    assert.notEqual(self, log, `${locale}: 두 출처 라벨이 같은 문구예요`);
  }
});

test("discarded names are surfaced, not silently dropped", () => {
  const reported = selfReportedTools(
    t,
    observed(
      { "a___b": { call_count: 1 } },
      {
        tool_metrics_status: "unknown",
        tool_metrics_reason: "tool_names_not_declared",
        tool_metrics_discarded_count: 3,
      },
    ),
  );
  assert.equal(reported.discardedCount, 3);
});

test("malformed counters read as zero instead of NaN on the screen", () => {
  const reported = selfReportedTools(
    t,
    observed({ "a___b": { call_count: -1 }, "c___d": {} }),
  );
  assert.equal(reported.kind, "tools");
  assert.equal(reported.callCount, 0);
  assert.ok(reported.tools.every((tool) => Number.isInteger(tool.callCount)));
});

// ── ③ 두 출처가 어긋나면 드러내요 ──────────────────────────────────────────────

test("a disagreement between the two sources is stated, never reconciled", () => {
  const text = toolSourceDisagreementText(t, 0, 2, true);
  assert.match(text, /런타임 로그 관측 0회/);
  assert.match(text, /agent 자기보고 2회/);
  assert.match(text, /어긋나요/);
  // 이유(조회 창)를 말해요 — 안 말하면 관리자가 한쪽을 버그로 읽어요.
  assert.match(text, /폴링을 시작한 시점 이후/);
  // 어느 쪽도 다른 쪽으로 «고치지» 않아요.
  assert.match(text, /고치지 않고/);
});

test("the disagreement sentence keeps both counts and both disclosures in en", () => {
  // ⚠️ 이 한 문장에 **수 두 개 + 공시 두 절**이 함께 들어 있어요. 그래서 키도 하나예요
  // (쪼개면 영어 어순이 깨지고 공시가 문장에서 떨어져 나가요). ko 만 보면 en 에서 공시 절이
  // 조용히 빠져도 초록이라, 두 절을 여기서 로케일별로 못 박아요.
  //
  // ⒜ 두 수가 «각자» 남아 있어야 해요 — 하나로 합치면 어긋남의 근거가 사라져요.
  // ⒝ 「폴링 시작 이후만 읽는다」 — 없으면 관리자가 한쪽을 버그로 단정해요.
  // ⒞ 「어느 쪽도 다른 쪽으로 고치지 않는다」 — 없으면 화면이 하나를 정답으로 고른 것처럼
  //    읽혀요. 두 출처를 나란히 두는 규율이 이 절에 담겨 있어요.
  const en = catalogValue("en", "selfReport.disagreement");
  assert.ok(en, "en 불일치 문장이 없어요");
  for (const placeholder of ["{logSource}", "{selfSource}", "{logCount", "{selfCount"]) {
    assert.ok(en.includes(placeholder), `en 문장에서 ${placeholder} 가 빠졌어요`);
  }
  assert.match(en, /disagree/i);
  assert.match(en, /polling started/i, "en 문장에 「폴링 시작 이후만 읽는다」 공시가 없어요");
  assert.match(
    en,
    /neither[^.]*corrected/i,
    "en 문장에 「어느 쪽도 다른 쪽으로 고치지 않는다」 공시가 없어요",
  );
  // ko 쪽도 같은 네 조각을 요구해요 — 위 테스트는 «렌더된» 문장이라 자리표시자가 상수로
  // 굳어도 통과해요.
  const ko = catalogValue("ko", "selfReport.disagreement");
  assert.ok(ko, "ko 불일치 문장이 없어요");
  for (const placeholder of ["{logSource}", "{selfSource}", "{logCount}", "{selfCount}"]) {
    assert.ok(ko.includes(placeholder), `ko 문장에서 ${placeholder} 가 빠졌어요`);
  }
});

test("agreement and an absent report both stay silent", () => {
  assert.equal(toolSourceDisagreementText(t, 2, 2, true), "");
  // 비교할 값이 없는 걸 「어긋난다」고 말하면 없는 사실을 만드는 거예요.
  assert.equal(toolSourceDisagreementText(t, 2, 0, false), "");
  assert.equal(toolObservationDisagreement(t, 2, selfReportedTools(t, undefined)), "");
  // 「0회라고 보고했는데 로그는 2회」는 실제 불일치예요 — 이건 말해야 해요.
  assert.notEqual(
    toolObservationDisagreement(t, 2, selfReportedTools(t, observed({}))),
    "",
  );
});

// ── 배선 검사 ──────────────────────────────────────────────────────────────────

// 렌더되는 화면은 이제 `RunRecord.tsx` 예요 (MO-50).
const TREE_SCREEN = "web/src/components/playground/RunRecord.tsx";
const CHAT_SCREEN = "web/src/components/playground/PlaygroundChat.tsx";
const API_MODULE = "web/src/lib/api/playground.ts";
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

test("the invoke client actually types the usage field the server sends", () => {
  const code = codeOnly(source(API_MODULE));
  assert.match(code, /export type InvocationUsage/);
  assert.match(code, /tool_metrics\?: Record<string, InvocationToolMetric>/);
  // 반환 타입이 `usage` 를 실어야 화면이 읽을 수 있어요 — 없으면 grep 0건 상태로 돌아가요.
  assert.match(code, /usage\?: InvocationUsage;/);
  assert.match(code, /Promise<InvokeAgentResult>/);
});

test("the chat screen hands the reported usage to the turn", () => {
  const code = codeOnly(source(CHAT_SCREEN));
  assert.match(code, /export function PlaygroundChat/);
  assert.doesNotMatch(
    codeOnly("// usage: res.usage"),
    /usage: res\.usage/,
    "계측기가 주석을 잡으면 아래 배선 단정이 공허해요",
  );
  assert.match(code, /usage: res\.usage/);
});

test("the header tile is self-report; log observation lives in the tree (IH-184)", () => {
  const code = codeOnly(source(TREE_SCREEN));

  // 계측기 확인 — 주석을 잡아 버리면 아래 단정이 공허해요.
  assert.match(code, /export function RunRecord/);
  assert.doesNotMatch(
    codeOnly(`// label: t("tree.tile.toolCalls"),`),
    /label: t\("tree\.tile\.toolCalls"\)/,
    "계측기가 주석을 잡으면 아래 단정이 공허해요",
  );

  // ⑴ 타일 라벨에 출처 표기가 **없어요** (IH-187, UI 요구사항). 어제 IH-184 는 라벨에
  //    「agent 자기보고」를 달았는데, 화면에 항상 켜진 출처 산문을 걷는 게 이번 지시예요.
  assert.match(code, /label: t\("tree\.tile\.toolCalls"\),/);
  assert.equal(t("tree.tile.toolCalls"), "도구 호출");
  // ⚠️ 여기 있던 금지 —
  //    ``doesNotMatch(code, /label: `도구 호출(${SELF_REPORTED_TOOLS_SOURCE_LABEL})`/)`` —
  //    는 **소스에 문장이 있던 시절의 모양** 이에요. 라벨이 카탈로그로 옮겨간 뒤로는 소스에
  //    그 template literal 이 있을 수 없어서 «절대 안 걸리는» 가드였어요(초록인데 아무것도
  //    검사하지 않는 상태). 같은 주장을 카탈로그에 다시 걸어요: 타일 라벨은 출처 이름을
  //    품지 않아야 해요. 아래 음성 대조가 그 이빨을 확인해요.
  for (const locale of ["ko", "en"] as const) {
    const label = catalogValue(locale, "tree.tile.toolCalls");
    const selfSource = catalogValue(locale, "source.selfReported");
    const logSource = catalogValue(locale, "source.logObserved");
    assert.ok(label && selfSource && logSource, `${locale}: 타일·출처 문구가 비었어요`);
    assert.equal(
      label.includes(selfSource) || label.includes(logSource),
      false,
      `${locale}: 타일 라벨이 출처 이름을 품고 있어요: ${label}`,
    );
  }
  // ⑵ 그래도 **값의 주인은 밝혀야 해요** — 호버 `title` 이 그 자리예요. 이 단정을 지우면
  //    화면이 출처를 아예 말하지 않는 숫자를 그리게 돼요.
  assert.match(code, /title: t\("tree\.tile\.toolCallsTitle", \{/);
  assert.match(code, /selfSource: selfReportedToolsSourceLabel\(t\)/);
  for (const locale of ["ko", "en"] as const) {
    const title = catalogValue(locale, "tree.tile.toolCallsTitle") ?? "";
    assert.match(title, /\{selfSource\}/, `${locale}: 호버 문장이 자기보고 출처를 안 밝혀요`);
    assert.match(title, /\{logSource\}/, `${locale}: 호버 문장이 로그 관측 출처를 안 밝혀요`);
  }
  // ⑶ 「보고 없음」과 「0회」를 갈라 그려요.
  assert.match(code, /summary\.selfReportedAvailable/);
  assert.match(code, /summary\.selfReportedToolCalls/);
  // ⑷ 로그 관측이 어디 있는지 화면이 말해요 — 타일이 총계가 아니라는 공시예요.
  //    (상수 `LOG_OBSERVED_TOOLS_SOURCE_LABEL` 은 이관으로 `…_KEY` + 함수로 갈라졌어요.)
  assert.match(code, /logObservedToolsSourceLabel\(t\)/);
  // ⑸ ⚠️ 타일은 **하나**예요. IH-182 가 줄인 grid 를 되돌리지 않았고, 상단 불일치 배너도
  //    되살리지 않았어요(어긋남은 자기보고 노드의 상세 한 행이에요).
  assert.match(code, /grid-cols-5/);
  assert.doesNotMatch(code, /grid-cols-6/);
  assert.doesNotMatch(code, /toolSourceDisagreement/);
  // ⑹ 두 숫자를 더해 한 칸에 그리는 길을 막아요 — 출처가 섞이면 근거가 사라져요.
  assert.doesNotMatch(
    code,
    /selfReportedToolCalls\s*\+\s*summary\.toolCalls|toolCalls\s*\+\s*summary\.selfReportedToolCalls/,
    "두 출처를 한 숫자로 합쳤어요",
  );
});

test("negative control: a tile label that carries the source name is caught", () => {
  // 위 ⑴ 의 카탈로그 금지가 실제로 이빨이 있는지 — 심은 위반으로 확인해요. 이 대조가 없으면
  // 그 금지는 「소스 모양을 보던 옛 가드」와 똑같이 조용히 통과할 수 있어요.
  const carries = (label: string, locale: "ko" | "en") => {
    const selfSource = catalogValue(locale, "source.selfReported") ?? "";
    const logSource = catalogValue(locale, "source.logObserved") ?? "";
    return label.includes(selfSource) || label.includes(logSource);
  };
  assert.equal(carries("도구 호출(agent 자기보고)", "ko"), true);
  assert.equal(carries("도구 호출 · 런타임 로그 관측", "ko"), true);
  assert.equal(carries("Tool calls (agent self-report)", "en"), true);
  // 그리고 실제 라벨은 지나쳐야 해요.
  assert.equal(carries("도구 호출", "ko"), false);
  assert.equal(carries("Tool calls", "en"), false);
});
