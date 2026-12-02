import {externalModule} from '../../../../test-support/external-modules.mjs';
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import test from "node:test";

const directory = dirname(fileURLToPath(import.meta.url));
const web = resolve(directory, "../../../..");
const webRequire = createRequire(resolve(web, "package.json"));
const ts = webRequire("typescript");
const React = webRequire("react");
const { renderToStaticMarkup } = webRequire("react-dom/server");
const { NextIntlClientProvider } = webRequire("next-intl");
const { SWRConfig } = webRequire("swr");

const localeMessages = {
  en: {admin: webRequire('./messages/en/admin.json')},
  ko: {admin: webRequire('./messages/ko/admin.json')},
};

// Compile the real TSX and local imports; React, SWR, Next Link and translations
// all execute unchanged. Seed only the external summary responses in SWR's cache.
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const loadedModule = { exports: {} };
  modules.set(file, loadedModule);
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const localRequire = (id) => {
    if (!id.startsWith("@/") && !id.startsWith(".")) return externalModule(id);
    const base = id.startsWith("@/")
      ? resolve(web, "src", id.slice(2))
      : resolve(dirname(file), id);
    const dependency = [base, `${base}.ts`, `${base}.tsx`].find(
      (path) => statSync(path, { throwIfNoEntry: false })?.isFile(),
    );
    assert.ok(dependency, `Cannot resolve ${id} from ${file}`);
    return load(dependency);
  };
  new Script(`(function(require, module, exports) {${compiled}\n})`, {
    filename: file,
  }).runInThisContext()(localRequire, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
const { ConsoleHomeClient } = load(resolve(directory, "ConsoleHomeClient.tsx"));

const catalogKey = "/api/admin/catalog-summary";
const authorizationKey = "/api/admin/authorization-requests/summary";
const catalog = {
  pending_review: 7,
  unresolved_requests: 0,
  asset_status: [
    { asset_type: "MCP", requested: 3, published: 5 },
    { asset_type: "Skill", requested: 1, published: 2 },
    { asset_type: "Agent", requested: 4, published: 1 },
  ],
  observed_at: "2026-09-26T03:00:00Z",
};
const authorization = { pending: 11, observed_at: "2026-09-26T03:01:00Z" };

function render({ locale = "en", catalogState, authorizationState } = {}) {
  const cache = new Map();
  if (catalogState) cache.set(catalogKey, { isLoading: false, isValidating: false, ...catalogState });
  if (authorizationState) cache.set(authorizationKey, { isLoading: false, isValidating: false, ...authorizationState });
  return renderToStaticMarkup(
    React.createElement(
      NextIntlClientProvider,
      {
        locale,
        timeZone: "Asia/Seoul",
        messages: localeMessages[locale],
        onError(error) { throw error; },
      },
      React.createElement(
        SWRConfig,
        { value: { provider: () => cache } },
        React.createElement(ConsoleHomeClient),
      ),
    ),
  );
}

function text(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function region(html, id) {
  const element = Array.from(html.matchAll(
    /<(?:section|article)\b[^>]*aria-labelledby="([^"]+)"[^>]*>/g,
  )).find(match => match[1] === id);
  assert.ok(element, `Rendered region ${id} exists`);
  const body = html.slice(element.index + element[0].length)
    .match(/^([\s\S]*?)<\/(?:section|article)>/);
  assert.ok(body, `Rendered region ${id} closes`);
  return body[1];
}

test("home renders independent literal counts, exact destinations and all three asset rows", () => {
  const html = render({
    catalogState: { data: catalog },
    authorizationState: { data: authorization },
  });
  assert.match(text(region(html, "pending-review-title")), /7/);
  assert.match(region(html, "pending-review-title"), /href="\/admin\/queue"/);
  assert.match(text(region(html, "tool-authorization-title")), /11/);
  assert.match(region(html, "tool-authorization-title"), /href="\/admin\/tool-authorization"/);
  const chart = region(html, "asset-status-title");
  assert.match(text(chart), /MCP\s+3\s+5/);
  assert.match(text(chart), /Skill\s+1\s+2/);
  assert.match(text(chart), /Agent\s+4\s+1/);
  assert.match(chart, /<table/);
  assert.match(chart, /scope="col"/);
  assert.match(chart, /scope="row"/);
  assert.match(chart, /width:60%/);
  assert.match(chart, /width:100%/);
  assert.match(chart, /width:80%/);
  assert.doesNotMatch(text(html), /Users without a group|Unconfigured tools|DENY in the last/);
  assert.match(html, /dateTime="2026-09-26T03:00:00Z"/);
  assert.match(html, /dateTime="2026-09-26T03:01:00Z"/);
});

test("KO uses the exact approval label and both series are translated", () => {
  const html = render({
    locale: "ko",
    catalogState: { data: catalog },
    authorizationState: { data: authorization },
  });
  assert.match(text(region(html, "pending-review-title")), /심사 대기 자산/);
  assert.match(text(region(html, "tool-authorization-title")), /도구 인가 승인 요청/);
  assert.match(text(region(html, "asset-status-title")), /요청 중\s+게시 완료/);
});

test("missing deployment links stay visible without hiding known counts", () => {
  const html = render({
    catalogState: { data: { ...catalog, unresolved_requests: 1 } },
    authorizationState: { data: authorization },
  });
  const chart = region(html, "asset-status-title");
  assert.match(text(chart), /1 registration request refers to a missing deployment job/);
  assert.match(text(chart), /excluded from the counts below/);
  assert.match(text(chart), /MCP\s+3\s+5/);
  assert.match(text(region(html, "pending-review-title")), /7/);
  assert.match(text(region(html, "tool-authorization-title")), /11/);
});

