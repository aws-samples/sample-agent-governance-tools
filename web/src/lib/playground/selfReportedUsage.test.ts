import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { InvocationUsage } from "../api/playground.ts";
import type { Translate } from "./selfReportedTools.ts";
import {
  SELF_REPORTED_USAGE_FOOTNOTE_KEY,
  selfReportedUsage,
  selfReportedUsageRows,
} from "./selfReportedUsage.ts";

// ── 번역기는 «실물 카탈로그» 에서 만들어요 ─────────────────────────────────────
//
// `selfReportedTools.test.ts` 와 같은 규약이에요. 키 이름을 그대로 돌려주는 stub 을 쓰면
// 「미관측을 0 으로 그리지 않는다」는 이 파일의 알맹이가 공허해져요. 없는 키는 던져요.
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
      `messages/${locale}/playground.json 에 ${key} 가 없어요`,
    );
    let out = raw;
    for (const [name, value] of Object.entries(values ?? {})) {
      out = out.split(`{${name}}`).join(String(value));
    }
    return out;
  };
}

const t = translator("ko");
const UNOBSERVED = catalogValue("ko", "value.unobserved")!;

test("negative control: the translator resolves real Korean and throws on a missing key", () => {
  assert.equal(UNOBSERVED, "미관측");
  assert.ok(catalogValue("ko", SELF_REPORTED_USAGE_FOOTNOTE_KEY));
  assert.throws(() => t("usage.thisKeyDoesNotExist"));
});

/**
 * 서버가 실제로 내려주는 형태예요. 값은 **2026-08-25 라이브 회신 실측**(MO-33 기록):
 * input 2062 · output 148 · total 2210 · cache 0/0 · cycle_count 2 · latency_ms 6062.
 */
function liveUsage(): InvocationUsage {
  return {
    status: "observed",
    source: "agent_report",
    reason: null,
    remediation: null,
    metrics: {
      input_tokens: 2062,
      output_tokens: 148,
      total_tokens: 2210,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      cache_read_input_tokens_reporting_status: "reported",
      cache_write_input_tokens_reporting_status: "reported",
      cycle_count: 2,
      latency_ms: 6062,
    },
  };
}

const ok = { turnFailed: false };

test("the live measured response is read as observed with every counter", () => {
  const u = selfReportedUsage(t, liveUsage(), ok);
  assert.equal(u.status, "observed");
  assert.equal(u.source, "agent_report");
  assert.equal(u.inputTokens.value, 2062);
  assert.equal(u.outputTokens.value, 148);
  assert.equal(u.totalTokens.value, 2210);
  assert.equal(u.cycleCount.value, 2);
  assert.equal(u.latencyMs.value, 6062);
});

test("the rendered rows carry the measured numbers, not the reason text", () => {
  const rows = selfReportedUsageRows(t, selfReportedUsage(t, liveUsage(), ok));
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  assert.equal(byKey.get("입력 토큰"), "2,062");
  assert.equal(byKey.get("출력 토큰"), "148");
  assert.equal(byKey.get("전체 토큰"), "2,210");
  assert.equal(byKey.get("agent 실행 시간"), "6.1s (agent 자기보고)");
  // 사유 행은 관측된 턴에 나오지 않아요.
  assert.equal(byKey.has("토큰"), false);
});

// ── 여기부터가 이 모듈의 알맹이 ────────────────────────────────────────────────

test("a missing counter renders 미관측, never 0", () => {
  const usage = liveUsage();
  // 서버는 `_non_negative_number` 를 통과한 값만 담아요. 누락 = 관측 실패예요.
  delete usage.metrics!.output_tokens;
  const u = selfReportedUsage(t, usage, ok);
  assert.equal(u.status, "observed");
  assert.equal(u.outputTokens.value, null);

  const rows = selfReportedUsageRows(t, u);
  const output = rows.find((r) => r.key === "출력 토큰")!;
  assert.equal(output.value, UNOBSERVED);
  assert.notEqual(output.value, "0");
});

