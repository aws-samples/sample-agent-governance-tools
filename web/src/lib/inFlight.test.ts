import assert from "node:assert/strict";
import test from "node:test";
import { singleFlight, waitFor } from "./inFlight.ts";

test("simultaneous readers share work; subsequent checks see fresh results", async () => {
  const flight = singleFlight<string, number>();
  let reads = 0;
  const read = async () => ++reads;
  assert.deepEqual(await Promise.all([flight("a", read), flight("a", read), flight("a", read)]), [1, 1, 1]);
  assert.equal(await flight("a", read), 2);
});

test("different sessions do not share results; failure never poisons retries", async () => {
  const flight = singleFlight<string, string>();
  assert.deepEqual(await Promise.all([
    flight("alice", async () => "alice"),
    flight("bob", async () => "bob"),
  ]), ["alice", "bob"]);
  await assert.rejects(flight("alice", async () => { throw new Error("offline"); }), /offline/);
  assert.equal(await flight("alice", async () => "fresh"), "fresh");
});

test("one aborted reader does not interrupt another subscriber", async () => {
  let complete!: (value: string) => void;
  const pending = new Promise<string>((resolve) => { complete = resolve; });
  const controller = new AbortController();
  const cancelled = waitFor(pending, controller.signal);
  const active = waitFor(pending);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  complete("verified");
  assert.equal(await active, "verified");
});
