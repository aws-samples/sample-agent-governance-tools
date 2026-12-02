import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  type BlockNode,
  type InlineNode,
  isSafeHref,
  looksLikeMarkdown,
  parseInline,
  parseMarkdown,
  splitTableRow,
} from "./markdown.ts";

/** 인라인 트리를 평문으로 — 문장 단정용. */
function flatten(nodes: InlineNode[]): string {
  return nodes.map((node) => {
    switch (node.kind) {
      case "text": return node.value;
      case "code": return node.value;
      case "break": return "\n";
      default: return flatten(node.children);
    }
  }).join("");
}

function kinds(nodes: BlockNode[]): string[] {
  return nodes.map((node) => node.kind);
}

// ── 표 (이 티켓의 발단) ────────────────────────────────────────────────────────

const AGENT_TABLE = [
  "최근 접수된 반품 요청 5건을 접수일 최신순으로 정리했습니다.",
  "",
  "| 순번 | 주문번호 | 고객 | 환불금액 |",
  "|---|---|---|---|",
  "| 1 | ord-20260817-00473 | user040 | 238,000원 |",
  "| 2 | ord-20260822-00727 | user064 | 253,000원 |",
  "",
  "추가로 필요한 항목이 있으면 말씀해 주세요.",
].join("\n");

test("an agent's GFM table becomes a table block, not wrapped text", () => {
  const blocks = parseMarkdown(AGENT_TABLE);
  assert.deepEqual(kinds(blocks), ["paragraph", "table", "paragraph"]);
  const table = blocks[1];
  assert.equal(table.kind, "table");
  if (table.kind !== "table") return;
  assert.deepEqual(table.header.map(flatten), ["순번", "주문번호", "고객", "환불금액"]);
  assert.equal(table.rows.length, 2);
  assert.deepEqual(table.rows[0].map(flatten), ["1", "ord-20260817-00473", "user040", "238,000원"]);
  // 정렬 표기가 없으면 전부 left 예요.
  assert.deepEqual(table.align, ["left", "left", "left", "left"]);
});

test("a header row without a delimiter row is a paragraph, not a table", () => {
  // 구분 줄이 없으면 표가 아니에요 — 파이프가 있는 평문을 표로 만들면 문장이 찢어져요.
  const blocks = parseMarkdown("| 이건 | 표가 아니에요 |\n다음 줄");
  assert.deepEqual(kinds(blocks), ["paragraph"]);
});

test("an escaped pipe stays inside its cell", () => {
  // 이 저장소가 실제로 물린 계열이에요 — `\\|` 를 셀 구분으로 세면 열이 어긋나요.
  assert.deepEqual(splitTableRow("| a \\| b | c |"), ["a | b", "c"]);
  const table = parseMarkdown("| x | y |\n| --- | --- |\n| a \\| b | c |")[0];
  assert.equal(table.kind, "table");
  if (table.kind !== "table") return;
  assert.deepEqual(table.rows[0].map(flatten), ["a | b", "c"]);
});

test("a short row is padded, never dropped", () => {
  // 행을 버리면 데이터가 조용히 사라져요.
  const table = parseMarkdown("| a | b | c |\n|---|---|---|\n| 1 | 2 |")[0];
  assert.equal(table.kind, "table");
  if (table.kind !== "table") return;
  assert.equal(table.rows.length, 1);
  assert.deepEqual(table.rows[0].map(flatten), ["1", "2", ""]);
});

test("alignment markers are read", () => {
  const table = parseMarkdown("| a | b | c |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |")[0];
  assert.equal(table.kind, "table");
  if (table.kind !== "table") return;
  assert.deepEqual(table.align, ["left", "center", "right"]);
});

// ── 목록·제목·코드·인용 ────────────────────────────────────────────────────────

test("bullet and ordered lists parse, and a rule is not a bullet", () => {
  const blocks = parseMarkdown("- 하나\n- 둘\n\n1. 첫째\n2. 둘째\n\n---");
  assert.deepEqual(kinds(blocks), ["list", "list", "rule"]);
  const [bullets, ordered] = blocks;
  assert.equal(bullets.kind === "list" && bullets.ordered, false);
  assert.equal(ordered.kind === "list" && ordered.ordered, true);
  assert.equal(ordered.kind === "list" ? ordered.start : 0, 1);
  // 음성 대조 — `---` 가 목록 항목으로 새면 구분선이 사라져요.
  assert.deepEqual(kinds(parseMarkdown("---")), ["rule"]);
});