test("the total is not invented from input plus output", () => {
  const usage = liveUsage();
  delete usage.metrics!.total_tokens;
  const u = selfReportedUsage(t, usage, ok);
  assert.equal(u.totalTokens.value, null);
  // 2062 + 148 = 2210 을 계산해 넣으면 안 돼요. 계산하지 않은 숫자를 인쇄하지 않아요.
  const rows = selfReportedUsageRows(t, u);
  assert.equal(rows.find((r) => r.key === "전체 토큰")!.value, UNOBSERVED);
  assert.equal(
    rows.some((r) => r.value.includes("2,210")),
    false,
  );
});

test("a reported zero is an observed fact and is drawn as 0", () => {
  // 캐시 토큰 0 은 「캐시를 안 썼다」는 관측이에요. 키가 없는 것과 다른 사실이에요.
  const u = selfReportedUsage(t, liveUsage(), ok);
  assert.equal(u.cacheReadInputTokens.value, 0);
  const rows = selfReportedUsageRows(t, u);
  const cache = rows.find((r) => r.key === "캐시 토큰")!;
  assert.equal(cache.value, "읽기 0 · 쓰기 0");
  assert.equal(cache.value.includes(UNOBSERVED), false);
});

test("a legacy agent with no cache companion fields keeps the cache row absent", () => {
  const usage = liveUsage();
  delete usage.metrics!.cache_read_input_tokens;
  delete usage.metrics!.cache_write_input_tokens;
  delete usage.metrics!.cache_read_input_tokens_reporting_status;
  delete usage.metrics!.cache_write_input_tokens_reporting_status;
  const rows = selfReportedUsageRows(t, selfReportedUsage(t, usage, ok));
  assert.equal(
    rows.some((r) => r.key === "캐시 토큰"),
    false,
  );
});

test("a new agent's explicitly unreported cache counters render 미보고, never 0", () => {
  const usage = liveUsage();
  delete usage.metrics!.cache_read_input_tokens;
  delete usage.metrics!.cache_write_input_tokens;
  usage.metrics!.cache_read_input_tokens_reporting_status = "unreported";
  usage.metrics!.cache_write_input_tokens_reporting_status = "unreported";

  const rows = selfReportedUsageRows(t, selfReportedUsage(t, usage, ok));
  const cache = rows.find((r) => r.key === "캐시 토큰")!;
  assert.equal(cache.value, "읽기 미보고 · 쓰기 미보고");
  assert.equal(cache.value.includes("0"), false);
});

test("partial cache reporting uses the existing partial vocabulary", () => {
  const usage = liveUsage();
  delete usage.metrics!.cache_read_input_tokens;
  usage.metrics!.cache_read_input_tokens_reporting_status = "partial";

  const rows = selfReportedUsageRows(t, selfReportedUsage(t, usage, ok));
  const cache = rows.find((r) => r.key === "캐시 토큰")!;
  assert.equal(cache.value, "읽기 부분 보고 · 쓰기 0");
});

test("one cache counter observed keeps both halves visible", () => {
  const usage = liveUsage();
  delete usage.metrics!.cache_write_input_tokens;
  const rows = selfReportedUsageRows(t, selfReportedUsage(t, usage, ok));
  const cache = rows.find((r) => r.key === "캐시 토큰")!;
  assert.equal(cache.value, `읽기 0 · 쓰기 ${UNOBSERVED}`);
});

test("metrics present with no counters at all is unobserved, not zero tokens", () => {
  const usage = liveUsage();
  usage.metrics = { tool_metrics: {} };
  const u = selfReportedUsage(t, usage, ok);
  assert.equal(u.status, "no_metrics");
  assert.equal(u.inputTokens.value, null);
  const rows = selfReportedUsageRows(t, u);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, "토큰");
  assert.ok(rows[0].value.includes("미관측"));
  assert.equal(rows[0].value.includes("0 토큰이 아니라"), true);
});

test("no usage at all is reported as absent, and a failed turn says something different", () => {
  const absent = selfReportedUsage(t, undefined, ok);
  assert.equal(absent.status, "not_reported");
  assert.equal(absent.reasonText, catalogValue("ko", "usage.noUsageReport"));

  const failed = selfReportedUsage(t, undefined, { turnFailed: true });
  assert.equal(failed.status, "not_reported");
  assert.equal(failed.reasonText, catalogValue("ko", "usage.failedTurnDetail"));
  assert.notEqual(failed.reasonText, absent.reasonText);
  assert.match(failed.reasonText, /서버 기록에 남지 않/);
  assert.doesNotMatch(failed.reasonText, /admin|감사 조회/i);

  const en = catalogValue("en", "usage.failedTurnDetail");
  assert.ok(en);
  assert.match(en, /not retained in the server record/i);
  assert.doesNotMatch(en, /admin|audit view/i);
});

