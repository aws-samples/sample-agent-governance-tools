import assert from "node:assert/strict";
import test from "node:test";
import { buildScaffoldSpec, parseMcpOperations } from "../components/playground/initializr-strands/model.ts";
import { getAssetToolDescriptors } from "./api/catalog.ts";

test("scaffold spec carries the selected UI locale independently of prompt language", () => {
  for (const language of ["en", "ko"] as const) {
    const spec = buildScaffoldSpec({
      language, name: "sample", model: "sonnet-5", description: "", systemPrompt: "한국어 입력",
      tools: [], contextStrategy: "none", windowSize: 20, summaryRatio: 0.3,
      preserveRecentMessages: 10, maxTokens: 1024, maxIterations: 3,
      memoryMode: "DISABLED", memoryStrategies: new Set(), memoryRetentionDays: 30,
    });
    assert.equal(spec.language, language);
    assert.equal(spec.system_prompt, "한국어 입력");
  }
});

test("tool picker reads the narrow endpoint and retains unknown sensitivity", async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/backend/api/assets/asset%2Fone/tool-descriptors");
    assert.equal(init?.signal, controller.signal);
    return Response.json({ record_id: "asset/one", version: "1",
      descriptors: { mcp: { tools: { inlineContent: JSON.stringify({ tools: [
        { name: "read", description: "Read", sensitivity: "READ" },
        { name: "unknown", sensitivity: "other" },
      ] }) } } } });
  };
  try {
    const result = parseMcpOperations(await getAssetToolDescriptors("asset/one", controller.signal));
    assert.deepEqual(result.map((op) => [op.id, op.sensitivity]), [["read", "READ"], ["unknown", ""]]);
  } finally {
    globalThis.fetch = original;
  }
});
