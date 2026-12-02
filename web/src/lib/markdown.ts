/**
 * 마크다운 파서 — agent 응답을 화면에 그리기 위한 **토큰 트리**만 만들어요 (MO-51).
 *
 * ## 왜 라이브러리를 안 쓰고 직접 파싱하나
 *
 * ⑴ **HTML 을 아예 파싱하지 않아요.** 여기 들어오는 문자열은 agent 응답이고, 그 안에는 MCP 도구가
 * 돌려준 값도 섞여요 — 우리가 소유하지 않은 텍스트예요. 이 파서는 raw HTML 을 «인식하지 않으니»
 * 통째로 평문이 되고, 렌더러는 React 원소만 만들어요. `dangerouslySetInnerHTML` 이 등장할 자리가
 * 없어서 sanitizer 를 신뢰해야 할 이유도 없어요.
 * ⑵ 새 의존성을 늘리지 않아요(AGENTS.md).
 *
 * ## 범위
 *
 * agent 가 실제로 내보내는 것만 다뤄요 — 표(이 티켓의 발단), 목록, 제목, 코드, 강조, 인용, 구분선,
 * 링크. 각주·정의목록·수식·이미지·HTML 은 **평문으로 남겨요.** 못 읽은 걸 그럴싸하게 그리는 것보다
 * 원문을 보여주는 게 나아요.
 *
 * 파싱과 렌더를 가른 이유는 테스트예요 — 트리는 순수 함수로 단정할 수 있고, 컴포넌트는 트리를
 * 그리기만 해요.
 */

export type InlineNode =
  | { kind: "text"; value: string }
  | { kind: "code"; value: string }
  | { kind: "strong"; children: InlineNode[] }
  | { kind: "em"; children: InlineNode[] }
  | { kind: "del"; children: InlineNode[] }
  | { kind: "link"; href: string; children: InlineNode[] }
  | { kind: "break" };

export type CellAlign = "left" | "center" | "right";

export type ListItem = { inline: InlineNode[]; children: BlockNode[] };

export const MARKDOWN_MAX_CHARACTERS = 65_536;
export const MARKDOWN_MAX_LINES = 2048;
export const MARKDOWN_MAX_DEPTH = 12;

/** Bound work before splitting/parsing. The UI explicitly marks a shortened preview. */
export function markdownPreview(source: string): { text: string; truncated: boolean } {
  const prefix = source.slice(0, MARKDOWN_MAX_CHARACTERS);
  const lines = prefix.split(/\r\n?|\n/);
  const text = lines.slice(0, MARKDOWN_MAX_LINES).join("\n");
  return { text, truncated: source.length > prefix.length || lines.length > MARKDOWN_MAX_LINES };
}

export type BlockNode =
  | { kind: "heading"; level: number; inline: InlineNode[] }
  | { kind: "paragraph"; inline: InlineNode[] }
  | { kind: "code"; language: string; value: string }
  | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
  | {
    kind: "table";
    align: CellAlign[];
    header: InlineNode[][];
    rows: InlineNode[][][];
  }
  | { kind: "quote"; children: BlockNode[] }
  | { kind: "rule" };

/**
 * 링크 scheme allowlist.
 *
 * `javascript:`·`data:`·`vbscript:` 는 **막아요** — agent 가 만든 문자열이라 클릭 한 번이 실행으로
 * 이어지면 안 돼요. 상대 경로(`/…`·`./…`·`#…`)와 `mailto:` 는 허용해요. 막힌 링크는 링크로 그리지
 * 않고 **글자만** 남겨요(주소를 숨기는 게 아니라 누를 수 없게 하는 거예요).
 */
export function isSafeHref(raw: string): boolean {
  const href = raw.trim();
  if (href.length === 0 || href.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(href)
    || href.startsWith("//")) return false;
  // scheme 이 없으면(콜론이 없거나 경로 뒤에 나오면) 상대 경로예요.
  const colon = href.indexOf(":");
  const slash = href.indexOf("/");
  if (colon === -1 || (slash !== -1 && slash < colon)) {
    return true;
  }
  const scheme = href.slice(0, colon).toLowerCase();
  if (!["http", "https", "mailto"].includes(scheme)) return false;
  try {
    const url = new URL(href);
    return !url.username && !url.password;
  } catch { return false; }
}

const ESCAPES = new Set([
  "\\", "`", "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "-", ".", "!", "|", "~", ">",
]);

/** 강조 구분자 뒤 여는 자리인지 — `a * b` 의 `*` 를 강조로 읽지 않으려고요. */
function opensEmphasis(text: string, at: number, length: number): boolean {
  const after = text[at + length];
  return after !== undefined && after !== " " && after !== "\n";
}

const EMPHASIS = [
  ["***", "strong"],
  ["**", "strong"],
  ["~~", "del"],
  ["*", "em"],
  ["_", "em"],
] as const;