test("a non-observed status carries the shared audit reason table, not an invented sentence", () => {
  const u = selfReportedUsage(
    t,
    {
      status: "unknown",
      source: "agent_report",
      reason: "agent_usage_not_reported",
      remediation: null,
      metrics: null,
    },
    ok,
  );
  assert.equal(u.status, "unknown");
  // 표는 `../auditCalls.ts` 가 소유해요. 문구를 여기서 베끼면 두 화면이 갈라져요.
  assert.ok(u.reasonText.includes("재배포"));
  assert.equal(u.inputTokens.value, null);
});

test("metrics null with an observed status is its own state", () => {
  const u = selfReportedUsage(
    t,
    { status: "observed", source: "agent_report", reason: null, remediation: null, metrics: null },
    ok,
  );
  assert.equal(u.status, "no_metrics");
});

test("the browser does not trust the server: negative, NaN and non-numbers are unobserved", () => {
  const usage = liveUsage();
  usage.metrics = {
    input_tokens: -1,
    output_tokens: Number.NaN,
    total_tokens: Number.POSITIVE_INFINITY,
    cycle_count: "2" as unknown as number,
    latency_ms: 6062,
  };
  const u = selfReportedUsage(t, usage, ok);
  assert.equal(u.inputTokens.value, null);
  assert.equal(u.outputTokens.value, null);
  assert.equal(u.totalTokens.value, null);
  assert.equal(u.cycleCount.value, null);
  // 하나라도 유효하면 observed 예요 — 전부 버리면 유효한 값을 잃어요.
  assert.equal(u.status, "observed");
  assert.equal(u.latencyMs.value, 6062);
});