test("an ordered list keeps its start number", () => {
  const list = parseMarkdown("3. 셋째\n4. 넷째")[0];
  assert.equal(list.kind === "list" ? list.start : 0, 3);
});

test("an indented item nests under the item above it", () => {
  const list = parseMarkdown("- 부모\n  - 자식\n- 형제")[0];
  assert.equal(list.kind, "list");
  if (list.kind !== "list") return;
  assert.equal(list.items.length, 2);
  assert.equal(flatten(list.items[0].inline), "부모");
  assert.deepEqual(kinds(list.items[0].children), ["list"]);
});

test("a fenced code block keeps its body verbatim", () => {
  const block = parseMarkdown("```python\nx = '**not bold**'\n```")[0];
  assert.equal(block.kind, "code");
  if (block.kind !== "code") return;
  assert.equal(block.language, "python");
  assert.equal(block.value, "x = '**not bold**'");
});

test("headings and quotes parse", () => {
  const blocks = parseMarkdown("## 제목\n\n> 인용 한 줄");
  assert.deepEqual(kinds(blocks), ["heading", "quote"]);
  assert.equal(blocks[0].kind === "heading" ? blocks[0].level : 0, 2);
  assert.deepEqual(
    blocks[1].kind === "quote" ? kinds(blocks[1].children) : [],
    ["paragraph"],
  );
});

// ── 인라인 ────────────────────────────────────────────────────────────────────

test("a code span wins over emphasis inside it", () => {
  const nodes = parseInline("`a ** b`");
  assert.deepEqual(nodes.map((n) => n.kind), ["code"]);
  assert.equal(flatten(nodes), "a ** b");
});

test("bold, italic and strike parse; a lone star stays text", () => {
  assert.deepEqual(parseInline("**굵게**").map((n) => n.kind), ["strong"]);
  assert.deepEqual(parseInline("*기울임*").map((n) => n.kind), ["em"]);
  assert.deepEqual(parseInline("~~취소~~").map((n) => n.kind), ["del"]);
  // 음성 대조 — 구분자 뒤가 공백이면 강조가 아니에요(`2 * 3` 같은 문장).
  assert.equal(flatten(parseInline("2 * 3 = 6")), "2 * 3 = 6");
  assert.deepEqual(parseInline("2 * 3 = 6").map((n) => n.kind), ["text"]);
});

test("an escape keeps the literal character", () => {
  assert.equal(flatten(parseInline("\\*별\\*")), "*별*");
  assert.deepEqual(parseInline("\\*별\\*").map((n) => n.kind), ["text"]);
});

// ── 링크 scheme allowlist (보안 게이트) ────────────────────────────────────────

test("only http, https, mailto and relative hrefs become links", () => {
  assert.equal(isSafeHref("https://example.com"), true);
  assert.equal(isSafeHref("http://example.com"), true);
  assert.equal(isSafeHref("mailto:a@b.c"), true);
  assert.equal(isSafeHref("/catalog/browse"), true);
  assert.equal(isSafeHref("#anchor"), true);
  // 음성 대조 — 실행으로 이어지는 scheme 은 막아요. agent 가 만든 문자열이라 클릭 한 번이
  // 실행이 되면 안 돼요.
  for (const bad of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "  javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "vbscript:msgbox",
    "",
  ]) {
    assert.equal(isSafeHref(bad), false, `막아야 해요: ${bad}`);
  }
});

test("a blocked link renders as text, keeping the label and dropping the anchor", () => {
  const nodes = parseInline("[눌러요](javascript:alert(1))");
  assert.equal(nodes.some((n) => n.kind === "link"), false, "위험한 링크가 앵커가 됐어요");
  assert.match(flatten(nodes), /눌러요/);
  // 양성 대조 — 안전한 주소는 앵커가 돼요.
  const safe = parseInline("[문서](https://example.com/a)");
  assert.deepEqual(safe.map((n) => n.kind), ["link"]);
  assert.equal(safe[0].kind === "link" ? safe[0].href : "", "https://example.com/a");
});

// ── 마크다운으로 볼지 판정 ─────────────────────────────────────────────────────

test("plain prose is not treated as markdown", () => {
  assert.equal(looksLikeMarkdown("안녕하세요. 무엇을 도와드릴까요?"), false);
  assert.equal(looksLikeMarkdown("2 * 3 = 6 이고 5 * 2 = 10 이에요."), false);
});