test("initial loading shows statuses without zero counts or a fabricated chart", () => {
  const html = render();
  for (const id of ["pending-review-title", "tool-authorization-title", "asset-status-title"]) {
    const section = region(html, id);
    assert.match(section, /role="status"/);
    assert.match(text(section), /Loading the current snapshot/);
    assert.doesNotMatch(text(section), /\b0\b|Unavailable|No assets|No tool/);
  }
  assert.doesNotMatch(region(html, "asset-status-title"), /<table/);
});

test("an observed empty snapshot keeps all three zero rows and explains both empty queues", () => {
  const html = render({
    catalogState: {
      data: {
        ...catalog,
        pending_review: 0,
        asset_status: [
          { asset_type: "MCP", requested: 0, published: 0 },
          { asset_type: "Skill", requested: 0, published: 0 },
          { asset_type: "Agent", requested: 0, published: 0 },
        ],
      },
    },
    authorizationState: { data: { ...authorization, pending: 0 } },
  });
  assert.match(text(region(html, "pending-review-title")), /\b0\b.*No assets are awaiting review/);
  assert.match(text(region(html, "tool-authorization-title")), /\b0\b.*No tool authorization requests are awaiting approval/);
  const chart = region(html, "asset-status-title");
  assert.match(text(chart), /MCP\s+0\s+0/);
  assert.match(text(chart), /Skill\s+0\s+0/);
  assert.match(text(chart), /Agent\s+0\s+0/);
  assert.match(text(chart), /No MCP, Skill or Agent assets/);
  assert.equal((chart.match(/width:0%/g) || []).length, 6);
  assert.doesNotMatch(chart, /NaN|Infinity/);
});

test("authorization failure hides stale counts, exposes retry and preserves catalog data", () => {
  const html = render({
    catalogState: { data: catalog },
    authorizationState: { data: authorization, error: new Error("503") },
  });
  const failed = region(html, "tool-authorization-title");
  assert.match(failed, /role="alert"/);
  assert.match(text(failed), /Unavailable/);
  assert.match(failed, /aria-label="Try again: Tool authorization requests"/);
  assert.doesNotMatch(failed, /<button[^>]*disabled=""/);
  assert.doesNotMatch(text(failed), /\b11\b|\b0\b|As of/);
  assert.match(text(region(html, "pending-review-title")), /\b7\b/);
  assert.match(text(region(html, "asset-status-title")), /MCP\s+3\s+5/);
});

test("catalog failure hides both dependent sections but authorization stays available", () => {
  const html = render({
    catalogState: { data: catalog, error: new Error("503") },
    authorizationState: { data: authorization },
  });
  const review = region(html, "pending-review-title");
  const chart = region(html, "asset-status-title");
  assert.match(text(review), /Unavailable/);
  assert.match(review, /aria-label="Try again: Assets awaiting review"/);
  assert.doesNotMatch(text(review), /\b7\b|\b0\b|As of/);
  assert.match(chart, /role="alert"/);
  assert.match(chart, /aria-label="Try again: Asset status"/);
  assert.doesNotMatch(chart, /<table/);
  assert.match(text(region(html, "tool-authorization-title")), /\b11\b/);
});

test("one endpoint can finish while the other is still loading", () => {
  const html = render({ authorizationState: { data: authorization } });
  assert.match(text(region(html, "tool-authorization-title")), /\b11\b/);
  assert.match(region(html, "pending-review-title"), /role="status"/);
  assert.match(region(html, "asset-status-title"), /role="status"/);
});

test("large counts remain exact, zero stays zero, and bars use one bounded scale", () => {
  const html = render({
    catalogState: {
      data: {
        ...catalog,
        pending_review: 9_007_199_254_740_991,
        // Response order must not change the familiar MCP/Skill/Agent reading order.
        asset_status: [
          { asset_type: "Agent", requested: 1, published: 0 },
          { asset_type: "MCP", requested: 9_007_199_254_740_991, published: 0 },
          { asset_type: "Skill", requested: 0, published: 1 },
        ],
      },
    },
    authorizationState: { data: authorization },
  });
  assert.match(text(region(html, "pending-review-title")), /9,007,199,254,740,991/);
  const chart = region(html, "asset-status-title");
  assert.match(text(chart), /MCP\s+9,007,199,254,740,991\s+0.*Skill\s+0\s+1.*Agent\s+1\s+0/);
  assert.match(chart, /width:100%/);
  assert.equal((chart.match(/width:0%/g) || []).length, 3);
  for (const [, width] of chart.matchAll(/style="width:([^%"]+)%"/g)) {
    assert.ok(Number.isFinite(Number(width)) && Number(width) >= 0 && Number(width) <= 100);
  }
});

test("refreshing retains observed values and disables duplicate refresh actions", () => {
  const html = render({
    catalogState: { data: catalog, isValidating: true },
    authorizationState: { data: authorization },
  });
  const review = region(html, "pending-review-title");
  assert.match(text(review), /\b7\b/);
  assert.match(review, /<button[^>]*disabled=""/);
  assert.match(text(review), /Loading/);
  assert.match(text(region(html, "tool-authorization-title")), /Refresh/);
});