// ── 배선 게이트 ───────────────────────────────────────────────────────────────
//
// 이 모듈이 있어도 «턴 상세가 호출하지 않으면» 화면은 2026-09-06 이전 상태(토큰 행 없음)와
// 같아요. 그게 정확히 이 티켓이 고치는 결함이라, 배선을 소스로 단정해요.

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("the turn detail actually calls this module", () => {
  const code = source("./activityTree.ts");
  assert.match(code, /from "\.\/selfReportedUsage\.ts"/);
  assert.match(code, /selfReportedUsageRows\(/);
  // `detail` 배열에 펼쳐 넣는 형태여야 행이 화면에 도달해요.
  assert.match(code, /\.\.\.selfReportedUsageRows\(/);
});

test("the API type names the token fields so a renderer can read them", () => {
  // 이 이름들이 타입에 없으면 다시 `[key: string]: unknown` 뒤로 숨어 grep 0건이 돼요.
  const code = source("../api/playground.ts");
  for (const field of [
    "input_tokens",
    "output_tokens",
    "total_tokens",
    "cache_read_input_tokens",
    "cache_write_input_tokens",
    "cycle_count",
    "latency_ms",
  ]) {
    assert.match(code, new RegExp(`${field}\\?: number`), `${field} 가 타입에 없어요`);
  }
});

test("the API type names every context-window field emitted by the portal", () => {
  const code = source("../api/playground.ts");
  for (const field of [
    "context_window_manager",
    "context_window_removed_message_count_delta",
    "context_window_removed_message_count_reporting_status",
    "context_window_overflow_recovery_status",
    "context_window_failure",
  ]) {
    assert.match(code, new RegExp(`${field}\\?:`), `${field} 가 타입에 없어요`);
  }
});

test("the field names match what the backend allowlist emits", () => {
  // 기대값의 소유자는 **백엔드 writer** 예요(`_USAGE_COUNT_FIELDS`·`_USAGE_DURATION_FIELDS`).
  // 우리 타입에서 기대값을 만들면 자기검증이에요(ADR-0037 §4).
  const backend = source("../../../../api/src/agora/domains/playground/invoke_service.py");
  const tupleValues = (name: string) => {
    const start = backend.indexOf(`${name} = (`);
    const end = backend.indexOf(")", start);
    assert.ok(start >= 0 && end > start, `${name} 블록을 못 찾았어요`);
    return [...backend.slice(start, end).matchAll(/"([a-z_]+)"/g)]
      .map((match) => match[1]);
  };
  const emitted = [
    ...tupleValues("_USAGE_COUNT_FIELDS"),
    ...tupleValues("_USAGE_DURATION_FIELDS"),
  ];
  assert.ok(emitted.length >= 7, `allowlist 필드가 ${emitted.length}개뿐이에요`);
  const ours = source("./selfReportedUsage.ts");
  for (const field of emitted) {
    assert.match(ours, new RegExp(`m\\.${field}\\b`), `${field} 를 읽지 않아요`);
  }
});

// ── 중단 사유 (MO-39 · ADR-0113) ─────────────────────────────────────────────
//
// ⚠️ 알맹이: **모르는 slug 를 원문으로 그리지 않아요.** 서버도 거르지만 클라이언트 표에만
// 없는 새 slug 가 있을 수 있어서 양쪽이 필요해요(ADR-0111 — 한쪽만 있으면 게이트가 아니에요).

function withStop(overrides: Record<string, unknown>): InvocationUsage {
  const usage = liveUsage();
  usage.metrics = { ...usage.metrics, ...overrides };
  return usage;
}

test("a known stop reason renders from our own table, not the slug", () => {
  const u = selfReportedUsage(t, withStop({ stop_reason: "max_tokens" }), ok);
  assert.equal(u.stopReasonText, catalogValue("ko", "usage.stopReason.maxTokens"));
  assert.equal(u.stopReasonText.includes("max_tokens"), false);
  assert.equal(u.stopReasonUnknown, false);

  const rows = selfReportedUsageRows(t, u);
  assert.equal(rows.find((r) => r.key === "중단 사유")?.value, u.stopReasonText);
});

test("normal completion is not drawn as a row", () => {
  // 매 턴에 「정상 종료」가 뜨면 신호가 아니라 소음이에요.
  const u = selfReportedUsage(t, withStop({ stop_reason: "end_turn" }), ok);
  assert.equal(u.stopReasonText, catalogValue("ko", "usage.stopReason.endTurn"));
  const rows = selfReportedUsageRows(t, u);
  assert.equal(rows.some((r) => r.key === "중단 사유"), false);
});

test("the iteration limit is reported as a configured stop, not an error", () => {
  const u = selfReportedUsage(
    t,
    withStop({ stop_reason: "end_turn", limit_hit: "iteration_limit" }),
    ok,
  );
  assert.equal(u.limitHitText, catalogValue("ko", "usage.limitHit.iterationLimit"));
  assert.match(u.limitHitText, /오류가 아니라/);
  const rows = selfReportedUsageRows(t, u);
  // 한도 사유가 `end_turn` 을 이겨요 — 「왜 끊겼나」가 「정상 종료」보다 정보가 많아요.
  assert.equal(rows.find((r) => r.key === "중단 사유")?.value, u.limitHitText);
});

test("an unrecognized slug is never printed verbatim", () => {
  const leak = "쿼터 초과 (arn:aws:bedrock:ap-northeast-2:571850511781:...)";
  const u = selfReportedUsage(t, withStop({ stop_reason: leak }), ok);
  assert.equal(u.stopReasonText, "");
  assert.equal(u.stopReasonUnknown, true);
  const row = selfReportedUsageRows(t, u).find((r) => r.key === "중단 사유");
  assert.equal(row?.value, catalogValue("ko", "usage.stopReason.unrecognized"));
  assert.equal(row?.value.includes("arn:aws"), false);
  assert.equal(row?.value.includes("쿼터"), false);
});

test("the server's unknown flag alone is enough to say 미확인", () => {
  // 서버가 필드를 떨어뜨리고 상태만 남긴 경우예요. 「없음」으로 접지 않아요.
  const u = selfReportedUsage(t, withStop({ stop_reason_status: "unknown" }), ok);
  assert.equal(u.stopReasonUnknown, true);
  const row = selfReportedUsageRows(t, u).find((r) => r.key === "중단 사유");
  assert.equal(row?.value, catalogValue("ko", "usage.stopReason.unrecognized"));
});

for (const statusField of [
  "stop_reason_reporting_status",
  "limit_hit_reporting_status",
] as const) {
  test(`${statusField} dropped from a new context contract is named as transit loss`, () => {
    const u = selfReportedUsage(
      t,
      withContext({
        context_window_manager: "sliding_window_default",
        context_window_removed_message_count_delta: 0,
        context_window_removed_message_count_reporting_status: "reported",
        context_window_overflow_recovery_status: "not_triggered",
        [statusField]: "dropped_in_transit",
      }),
      ok,
    );

    const row = selfReportedUsageRows(t, u).find(
      (candidate) => candidate.key === "중단 사유",
    );
    const expected = catalogValue("ko", "usage.stopReason.droppedInTransit");
    assert.ok(expected, "중간 드롭을 설명할 플랫폼 문구가 카탈로그에 없어요");
    assert.ok(row, "중간 드롭이 중단 사유 행으로 렌더되지 않았어요");
    assert.equal(row.value, expected);
    assert.match(row.value, /전달.*누락/);
    assert.notEqual(
      row.value,
      catalogValue("ko", "usage.stopReason.unrecognized"),
    );
    assert.notEqual(row.value, UNOBSERVED);
  });
}

for (const damagedStatus of ["unknown", "unreported", "corrupted"] as const) {
  test(`a known slug with ${damagedStatus} status is not rendered as a confirmed reason`, () => {
    const u = selfReportedUsage(
      t,
      withStop({
        stop_reason: "max_tokens",
        stop_reason_reporting_status: damagedStatus,
      }),
      ok,
    );

    assert.equal(u.stopReasonText, "");
    assert.equal(u.stopReasonUnknown, true);
    const row = selfReportedUsageRows(t, u).find(
      (candidate) => candidate.key === "중단 사유",
    );
    assert.equal(row?.value, catalogValue("ko", "usage.stopReason.unrecognized"));
    assert.notEqual(row?.value, catalogValue("ko", "usage.stopReason.maxTokens"));
  });
}

test("no stop reason at all draws no row and claims nothing", () => {
  const u = selfReportedUsage(t, liveUsage(), ok);
  assert.equal(u.stopReasonText, "");
  assert.equal(u.stopReasonUnknown, false);
  assert.equal(selfReportedUsageRows(t, u).some((r) => r.key === "중단 사유"), false);
});

test("every slug in our table has wording in both locales", () => {
  const code = source("./selfReportedUsage.ts");
  const keys = [...code.matchAll(/"(usage\.(?:stopReason|limitHit)\.[A-Za-z]+)"/g)].map(
    (m) => m[1],
  );
  assert.ok(keys.length >= 13, `표에서 키를 ${keys.length}개만 찾았어요 — 스캔이 비었어요`);
  for (const locale of ["ko", "en"] as const) {
    for (const key of keys) {
      assert.ok(catalogValue(locale, key), `messages/${locale} 에 ${key} 가 없어요`);
    }
  }
});

test("the table covers the whole strands StopReason set owned by the backend", () => {
  // 기대값의 소유자는 **백엔드 allowlist** 예요. 우리 표에서 기대값을 만들면 자기검증이에요.
  const backend = source("../../../../api/src/agora/shared/agent_stop_reasons.py");
  // ⚠️ `AGORA_LIMIT_HITS` 는 `__all__` 에도 나와요 — `indexOf` 로 끊으면 슬라이스가 비어요.
  // 정의부(`NAME: Final[`)를 찾아 끊어요.
  const start = backend.indexOf("STRANDS_STOP_REASONS: Final[");
  const end = backend.indexOf("AGORA_LIMIT_HITS: Final[");
  assert.ok(start >= 0 && end > start, "백엔드 allowlist 정의부를 못 찾았어요");
  const block = backend.slice(start, end);
  const slugs = [...block.matchAll(/^\s{8}"([a-z_]+)",$/gm)].map((m) => m[1]);
  assert.ok(slugs.length >= 12, `백엔드 allowlist 에서 ${slugs.length}개만 읽었어요`);
  const table = source("./selfReportedUsage.ts");
  for (const slug of slugs) {
    assert.match(
      table,
      new RegExp(`\\n  ${slug}: "usage\\.stopReason\\.`),
      `${slug} 이 우리 표에 없어요 — 문장 없이 미확인으로만 보여요`,
    );
  }
});

// ── 컨텍스트 창 트림·초과 (MO-44) ─────────────────────────────────────────────

function withContext(overrides: Record<string, unknown>): InvocationUsage {
  const usage = liveUsage();
  usage.metrics = { ...usage.metrics, ...overrides };
  return usage;
}

test("disabled trimming and enabled trimming with a zero delta never collapse", () => {
  const disabled = selfReportedUsageRows(
    t,
    selfReportedUsage(
      t,
      withContext({
        context_window_manager: "disabled",
        context_window_removed_message_count_reporting_status: "not_applicable",
        context_window_overflow_recovery_status: "not_triggered",
      }),
      ok,
    ),
  );
  const enabled = selfReportedUsageRows(
    t,
    selfReportedUsage(
      t,
      withContext({
        context_window_manager: "sliding_window_default",
        context_window_removed_message_count_delta: 0,
        context_window_removed_message_count_reporting_status: "reported",
        context_window_overflow_recovery_status: "not_triggered",
      }),
      ok,
    ),
  );

  const disabledManager = disabled.find((row) => row.key === "컨텍스트 관리")!;
  const enabledTrim = enabled.find((row) => row.key === "컨텍스트 트림")!;
  assert.match(disabledManager.value, /꺼짐/);
  assert.match(enabledTrim.value, /0개/);
  assert.notEqual(disabledManager.value, enabledTrim.value);
});

test("a decreasing removed-message counter stays visible without becoming zero", () => {
  const rows = selfReportedUsageRows(
    t,
    selfReportedUsage(
      t,
      withContext({
        context_window_manager: "sliding_window_configured",
        context_window_removed_message_count_delta: -1,
        context_window_removed_message_count_reporting_status:
          "counter_decreased",
        context_window_overflow_recovery_status: "not_triggered",
      }),
      ok,
    ),
  );
  const trim = rows.find((row) => row.key === "컨텍스트 트림")!;
  assert.match(trim.value, /누적 카운터.*1.*감소/);
  assert.equal(trim.value.includes("0개"), false);
  assert.equal(trim.value.includes("-1개 제거"), false);
});

test("a reactive overflow recovery has its own row, never a stop reason", () => {
  const rows = selfReportedUsageRows(
    t,
    selfReportedUsage(
      t,
      withContext({
        context_window_manager: "sliding_window_default",
        context_window_removed_message_count_delta: 2,
        context_window_removed_message_count_reporting_status: "reported",
        context_window_overflow_recovery_status: "recovered",
      }),
      ok,
    ),
  );
  assert.match(
    rows.find((row) => row.key === "컨텍스트 초과 회복")!.value,
    /같은 주기를 재시도/,
  );
  assert.equal(rows.some((row) => row.key === "중단 사유"), false);
});

test("a legacy deployment makes the context-window axis explicitly unobserved", () => {
  const rows = selfReportedUsageRows(t, selfReportedUsage(t, liveUsage(), ok));
  const context = rows.find((row) => row.key === "컨텍스트 관리")!;
  assert.match(context.value, /이 배포본.*미관측/);
});

test("output-token ceilings and context trimming use distinct wording", () => {
  const tokenLimit = selfReportedUsage(
    t,
    withStop({ stop_reason: "max_tokens" }),
    ok,
  ).stopReasonText;
  const context = selfReportedUsageRows(
    t,
    selfReportedUsage(
      t,
      withContext({
        context_window_manager: "sliding_window_default",
        context_window_removed_message_count_delta: 1,
        context_window_removed_message_count_reporting_status: "reported",
        context_window_overflow_recovery_status: "not_triggered",
      }),
      ok,
    ),
  ).find((row) => row.key === "컨텍스트 트림")!.value;
  assert.match(tokenLimit, /출력 토큰/);
  assert.match(context, /대화 이력/);
  assert.notEqual(tokenLimit, context);
});
