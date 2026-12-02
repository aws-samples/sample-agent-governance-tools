import assert from "node:assert/strict";
import { test } from "node:test";
import ko from "../messages/ko/requests.json" with { type: "json" };
import { isRequestActive, publishMeta, requestErrorText, shouldPokeRequest } from "../src/lib/requestStatus.ts";

const request = {
  request_id: "synthetic", job_id: "job", record_id: null,
  kind: "deploy-agent", status: "readback-required", title: "fixture",
  phase: "BUILD_READBACK_REQUIRED", catalog_status: "DRAFT",
  created_at: "", updated_at: "", error: { phase: "build_readback_required" },
};

test("uncertain build is not labeled complete even if prior asset is approved", () => {
  assert.equal(publishMeta({ ...request, catalog_status: "APPROVED" }).labelKey, "status.buildReadbackRequired");
});
test("uncertain build does not get polled or offered a retry", () => {
  assert.equal(isRequestActive(request), false);
  assert.equal(shouldPokeRequest({ ...request, status: "running" }), false);
});
test("uncertain build tells the user to ask for readback", () => {
  assert.match(requestErrorText(request, key => ko[key]) ?? "", /중복 실행/);
});
