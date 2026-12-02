import assert from "node:assert/strict";
import test from "node:test";

import { createSeenLineFilter, dedupKey } from "./logDedup.ts";

// ── 재전송은 걸르고, 같은 문자열의 «새 이벤트» 는 살려요 (IH-187) ──────────────
//
// 서버 커서가 도착 여유(15초)만큼 뒤에 머물러서 최근 구간이 매 폴링마다 다시 와요. 그걸
// 걸러야 하는데, **줄 문자열만** 쓰면 같은 도구를 두 턴에서 부를 때 `Tool #1: x` 가 글자까지
// 같아서 두 번째 턴의 노드가 조용히 사라져요(codex 리뷰 2026-09-07). 그래서 시각을 함께 봐요.

test("a re-sent line is dropped — that is what the grace window costs us", () => {
  const filter = createSeenLineFilter();
  const lines = ["Tool #1: x", "DEBUG model"];
  const ts = [1_000, 1_100];

  assert.deepEqual(filter.dropSeen(lines, ts), lines);
  assert.deepEqual(filter.dropSeen(lines, ts), [], "같은 이벤트가 또 붙었어요");
});

test("the same text at a new timestamp is a NEW event, not a re-send", () => {
  const filter = createSeenLineFilter();
  // 1턴: 도구 호출. 2턴: 같은 도구를 또 부름 — 문자열이 글자까지 같아요.
  assert.deepEqual(filter.dropSeen(["Tool #1: x"], [1_000]), ["Tool #1: x"]);
  assert.deepEqual(
    filter.dropSeen(["Tool #1: x"], [9_000]),
    ["Tool #1: x"],
    "같은 문자열의 새 이벤트를 버렸어요 — 트리와 카운트가 조용히 작아져요",
  );
});

test("late arrivals inserted into the middle of a re-read window are delivered once", () => {
  const filter = createSeenLineFilter();
  // 1차: A(t=10) · C(t=12) 만 도착했어요.
  assert.deepEqual(filter.dropSeen(["A", "C"], [10, 12]), ["A", "C"]);
  // 2차: 늦게 도착한 B(t=11) 가 «가운데» 에 끼워 들어와요 — 도착 여유가 있는 이유예요.
  assert.deepEqual(
    filter.dropSeen(["A", "B", "C"], [10, 11, 12]),
    ["B"],
    "재전송된 A·C 는 걸르고 새로 온 B 만 넘겨야 해요",
  );
});

test("two identical lines in the SAME millisecond are two events, not one", () => {
  const filter = createSeenLineFilter();
  // 시각+본문으로는 이 둘이 같은 키예요 — `eventId` 만 갈라요(codex 리뷰 2라운드).
  assert.deepEqual(
    filter.dropSeen(["Tool #1: x", "Tool #1: x"], [1_000, 1_000], ["e1", "e2"]),
    ["Tool #1: x", "Tool #1: x"],
    "같은 밀리초의 동일 문자열 두 건 중 하나를 버렸어요",
  );
  // 그리고 같은 이벤트가 재전송되면 걸러야 해요.
  assert.deepEqual(
    filter.dropSeen(["Tool #1: x"], [1_000], ["e1"]),
    [],
    "eventId 가 같으면 재전송이에요",
  );
});

test("eventId wins over the timestamp fallback", () => {
  // 같은 이벤트가 다음 폴링에서 «다른» 시각으로 오더라도(서버가 시각을 못 준 창 등)
  // 신원이 같으면 재전송이에요. 되떨어짐 순서를 여기서 못 박아요.
  assert.equal(dedupKey("A", 1, "e1"), dedupKey("A", 2, "e1"));
  assert.notEqual(dedupKey("A", 1, "e1"), dedupKey("A", 1, "e2"));
  assert.equal(dedupKey("A", 5, null), "5|A");
  assert.equal(dedupKey("A", 5, ""), "5|A", "빈 문자열은 신원이 아니에요");
});

test("a timestamp-less response falls back to the line string", () => {
  const filter = createSeenLineFilter();
  // 옛 서버는 `timestamps` 를 안 줘요. 그때도 재전송은 걸러야 해요.
  assert.deepEqual(filter.dropSeen(["A", "B"]), ["A", "B"]);
  assert.deepEqual(filter.dropSeen(["A", "B"]), []);
  assert.equal(dedupKey("A", undefined), "A");
  assert.equal(dedupKey("A", null), "A");
  assert.equal(dedupKey("A", 7), "7|A");
});

test("the memory is bounded, and it forgets the oldest first", () => {
  const filter = createSeenLineFilter(3);
  filter.dropSeen(["a", "b", "c"], [1, 2, 3]);
  assert.equal(filter.size(), 3);
  filter.dropSeen(["d"], [4]);
  assert.equal(filter.size(), 3, "기억이 무한히 늘면 오래 열어둔 창이 무거워져요");
  // 가장 오래된 `a` 를 잊었으니 다시 오면 새 줄로 보여요 — 상한의 대가예요.
  assert.deepEqual(filter.dropSeen(["a"], [1]), ["a"]);
  // 방금 본 `d` 는 여전히 걸러요.
  assert.deepEqual(filter.dropSeen(["d"], [4]), []);
});

test("reset forgets everything — it is for switching agents, not for clearing the panel", () => {
  const filter = createSeenLineFilter();
  filter.dropSeen(["Tool #1: x"], [1_000]);
  filter.reset();
  assert.deepEqual(
    filter.dropSeen(["Tool #1: x"], [1_000]),
    ["Tool #1: x"],
    "reset 뒤에는 같은 이벤트도 새로 보여야 해요(다른 agent 의 같은 문자열)",
  );
});
