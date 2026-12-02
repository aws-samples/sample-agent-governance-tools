import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { findParityFindings, flatten, icuArguments } from "./catalogParity.ts";
import { NAMESPACES } from "./messages.ts";

const MESSAGES_ROOT = new URL("../../messages/", import.meta.url);

function readCatalog(locale: string, namespace: string): Record<string, unknown> {
  const raw = readFileSync(new URL(`${locale}/${namespace}.json`, MESSAGES_ROOT), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// 계측기 먼저 — 이 검사가 «실제로» 결함을 잡는지 확인해요. 아래 실물 검사가 초록이어도
// 계측기가 고장났으면 아무것도 검사하지 않은 것이라서, 순서를 이렇게 둬요
// (AGENTS.md 「Validate the measuring instrument before trusting the measurement」).
// ─────────────────────────────────────────────────────────────────────────────

test("negative control: the parity gate catches each defect class it claims to catch", () => {
  // ① 한쪽에만 있는 키
  const missing = findParityFindings({ a: "가", b: "나" }, { a: "A" }, "ns");
  assert.equal(missing.length, 1, "누락 키를 못 잡아요");
  assert.equal(missing[0].kind, "missing");
  assert.equal(missing[0].key, "ns.b");

  // ko 에 없는데 en 에만 있는 키는 `extra`
  const extra = findParityFindings({ a: "가" }, { a: "A", z: "Z" }, "ns");
  assert.deepEqual(
    extra.map((f) => f.kind),
    ["extra"],
  );

  // ② en 에 남은 한글 = 미번역
  const untranslated = findParityFindings({ a: "자산 카탈로그" }, { a: "자산 카탈로그" }, "ns");
  assert.deepEqual(
    untranslated.map((f) => f.kind),
    ["untranslated"],
  );

  // ③ ICU 인자 불일치
  const placeholder = findParityFindings({ a: "{count}개" }, { a: "some items" }, "ns");
  assert.deepEqual(
    placeholder.map((f) => f.kind),
    ["placeholder"],
  );
  assert.match(placeholder[0].detail, /count/);

  // ④ 빈 문자열
  const empty = findParityFindings({ a: "가" }, { a: "   " }, "ns");
  assert.deepEqual(
    empty.map((f) => f.kind),
    ["empty"],
  );

  // 타입 불일치(문자열 ↔ 객체)
  const typed = findParityFindings({ a: "가" }, { a: { b: "B" } }, "ns");
  assert.ok(
    typed.some((f) => f.kind === "missing" || f.kind === "type"),
    "타입이 어긋난 키를 통과시켜요",
  );

  // 그리고 «정상» 짝은 아무것도 보고하지 않아야 해요 — 항상 빨간 게이트는 게이트가 아니에요.
  assert.deepEqual(findParityFindings({ a: "가", n: "{count}개" }, { a: "A", n: "{count} items" }, "ns"), []);
});

test("negative control: icuArguments reads plural forms without inventing arguments", () => {
  // plural 분기 안의 리터럴을 인자로 세면, 정상 카탈로그가 영구히 빨개져요.
  assert.deepEqual(
    [...icuArguments("{count, plural, =0 {none} =1 {1 item} other {# items}}")],
    ["count"],
  );
  assert.deepEqual([...icuArguments("{count}개")], ["count"]);
  assert.deepEqual([...icuArguments("plain text")], []);
  assert.deepEqual([...icuArguments("{a} and {b}")].sort(), ["a", "b"]);
  // escape 된 중괄호는 인자가 아니에요.
  assert.deepEqual([...icuArguments("'{'not an argument'}'")], []);
  // select 도 인자 하나예요.
  assert.deepEqual([...icuArguments("{role, select, admin {Admin} other {User}}")], ["role"]);
});

test("negative control: flatten keeps leaf values and joins paths with dots", () => {
  const flat = flatten({ a: { b: { c: "x" } }, d: "y" });
  assert.equal(flat.get("a.b.c"), "x");
  assert.equal(flat.get("d"), "y");
  assert.equal(flat.size, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// 실물 검사
// ─────────────────────────────────────────────────────────────────────────────

test("every namespace has a file in both locales", () => {
  assert.ok(NAMESPACES.length > 0, "빈 목록은 공허하게 통과해요");

  for (const locale of ["ko", "en"]) {
    const present = new Set(
      readdirSync(new URL(`${locale}/`, MESSAGES_ROOT))
        .filter((name) => name.endsWith(".json"))
        .map((name) => name.replace(/\.json$/, "")),
    );
    for (const ns of NAMESPACES) {
      assert.ok(present.has(ns), `messages/${locale}/${ns}.json 이 없어요`);
    }
    // 카탈로그에 있는데 `NAMESPACES` 에 등록하지 않은 파일도 결함이에요 — 로드되지 않아요.
    for (const name of present) {
      assert.ok(
        (NAMESPACES as readonly string[]).includes(name),
        `messages/${locale}/${name}.json 이 NAMESPACES 에 없어서 로드되지 않아요`,
      );
    }
  }
});

test("ko and en catalogs agree on keys, placeholders, and translation completeness", () => {
  const all = NAMESPACES.flatMap((ns) =>
    findParityFindings(readCatalog("ko", ns), readCatalog("en", ns), ns),
  );

  if (all.length > 0) {
    const report = all.map((f) => `  [${f.kind}] ${f.key} — ${f.detail}`).join("\n");
    assert.fail(`카탈로그가 어긋난 곳이 ${all.length}건이에요:\n${report}`);
  }
});
