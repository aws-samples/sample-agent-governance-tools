import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const directory = dirname(fileURLToPath(import.meta.url));
const web = resolve(directory, "../../..");
const require = createRequire(resolve(web, "package.json"));
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const files = new Map([
  ["@/lib/nav", pathToFileURL(resolve(web, "src/lib/nav.ts")).href],
  ["@/lib/ui", pathToFileURL(resolve(web, "src/lib/ui.ts")).href],
]);
const sourceFiles = new Set([...files.values(), new URL("./icon.tsx", import.meta.url).href]);
// Compile the actual TSX and its two local modules through Node's module loader.
// React SSR runs unchanged; there is no component mock or HTML injection helper.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    return files.has(specifier)
      ? { url: files.get(specifier), shortCircuit: true }
      : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!sourceFiles.has(url)) return nextLoad(url, context);
    return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
    };
  },
});
const { Icon } = await import("./icon.tsx");
const { ICON_PATHS } = await import("../../lib/nav.ts");
hooks.deregister();

// Frozen pre-change geometry, independent of the new descriptor implementation.
const LEGACY_ICONS = {
  "grid": "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/>",
  "server": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"6\" rx=\"2\"/><rect x=\"3\" y=\"14\" width=\"18\" height=\"6\" rx=\"2\"/><path d=\"M7 7h.01M7 17h.01\"/>",
  "play": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M10 9l5 3-5 3z\"/>",
  "shield": "<path d=\"M12 2l8 4v6c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6z\"/>",
  "check": "<path d=\"M9 11l3 3L22 4\"/><path d=\"M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11\"/>",
  "search": "<circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"m21 21-4.3-4.3\"/>",
  "download": "<path d=\"M12 3v12\"/><path d=\"m7 10 5 5 5-5\"/><path d=\"M5 21h14\"/>",
  "plus": "<path d=\"M12 5v14M5 12h14\"/>",
  "upload": "<path d=\"M12 16V4M7 9l5-5 5 5\"/><path d=\"M5 20h14\"/>",
  "refresh": "<path d=\"M20 6v5h-5\"/><path d=\"M4 18v-5h5\"/><path d=\"M6.1 9a7 7 0 0 1 11.4-2.6L20 9M4 15l2.5 2.6A7 7 0 0 0 17.9 15\"/>",
  "alert": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 8v4M12 16h.01\"/>",
  "info": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 16v-4M12 8h.01\"/>",
  "close": "<path d=\"M18 6 6 18M6 6l12 12\"/>",
  "help": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M9.3 9.2a2.8 2.8 0 0 1 5.4 1c0 1.9-2.7 2.4-2.7 3.9\"/><path d=\"M12 17h.01\"/>",
  "users": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/><path d=\"M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75\"/>",
  "list": "<path d=\"M4 6h16M4 12h16M4 18h10\"/>",
  "inbox": "<path d=\"M22 12h-6l-2 3h-4l-2-3H2\"/><path d=\"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z\"/>",
  "chart": "<path d=\"M3 3v18h18\"/><rect x=\"7\" y=\"10\" width=\"3\" height=\"7\"/><rect x=\"12\" y=\"6\" width=\"3\" height=\"11\"/><rect x=\"17\" y=\"13\" width=\"3\" height=\"4\"/>",
  "wrench": "<path d=\"M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2-2 2.6-2.6z\"/>",
  "scroll": "<path d=\"M8 3H5a2 2 0 0 0-2 2v3M8 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8M8 3v18M3 8h5m-5 4h5m-5 4h5\"/>",
  "settings": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\"/>",
  "menu": "<path d=\"M3 12h18M3 6h18M3 18h18\"/>",
  "back": "<path d=\"M19 12H5M12 19l-7-7 7-7\"/>",
  "external": "<path d=\"M15 3h6v6\"/><path d=\"M10 14 21 3\"/><path d=\"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6\"/>",
  "link": "<path d=\"M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71\"/><path d=\"M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71\"/>",
  "eye": "<path d=\"M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
  "eyeOff": "<path d=\"m3 3 18 18\"/><path d=\"M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.1 3.2M6.6 6.6C3.6 8.5 2 12 2 12s3.5 7 10 7a10.7 10.7 0 0 0 5.4-1.5\"/>"
};

function attributes(source) {
  return Object.fromEntries([...source.matchAll(/([\w-]+)="([^"]*)"/g)]
    .map((match) => [match[1], match[2]]).sort(([a], [b]) => a.localeCompare(b)));
}
function geometry(source) {
  return [...source.matchAll(/<(path|rect|circle)\b([^>]*?)(?:\/>|>)/g)]
    .map((match) => ({ tag: match[1], attributes: attributes(match[2]) }));
}
function render(props) { return renderToStaticMarkup(React.createElement(Icon, props)); }
function innerSvg(html) {
  const match = html.match(/^<svg\b[^>]*>([\s\S]*)<\/svg>$/);
  assert.ok(match, "The rendered root must remain an SVG element");
  return match[1];
}

test("icon bank keeps every original name", () => {
  assert.deepEqual(Object.keys(ICON_PATHS).sort(), Object.keys(LEGACY_ICONS).sort());
});
for (const [name, original] of Object.entries(LEGACY_ICONS)) {
  test(`SSR preserves every SVG attribute and shape for ${name}`, () => {
    const html = render({ name });
    assert.deepEqual(geometry(innerSvg(html)), geometry(original));
    assert.deepEqual(attributes(html.slice(0, html.indexOf(">"))), {
      class: "shrink-0", fill: "none", height: "16", stroke: "currentColor",
      "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-width": "2",
      viewBox: "0 0 24 24", width: "16",
    });
  });
}

test("actual Icon renders React children without a raw-HTML prop", () => {
  const element = Icon({ name: "grid" });
  assert.equal(Object.hasOwn(element.props, "dangerouslySetInnerHTML"), false);
  assert.ok(element.props.children);
});

for (const name of ["missing-icon", "", "__proto__", "constructor", "toString", "hasOwnProperty",
  '</svg><script>alert("fixture")</script>', '<image href="x" onerror="alert(1)"/>']) {
  test(`unknown or hostile icon key stays empty: ${JSON.stringify(name)}`, () => {
    assert.equal(innerSvg(render({ name })), "");
  });
}

test("SSR preserves size/class options and escapes attribute-shaped class input", () => {
  const html = render({ name: "grid", size: 24, className: 'custom" onload="alert(1)' });
  const root = attributes(html.slice(0, html.indexOf(">")));
  assert.equal(root.width, "24");
  assert.equal(root.height, "24");
  assert.equal(root.class, "shrink-0 custom&quot; onload=&quot;alert(1)");
  assert.equal(Object.hasOwn(root, "onload"), false);
  assert.deepEqual(geometry(innerSvg(html)), geometry(LEGACY_ICONS.grid));
});