test("tables, lists, headings, code and bold all count as markdown", () => {
  assert.equal(looksLikeMarkdown(AGENT_TABLE), true);
  assert.equal(looksLikeMarkdown("- 하나\n- 둘"), true);
  assert.equal(looksLikeMarkdown("## 제목"), true);
  assert.equal(looksLikeMarkdown("```\ncode\n```"), true);
  assert.equal(looksLikeMarkdown("이건 **굵게** 예요"), true);
  assert.equal(looksLikeMarkdown("이건 `코드` 예요"), true);
});

// ── 렌더러 규율 ───────────────────────────────────────────────────────────────

const REPO_ROOT = new URL("../../../", import.meta.url);

function source(path: string): string {
  const url = new URL(path, REPO_ROOT);
  assert.ok(existsSync(url), `대상 파일이 없어요: ${path}`);
  return readFileSync(url, "utf8");
}

/**
 * 주석을 뺀 본문. ⚠️ 이걸 안 하면 「`dangerouslySetInnerHTML` 을 쓰지 않는다」고 **적어 둔 주석**을
 * 계측기가 위반으로 잡아요 — 이 저장소가 반대 방향으로도 물린 계열이에요(주석을 잡아 공허하게
 * 통과한 사고). 아래에 계측기 확인이 붙어 있어요.
 */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

test("the renderer never reaches for innerHTML", () => {
  const code = codeOnly(source("web/src/components/ui/Markdown.tsx"));
  assert.match(code, /export function Markdown/);
  // 계측기 확인 — 주석을 «잡으면» 이 가드가 자기 문서를 위반으로 세고, 주석을 «못 걸러내면»
  // 실제 사용을 놓쳐요. 양쪽을 다 확인해요.
  assert.doesNotMatch(
    codeOnly("// dangerouslySetInnerHTML 을 쓰지 않아요"),
    /dangerouslySetInnerHTML/,
    "계측기가 주석을 잡으면 아래 단정이 공허해요",
  );
  assert.match(
    codeOnly('const x = { dangerouslySetInnerHTML: 1 };'),
    /dangerouslySetInnerHTML/,
    "계측기가 실제 코드를 못 잡으면 가드가 없는 것과 같아요",
  );
  // agent 응답과 MCP 도구 결과가 섞인 문자열이에요. HTML 주입 경로를 열지 않아요.
  assert.doesNotMatch(code, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(code, /innerHTML/);
  // 파서도 HTML 을 인식하지 않아요 — 태그는 그냥 글자로 남아요.
  const parser = codeOnly(source("web/src/lib/markdown.ts"));
  assert.doesNotMatch(parser, /dangerouslySetInnerHTML/);
  const nodes = parseInline("<script>alert(1)</script>");
  assert.deepEqual(nodes.map((n) => n.kind), ["text"]);
  assert.equal(flatten(nodes), "<script>alert(1)</script>");
});

test("the chat renders markdown only after streaming finishes", () => {
  const code = source("web/src/components/playground/PlaygroundChat.tsx")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
  assert.match(code, /export function PlaygroundChat/);
  // 흘리는 중에 파싱하면 표가 절반만 만들어진 상태로 매 tick 다시 그려져요.
  assert.match(code, /streaming: !done/);
  assert.match(code, /m\.role === "agent" && !m\.streaming/);
  assert.match(code, /<Markdown text=\{m\.text\}/);
});

test("untrusted Markdown has finite character, line and quotation-depth budgets", () => {
  const enormous = parseMarkdown("x".repeat(131_072));
  assert(JSON.stringify(enormous).length < 66_000, "Rendering must not retain an unlimited text response");
  assert(parseMarkdown("line\n".repeat(10_000)).length <= 2048);
  const nested = parseMarkdown("> ".repeat(80) + "payload");
  function depth(nodes: BlockNode[]): number {
    return Math.max(0, ...nodes.map(node => node.kind === "quote" ? 1 + depth(node.children) : 0));
  }
  assert(depth(nested) <= 12, "A tool cannot force an unbounded recursive render tree");
  assert.equal(looksLikeMarkdown("x".repeat(70_000) + "\n# hidden beyond render budget"), false);
});

test("link policy rejects authority ambiguity, credentials and control characters", () => {
  for (const href of ["//other.example.test/path", "https://name:secret@other.example.test/path", "/\\other.example.test", "https://other.example.test/\npath", "https://other.example.test/" + "x".repeat(2048)]) {
    assert.equal(isSafeHref(href), false, "Unsafe/ambiguous link must remain text");
  }
  assert.equal(isSafeHref("https://docs.example.test/path?q=example"), true);
  assert.equal(isSafeHref("/catalog/browse"), true);
});