function findClosing(text: string, from: number, marker: string): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "\\") { i += 2; continue; }
    if (text.startsWith(marker, i)) {
      // 닫는 자리는 공백 바로 뒤일 수 없어요(`a ** b` 방지).
      const before = text[i - 1];
      if (before !== undefined && before !== " " && before !== "\n") return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * 인라인 파싱. 코드 스팬이 **가장 강해요** — 백틱 안의 `**` 는 강조가 아니에요.
 */
export function parseInline(source: string): InlineNode[] {
  return parseInlineAtDepth(source.slice(0, MARKDOWN_MAX_CHARACTERS), 0);
}

function parseInlineAtDepth(source: string, depth: number): InlineNode[] {
  if (depth >= MARKDOWN_MAX_DEPTH) return [{ kind: "text", value: source }];
  const nodes: InlineNode[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer.length > 0) {
      nodes.push({ kind: "text", value: buffer });
      buffer = "";
    }
  };
  let i = 0;
  while (i < source.length) {
    const char = source[i];

    if (char === "\\" && ESCAPES.has(source[i + 1] ?? "")) {
      buffer += source[i + 1];
      i += 2;
      continue;
    }

    if (char === "\n") {
      flush();
      nodes.push({ kind: "break" });
      i += 1;
      continue;
    }

    if (char === "`") {
      // 백틱 개수를 세서 같은 개수로 닫아요(``a`b`` 같은 형태).
      let fence = 0;
      while (source[i + fence] === "`") fence += 1;
      const marker = "`".repeat(fence);
      const end = source.indexOf(marker, i + fence);
      if (end !== -1) {
        flush();
        nodes.push({ kind: "code", value: source.slice(i + fence, end).trim() });
        i = end + fence;
        continue;
      }
      buffer += marker;
      i += fence;
      continue;
    }

    if (char === "[") {
      const close = source.indexOf("]", i + 1);
      if (close !== -1 && source[close + 1] === "(") {
        const paren = source.indexOf(")", close + 2);
        if (paren !== -1) {
          const label = source.slice(i + 1, close);
          const href = source.slice(close + 2, paren);
          flush();
          if (isSafeHref(href)) {
            nodes.push({ kind: "link", href: href.trim(), children: parseInlineAtDepth(label, depth + 1) });
          } else {
            // 허용 scheme 이 아니면 링크로 만들지 않고 글자만 남겨요.
            nodes.push(...parseInlineAtDepth(label, depth + 1));
          }
          i = paren + 1;
          continue;
        }
      }
    }

    // 긴 구분자를 먼저 시도해요 — `**` 를 `*` 두 개로 읽으면 강조가 깨져요.
    let matched = false;
    for (const [marker, kind] of EMPHASIS) {
      if (!source.startsWith(marker, i)) continue;
      if (!opensEmphasis(source, i, marker.length)) continue;
      const end = findClosing(source, i + marker.length, marker);
      if (end === -1) continue;
      flush();
      const inner = parseInlineAtDepth(source.slice(i + marker.length, end), depth + 1);
      nodes.push(
        marker === "***"
          ? { kind: "strong", children: [{ kind: "em", children: inner }] }
          : { kind, children: inner },
      );
      i = end + marker.length;
      matched = true;
      break;
    }
    if (matched) continue;

    buffer += char;
    i += 1;
  }
  flush();
  return nodes;
}

/** `|` 로 나누되 `\|` 는 셀 구분이 아니에요. 이 저장소가 실제로 물린 계열이에요. */
export function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (trimmed[i] === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += trimmed[i];
  }
  cells.push(cell.trim());
  return cells;
}

const DELIMITER_CELL = /^:?-{1,}:?$/;

