import assert from "node:assert/strict";
import test from "node:test";
import {
  getAdminAuthorizationSummary,
  getAdminCatalogSummary,
} from "./adminConsole.ts";
import { ApiError } from "./client.ts";

test("catalog summary uses the BFF summary endpoint and preserves the supplied counts", async () => {
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  const summary = {
    pending_review: 7,
    unresolved_requests: 1,
    asset_status: [
      { asset_type: "MCP", requested: 3, published: 5 },
      { asset_type: "Skill", requested: 1, published: 2 },
      { asset_type: "Agent", requested: 4, published: 1 },
    ],
    observed_at: "2026-09-26T03:00:00Z",
  };
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return Response.json(summary);
  };
  try {
    assert.deepEqual(await getAdminCatalogSummary(), summary);
    assert.deepEqual(paths, ["/api/backend/api/admin/catalog-summary"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("authorization summary preserves zero, propagates 503, and can be retried independently", async () => {
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  let fail = true;
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return fail
      ? Response.json({ detail: "Required read failed" }, { status: 503 })
      : Response.json({ pending: 0, observed_at: "2026-09-26T03:00:00Z" });
  };
  try {
    await assert.rejects(
      getAdminAuthorizationSummary(),
      (error) => error instanceof ApiError && error.status === 503,
    );
    fail = false;
    assert.deepEqual(await getAdminAuthorizationSummary(), {
      pending: 0,
      observed_at: "2026-09-26T03:00:00Z",
    });
    assert.deepEqual(paths, [
      "/api/backend/api/admin/authorization-requests/summary",
      "/api/backend/api/admin/authorization-requests/summary",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("malformed or incomplete summary responses fail instead of becoming a zero or a partial chart", async () => {
  const originalFetch = globalThis.fetch;
  const valid = {
    pending_review: 0,
    unresolved_requests: 0,
    asset_status: [
      { asset_type: "MCP", requested: 0, published: 0 },
      { asset_type: "Skill", requested: 0, published: 0 },
      { asset_type: "Agent", requested: 0, published: 0 },
    ],
    observed_at: "2026-09-26T03:00:00Z",
  };
  try {
    for (const body of [
      null,
      {},
      { ...valid, asset_status: [] },
      { ...valid, asset_status: [valid.asset_status[0], valid.asset_status[0], valid.asset_status[2]] },
      { ...valid, pending_review: -1 },
      { ...valid, unresolved_requests: undefined },
      { ...valid, unresolved_requests: -1 },
      { ...valid, observed_at: "invalid" },
      { ...valid, asset_status: [{ asset_type: "MCP", requested: null, published: 2 }, ...valid.asset_status.slice(1)] },
    ]) {
      globalThis.fetch = async () => Response.json(body);
      await assert.rejects(getAdminCatalogSummary(), /Invalid admin catalog summary/);
    }
    for (const pending of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "3"]) {
      globalThis.fetch = async () => Response.json({ pending, observed_at: valid.observed_at });
      await assert.rejects(getAdminAuthorizationSummary(), /Invalid admin authorization summary/);
    }
    // Positive control: zero and the largest exactly representable count are valid.
    globalThis.fetch = async () => Response.json(valid);
    assert.deepEqual(await getAdminCatalogSummary(), valid);
    globalThis.fetch = async () => Response.json({ pending: Number.MAX_SAFE_INTEGER, observed_at: valid.observed_at });
    assert.equal((await getAdminAuthorizationSummary()).pending, 9_007_199_254_740_991);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
