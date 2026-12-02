import assert from "node:assert/strict";
import test from "node:test";
import { listCognitoUsersByIds, type CognitoUser } from "./users.ts";
import { ApiError } from "./client.ts";

const user = (sub: string): CognitoUser => ({
  sub, name: sub, email: `${sub}@example.invalid`, team: "", groups: ["user"],
  status: "CONFIRMED", mfa_enabled: false,
});

test("recipient lookup reads only unique requested users with bounded concurrency", async () => {
  let active = 0;
  let peak = 0;
  const seen: string[] = [];
  const ids = Array.from({ length: 11 }, (_, i) => String(i));
  const result = await listCognitoUsersByIds([...ids, "0"], async (id) => {
    active++;
    peak = Math.max(peak, active);
    seen.push(id);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    return user(id);
  });
  assert.deepEqual(seen, ids);
  assert.deepEqual(result.map((value) => value.sub), ids);
  assert.equal(peak, 4);
});

test("deleted recipients stay unresolved; directory errors and identity mismatches fail", async () => {
  assert.deepEqual(await listCognitoUsersByIds(["removed"], async () => {
    throw new ApiError("not found", 404);
  }), []);
  await assert.rejects(listCognitoUsersByIds(["one"], async () => {
    throw new ApiError("unavailable", 503);
  }), /unavailable/);
  await assert.rejects(listCognitoUsersByIds(["one"], async () => user("other")), /identity mismatch/);
});
