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
    if (id === "next/navigation") return {useRouter: () => ({push() {}}), useSearchParams: () => new URLSearchParams()};
    if (!id.startsWith("@/") && !id.startsWith(".")) return webRequire(id);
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

const { QueueClient } = load(resolve(directory, "QueueClient.tsx"));
const { ReviewClient } = load(resolve(directory, "ReviewClient.tsx"));
const { ToastProvider } = load(resolve(web, "src/components/ui/toast.tsx"));
const { unstable_serialize } = webRequire("swr");
const asset={record_id:"sample",name:"Example asset",descriptor_type:"MCP",version:"1.0.0",status:"PENDING_APPROVAL",owner_user:"owner-sub",owner_name:"홍길동",owner_email:"owner@example.test",owner_team:"team",description:"Sample description",updated_at:"2026-11-16T00:00:00Z",registered_at:"2026-11-15T00:00:00Z",tags:["sample"],endpoint:"https://example.test/mcp"};
function render(Component, props={}, locale="en") {
 const cache=new Map();
 cache.set("manual-review-list",{data:{items:[asset],possibly_truncated:false},isLoading:false});
 cache.set(unstable_serialize(["manual-review","sample"]),{data:{asset,overlap:{state:"not_reviewed",count:0,band:null,candidates:[]},decisions:[]},isLoading:false});
 cache.set("gov/me",{data:{roles:["admin"],can:{review:true}},isLoading:false});
 const messages={}; for(const ns of ["admin","adminQueue","catalog","errors","messageCodes"]) messages[ns]=webRequire(`./messages/${locale}/${ns}.json`);
 return renderToStaticMarkup(React.createElement(NextIntlClientProvider,{locale,timeZone:"UTC",messages,onError(e){throw e;}},React.createElement(SWRConfig,{value:{provider:()=>cache}},React.createElement(ToastProvider,null,React.createElement(Component,props)))));
}
for(const locale of ["en","ko"]) {
 test(`queue retains original searchable styled table and status badges (${locale})`,()=>{
  const html=render(QueueClient,{},locale);
  assert.match(html,/placeholder="(?:Search assets|자산 검색)"/);
  assert.match(html,/rounded-xl border border-border/);
  assert.match(html,/hover:bg-accent\/40/);
  assert.match(html,/aria-sort="descending"/);
  assert.match(html,/Example asset/);
  assert.match(html,/홍길동 \(owner@example.test\)/);
  assert.doesNotMatch(html,/owner-sub/);
  assert.doesNotMatch(html,/Gate pipeline|게이트 파이프라인|escalation_contact/);
 });
 test(`review retains original metadata cards and styled decision controls (${locale})`,()=>{
  const html=render(ReviewClient,{recordId:"sample"},locale);
  assert.ok((html.match(/bg-card text-card-foreground shadow-sm/g)||[]).length>=3);
  assert.match(html,/sm:grid-cols-2/);
  assert.match(html,/bg-primary text-primary-foreground/);
  assert.match(html,/id="decision-reason"/);
  assert.doesNotMatch(html,/Gate pipeline|게이트 파이프라인|escalation_contact/);
 });
}