function tableAlign(cells: string[]): CellAlign[] | null {
  if (cells.length === 0) return null;
  const align: CellAlign[] = [];
  for (const cell of cells) {
    if (!DELIMITER_CELL.test(cell)) return null;
    align.push(
      cell.startsWith(":") && cell.endsWith(":")
        ? "center"
        : cell.endsWith(":")
          ? "right"
          : "left",
    );
  }
  return align;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

function indentWidth(raw: string): number {
  let width = 0;
  for (const char of raw) width += char === "\t" ? 4 : 1;
  return width;
}

export function parseMarkdown(source: string): BlockNode[] {
  return parseBlocks(markdownPreview(source).text, 0);
}

function parseBlocks(source: string, depth: number): BlockNode[] {
  if (depth >= MARKDOWN_MAX_DEPTH) {
    return [{ kind: "paragraph", inline: [{ kind: "text", value: source }] }];
  }
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().length === 0) { i += 1; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0].repeat(3);
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith(marker)) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // 닫는 fence
      blocks.push({ kind: "code", language: fence[2] ?? "", value: body.join("\n") });
      continue;
    }

    // 구분선은 목록 판정보다 먼저예요 — `---` 를 `-` 항목으로 읽으면 안 돼요.
    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        inline: parseInline(heading[2].trim()),
      });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(QUOTE.exec(lines[i])![1]);
        i += 1;
      }
      blocks.push({ kind: "quote", children: parseBlocks(body.join("\n"), depth + 1) });
      continue;
    }

    // 표 — 머리 줄 + 구분 줄이 함께 있어야 표예요. 구분 줄이 없으면 그냥 문단이에요.
    if (line.includes("|") && i + 1 < lines.length) {
      const align = tableAlign(splitTableRow(lines[i + 1]));
      const header = splitTableRow(line);
      if (align && align.length === header.length) {
        const rows: InlineNode[][][] = [];
        i += 2;
        while (i < lines.length && lines[i].includes("|") && lines[i].trim().length > 0) {
          const cells = splitTableRow(lines[i]);
          // 열 수가 어긋난 줄은 버리지 않고 맞춰요 — 행을 지우면 데이터가 조용히 사라져요.
          while (cells.length < header.length) cells.push("");
          rows.push(cells.slice(0, header.length).map(parseInline));
          i += 1;
        }
        blocks.push({
          kind: "table",
          align,
          header: header.map(parseInline),
          rows,
        });
        continue;
      }
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = ordered !== null && bullet === null;
      const base = indentWidth((isOrdered ? ordered! : bullet!)[1]);
      const items: ListItem[] = [];
      let start = isOrdered ? Number(ordered![2]) : 1;
      while (i < lines.length) {
        const current = lines[i];
        if (current.trim().length === 0) break;
        const b = BULLET.exec(current);
        const o = ORDERED.exec(current);
        const match = isOrdered ? (o ?? null) : (b ?? null);
        if (match === null) break;
        const indent = indentWidth(match[1]);
        if (indent < base) break;
        if (indent > base) {
          // 더 들여쓴 줄은 마지막 항목의 «자식» 이에요. 그 블록만 모아 재귀로 파싱해요.
          const nested: string[] = [];
          while (i < lines.length) {
            const inner = lines[i];
            const ib = BULLET.exec(inner);
            const io = ORDERED.exec(inner);
            const innerIndent = ib ? indentWidth(ib[1]) : io ? indentWidth(io[1]) : -1;
            if (innerIndent <= base) break;
            nested.push(inner.slice(base + 1));
            i += 1;
          }
          const target = items[items.length - 1];
          if (target) target.children.push(...parseBlocks(nested.join("\n"), depth + 1));
          continue;
        }
        items.push({ inline: parseInline(match[3].trim()), children: [] });
        i += 1;
      }
      if (items.length === 0) {
        // 방어 — 무한 루프를 만들지 않아요.
        blocks.push({ kind: "paragraph", inline: parseInline(line.trim()) });
        i += 1;
        continue;
      }
      if (!isOrdered) start = 1;
      blocks.push({ kind: "list", ordered: isOrdered, start, items });
      continue;
    }

    // 문단 — 빈 줄이나 다른 블록이 시작될 때까지 모아요.
    const paragraph: string[] = [];
    while (i < lines.length) {
      const current = lines[i];
      if (current.trim().length === 0) break;
      if (
        HEADING.test(current) || RULE.test(current) || FENCE.test(current)
        || QUOTE.test(current) || BULLET.test(current) || ORDERED.test(current)
      ) break;
      if (
        current.includes("|") && i + 1 < lines.length
        && tableAlign(splitTableRow(lines[i + 1])) !== null
      ) break;
      paragraph.push(current.trim());
      i += 1;
    }
    if (paragraph.length === 0) { i += 1; continue; }
    blocks.push({ kind: "paragraph", inline: parseInline(paragraph.join("\n")) });
  }

  return blocks;
}

/**
 * 마크다운 «같은» 문자열인지. 표·목록·제목·코드·강조 중 하나라도 보이면 참이에요.
 *
 * 왜 필요한가: 평문 답변에 렌더러를 통과시키면 `a * b` 처럼 우연히 강조로 읽힐 문장이 생겨요.
 * 이 판정이 거짓이면 화면은 원문을 `pre-wrap` 으로 그대로 보여줘요.
 */
export function looksLikeMarkdown(source: string): boolean {
  source = markdownPreview(source).text;
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (HEADING.test(line)) return true;
    if (FENCE.test(line)) return true;
    if (BULLET.test(line) && !RULE.test(line)) return true;
    if (ORDERED.test(line)) return true;
    if (QUOTE.test(line)) return true;
    if (
      line.includes("|") && i + 1 < lines.length
      && tableAlign(splitTableRow(lines[i + 1])) !== null
    ) return true;
  }
  return /\*\*[^\s*][^*]*\*\*|`[^`\n]+`/.test(source);
}
