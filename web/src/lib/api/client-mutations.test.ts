import assert from "node:assert/strict";
import test from "node:test";
import { request } from "./client.ts";
import { revokeToolGrant } from "./toolAccess.ts";
import { recordView } from "./catalog.ts";

test("actual bodyless revoke and view actions meet the BFF JSON media-type contract", async () => {
  const saved = globalThis.fetch;
  const observed: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const sent = new Request(new URL(String(input), "https://portal.example.test"), init);
    observed.push(sent);
    if (sent.headers.get("content-type") !== "application/json") {
      return Response.json({ detail: "Expected JSON media type" }, { status: 415 });
    }
    return Response.json({ outcome: "revoked", views: 1 });
  };
  try {
    await revokeToolGrant("asset", "operation", "principal", "subject");
    await recordView("asset");
    assert.deepEqual(observed.map(sent => sent.method), ["DELETE", "POST"]);
    assert(observed[0].url.includes("/grants/principal/subject"));
    assert(observed[1].url.endsWith("/api/assets/asset/view"));
    for (const sent of observed) assert.equal(await sent.text(), "");
  } finally { globalThis.fetch = saved; }
});

test("bodyless writes add the default without mutating caller headers or overriding explicit media types", async () => {
  const saved = globalThis.fetch;
  const observed: RequestInit[] = [];
  globalThis.fetch = async (_input, init) => {
    observed.push(init!);
    return Response.json({});
  };
  try {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "delete"]) {
      const headers = new Headers({ "X-Test-Correlation": "fixture" });
      const controller = new AbortController();
      const init = { method, headers, body: null, signal: controller.signal };
      await request("/api/example", init);
      const sent = observed.at(-1)!;
      assert.equal(new Headers(sent.headers).get("content-type"), "application/json");
      assert.equal(new Headers(sent.headers).get("x-test-correlation"), "fixture");
      assert.equal(sent.signal, controller.signal);
      assert.equal(sent.body, null);
      assert.equal(headers.has("content-type"), false);
    }
    for (const headers of [
      { "content-type": "application/custom", Accept: "application/json" },
      new Headers({ "Content-Type": "application/json; charset=utf-8" }),
      [["Content-Type", "text/plain"], ["X-Test-Correlation", "fixture"]] as [string, string][],
    ]) {
      const init = { method: "DELETE", headers };
      await request("/api/example", init);
      assert.equal(observed.at(-1), init);
      assert.equal(new Headers(observed.at(-1)!.headers).get("content-type"),
        new Headers(headers).get("content-type"));
    }
  } finally { globalThis.fetch = saved; }
});

test("read methods and body-bearing requests keep caller fetch options unchanged", async () => {
  const saved = globalThis.fetch;
  const observed: (RequestInit | undefined)[] = [];
  globalThis.fetch = async (_input, init) => {
    observed.push(init);
    return Response.json({});
  };
  try {
    await request("/api/example");
    assert.equal(observed.at(-1), undefined);
    const form = new FormData();
    form.set("file", new Blob(["fixture"]), "fixture.txt");
    for (const init of [
      { method: "GET" }, { method: "HEAD" }, { method: "OPTIONS" },
      { method: "POST", body: form },
      { method: "POST", body: "" },
      { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } },
    ]) {
      await request("/api/example", init);
      assert.equal(observed.at(-1), init);
    }
    assert.equal(new Headers(observed[4]?.headers).has("content-type"), false);
  } finally { globalThis.fetch = saved; }
});
