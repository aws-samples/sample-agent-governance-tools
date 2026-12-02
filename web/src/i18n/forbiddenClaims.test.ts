import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { flatten } from "./catalogParity.ts";
import { DEFERRED_CLAIMS, FORBIDDEN_CLAIMS } from "./forbiddenClaims.ts";

// 화면 문구가 «해서는 안 되는 주장» 을 하지 않는지 카탈로그 전체를 훑어요.
//
// 이 테스트가 물려받은 이빨이 무엇인지 — `forbiddenClaims.ts` 머리말에 있어요. 요약하면,
// 문구가 `.tsx` 에서 JSON 으로 옮겨가면서 소스를 읽던 계약 테스트 16개의 «금지» 단정이
// 조용히 무력화됐고(한국어 정규식은 ASCII 키에 안 걸려요), 그 단정들을 카탈로그 쪽으로
// 옮긴 게 이 파일이에요.
//
// ⚠️ 이 파일에서 가장 중요한 것은 **아래 계측기 테스트 두 개** 예요. 금지 목록이 실제로
// 무엇을 잡고 무엇을 지나치는지 확인하지 않으면, 초록색이 「위반이 없다」가 아니라
// 「정규식이 아무것도 안 잡는다」를 뜻할 수 있어요.

const MESSAGES_ROOT = new URL("../../messages/", import.meta.url);

type Entry = { locale: string; key: string; value: string };

function catalogEntries(): Entry[] {
  const out: Entry[] = [];
  for (const locale of ["ko", "en"]) {
    const dir = new URL(`${locale}/`, MESSAGES_ROOT);
    for (const file of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const ns = file.replace(/\.json$/, "");
      const tree = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Record<string, unknown>;
      for (const [key, value] of flatten(tree, ns)) {
        if (typeof value === "string") out.push({ locale, key, value });
      }
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 계측기 — 목록이 이빨을 가졌는지 먼저
// ─────────────────────────────────────────────────────────────────────────────

test("the ban list is not empty and every regex compiles", () => {
  // 빈 목록은 공허하게 통과해요. 깨진 정규식은 «그 항목만» 조용히 사라져요.
  assert.ok(FORBIDDEN_CLAIMS.length >= 20, `금지 항목이 ${FORBIDDEN_CLAIMS.length}개뿐이에요`);

  for (const claim of FORBIDDEN_CLAIMS) {
    assert.doesNotThrow(() => new RegExp(claim.ko), `${claim.id}: ko 정규식이 안 컴파일돼요`);
    if (claim.en) {
      assert.doesNotThrow(() => new RegExp(claim.en), `${claim.id}: en 정규식이 안 컴파일돼요`);
    }
    // 근거 없는 금지는 다음 사람이 지워요. 각 항목에 왜와 출처를 요구해요.
    assert.ok(claim.forbids.trim(), `${claim.id}: forbids 가 비었어요`);
    assert.ok(claim.why.trim(), `${claim.id}: why 가 비었어요`);
    assert.ok(claim.from.length > 0, `${claim.id}: 유래한 테스트가 없어요`);
  }
});

test("negative control: every ban catches its own positive control", () => {
  // 잡아야 할 문장을 못 잡는 금지는 장식이에요. 이 단정이 이 파일의 핵심이에요.
  const toothless: string[] = [];
  for (const claim of FORBIDDEN_CLAIMS) {
    if (!new RegExp(claim.ko).test(claim.catches)) {
      toothless.push(`${claim.id}\n      금지: ${claim.forbids}\n      못 잡은 문장: ${claim.catches}`);
    }
  }
  assert.deepEqual(toothless, [], `이빨이 없는 금지예요:\n  ${toothless.join("\n  ")}`);
});

test("negative control: no ban trips on the legitimate copy next to it", () => {
  // 과도하게 넓은 금지는 카탈로그를 빨갛게 만들고, 그러면 다음 사람이 게이트를 지워요.
  // 각 항목의 `spares` 는 뜻이 가까운 «정상» 문구예요 — 여기 걸리면 금지가 너무 넓어요.
  const overbroad: string[] = [];
  for (const claim of FORBIDDEN_CLAIMS) {
    if (new RegExp(claim.ko).test(claim.spares)) {
      overbroad.push(`${claim.id}\n      정상 문구를 잡아요: ${claim.spares}`);
    }
  }
  assert.deepEqual(overbroad, [], `너무 넓은 금지예요:\n  ${overbroad.join("\n  ")}`);
});

test("the catalog scan actually reads a non-trivial number of strings", () => {
  // 스캔 대상이 0건이면 아래 실물 검사가 「위반 없음」으로 통과해요 — 가장 위험한 통과예요.
  const entries = catalogEntries();
  assert.ok(entries.length > 2000, `문자열이 ${entries.length}개뿐이에요 — 스캔이 비었어요`);
  const locales = new Set(entries.map((e) => e.locale));
  assert.deepEqual([...locales].sort(), ["en", "ko"], "한 로케일만 읽고 있어요");
});

// ─────────────────────────────────────────────────────────────────────────────
// 실물 스캔
// ─────────────────────────────────────────────────────────────────────────────

test("no catalog string makes a forbidden claim", () => {
  const entries = catalogEntries();
  const violations: string[] = [];

  for (const claim of FORBIDDEN_CLAIMS) {
    const ko = new RegExp(claim.ko);
    const en = claim.en ? new RegExp(claim.en) : null;
    for (const entry of entries) {
      const rx = entry.locale === "ko" ? ko : en;
      if (!rx) continue; // 한국어 전용 규칙은 en 을 건너뛰어요.
      if (rx.test(entry.value)) {
        violations.push(
          `[${claim.id}] ${entry.locale}/${entry.key}\n` +
            `      금지: ${claim.forbids}\n` +
            `      문구: ${entry.value.slice(0, 160)}`,
        );
      }
    }
  }

  if (violations.length > 0) {
    assert.fail(
      `화면 문구가 금지된 주장을 해요 (${violations.length}건):\n  ${violations.join("\n  ")}`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 보류 목록 — 지우지 않고 남겨 두는 이유를 지켜요
// ─────────────────────────────────────────────────────────────────────────────

test("the deferred list keeps its reason and is honest about being off", () => {
  // 보류 목록은 「왜 안 켰나」의 기록이에요. 이유 없이 남으면 다음 사람이 같은 조사를 반복해요.
  assert.ok(DEFERRED_CLAIMS.length > 0, "보류 목록이 비었어요 — 전부 켜졌다면 이 테스트를 지워요");

  for (const claim of DEFERRED_CLAIMS) {
    assert.ok(claim.forbids.trim(), `${claim.id}: forbids 가 비었어요`);
    assert.ok(claim.needs.trim(), `${claim.id}: 켜려면 무엇이 필요한지 안 적혀 있어요`);
    // 오탐이 0 인데 보류 중인 항목은 그냥 켜면 돼요 — 남겨 두면 이유가 거짓이 돼요.
    assert.ok(
      claim.falsePositives > 0,
      `${claim.id}: 오탐이 0 인데 보류 중이에요 — FORBIDDEN_CLAIMS 로 옮기세요`,
    );
  }
});

test("no claim id appears in both the active and the deferred list", () => {
  const active = new Set(FORBIDDEN_CLAIMS.map((c) => c.id));
  const both = DEFERRED_CLAIMS.filter((c) => active.has(c.id)).map((c) => c.id);
  assert.deepEqual(both, [], `두 목록에 함께 있어요: ${both.join(", ")}`);
});
