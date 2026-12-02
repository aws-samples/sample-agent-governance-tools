import assert from "node:assert/strict";
import test from "node:test";
import { getAuthSession, postLogout } from "./auth-client.ts";

test("actual auth helper coalesces mount requests without caching later role checks", async () => {
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return Response.json({ authenticated: true, roles: reads === 1 ? ["admin"] : ["user"] });
  };
  try {
    const controller = new AbortController();
    const first = getAuthSession(controller.signal);
    const second = getAuthSession();
    controller.abort();
    await assert.rejects(first, { name: "AbortError" });
    assert.deepEqual((await second).roles, ["admin"]);
    assert.equal(reads, 1);
    assert.deepEqual((await getAuthSession()).roles, ["user"]);
    assert.equal(reads, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("auth failure is not reused on retry", async () => {
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    return reads === 1 ? new Response("", { status: 503 }) : Response.json({ authenticated: false });
  };
  try {
    await assert.rejects(getAuthSession(), /503/);
    assert.equal((await getAuthSession()).authenticated, false);
    assert.equal(reads, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("logout accepts only the exact local login path or the hosted HTTPS destination", async () => {
  const original = globalThis.fetch;
  try {
    for (const destination of ["/login", "https://idp.example.test/logout?client_id=fixture"]) {
      globalThis.fetch = async (_input, init) => {
        assert.equal(init?.method, "POST");
        assert.equal(init?.redirect, "error");
        return Response.json({ logout_url: destination });
      };
      assert.equal(await postLogout(), destination);
    }
    for (const destination of [
      "//foreign.example.test", "/login?returnTo=https://foreign.example.test",
      "/login/../foreign", "/other", "http://localhost:3000/login",
      "http://foreign.example.test/login", "javascript:alert(1)",
    ]) {
      globalThis.fetch = async () => Response.json({ logout_url: destination });
      await assert.rejects(postLogout(), /Invalid sign-out destination/);
    }
  } finally {
    globalThis.fetch = original;
  }
});
