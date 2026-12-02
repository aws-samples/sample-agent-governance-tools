import assert from "node:assert/strict";
import test from "node:test";
import { openUntrustedLink } from "./markdown-link.ts";

test("untrusted navigation waits for explicit destination confirmation", async () => {
  const opened: unknown[][] = [];
  let finish!: (value: boolean) => void;
  const decision = new Promise<boolean>(resolve => { finish = resolve; });
  const destination = "https://docs.example.test/page?q=example";
  const work = openUntrustedLink(destination, async actual => {
    assert.equal(actual, destination);
    return decision;
  }, (...args) => opened.push(args));
  assert.equal(opened.length, 0);
  finish(true);
  await work;
  assert.deepEqual(opened, [[destination, "_blank", "noopener,noreferrer"]]);
});

test("cancelled and unsafe links never navigate or add application state", async () => {
  let opened = 0, confirmed = 0;
  for (const href of ["javascript:alert(1)", "//other.example.test", "https://user:password@other.example.test"]) {
    await openUntrustedLink(href, async () => { confirmed++; return true; }, () => { opened++; });
  }
  assert.equal(confirmed, 0);
  await openUntrustedLink("/catalog/browse", async actual => {
    assert.equal(actual, "/catalog/browse"); return false;
  }, () => { opened++; });
  assert.equal(opened, 0);
});
