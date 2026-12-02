import assert from "node:assert/strict";
import test from "node:test";
import { decideManualReview } from "./manualReview.ts";

test("approval and rejection are sent as JSON, not a text body rejected by FastAPI", async () => {
  const prior=globalThis.fetch;
  const requests: Request[]=[];
  globalThis.fetch=async (input,init) => {
    requests.push(new Request(new URL(String(input),"http://localhost"),init));
    return Response.json({decision:"recorded"});
  };
  try {
    for (const decision of ["approve","reject"] as const) {
      await decideManualReview("asset",decision,"reviewed");
      const request=requests.at(-1)!;
      assert.equal(request.headers.get("content-type"),"application/json");
      assert.deepEqual(await request.json(),{reason:"reviewed"});
    }
  } finally {globalThis.fetch=prior;}
});
