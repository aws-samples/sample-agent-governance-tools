"use client";

/**
 * 마크다운 렌더러 — `lib/markdown.ts` 가 만든 토큰 트리를 **React 원소로만** 그려요 (MO-51).
 *
 * ⚠️ `dangerouslySetInnerHTML` 을 쓰지 않아요. 여기 오는 문자열은 agent 응답이고 그 안에 MCP 도구가
 * 돌려준 값도 섞여요 — 우리가 소유하지 않은 텍스트예요. 파서가 HTML 을 아예 인식하지 않고 이
 * 렌더러가 원소를 직접 만들기 때문에, 태그 문자열은 그냥 «글자» 로 남아요. 이 규율을 지우면
 * sanitizer 를 신뢰해야 하는 구조로 바뀌어요.
 *
 * 링크는 목적지를 확인한 뒤 새 창으로 열어요. 애플리케이션 토큰·referrer는 추가하지 않아요.
 */

import type { BlockNode, CellAlign, InlineNode } from "@/lib/markdown";
import { looksLikeMarkdown, markdownPreview, parseMarkdown } from "@/lib/markdown";
import { openUntrustedLink } from "@/lib/markdown-link";
import { cn } from "@/lib/ui";
import { useTranslations } from "next-intl";
import { useConfirm } from "./confirm-dialog";

const ALIGN_CLASS: Record<CellAlign, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

function UntrustedLink({ href, children }: { href: string; children: React.ReactNode }) {
  const t = useTranslations("playground");
  const { confirm, dialog } = useConfirm();
  return <>
    <button type="button" role="link" title={href}
      className="text-left underline decoration-1 underline-offset-2"
      onClick={() => void openUntrustedLink(href,
        destination => confirm({
          title: t("outputSafety.openLinkTitle"),
          description: `${t("outputSafety.openLinkDescription")}\n\n${destination}`,
          confirmLabel: t("outputSafety.openLinkConfirm"),
        }),
        (destination, target, features) => window.open(destination, target, features),
      )}>
      {children}<span aria-hidden="true"> ↗</span>
    </button>
    {dialog}
  </>;
}

function Inline({ nodes }: { nodes: InlineNode[] }) {
  return (
    <>
      {nodes.map((node, i) => {
        switch (node.kind) {
          case "text":
            return <span key={i}>{node.value}</span>;
          case "break":
            return <br key={i} />;
          case "code":
            return (
              <code
                key={i}
                className="rounded bg-black/5 px-1 py-0.5 font-mono text-[0.92em]"
              >
                {node.value}
              </code>
            );
          case "strong":
            return <strong key={i} className="font-semibold"><Inline nodes={node.children} /></strong>;
          case "em":
            return <em key={i}><Inline nodes={node.children} /></em>;
          case "del":
            return <del key={i} className="opacity-70"><Inline nodes={node.children} /></del>;
          case "link":
            return (
              <UntrustedLink
                key={i}
                href={node.href}
              >
                <Inline nodes={node.children} />
              </UntrustedLink>
            );
        }
      })}
    </>
  );
}

function Blocks({ nodes }: { nodes: BlockNode[] }) {
  return (
    <>
      {nodes.map((node, i) => {
        switch (node.kind) {
          case "heading": {
            const size = node.level <= 2
              ? "text-[15px]"
              : node.level === 3
                ? "text-[14px]"
                : "text-[13px]";
            return (
              <p key={i} className={cn("font-bold leading-snug", size)}>
                <Inline nodes={node.inline} />
              </p>
            );
          }
          case "paragraph":
            return (
              <p key={i} className="leading-relaxed">
                <Inline nodes={node.inline} />
              </p>
            );
          case "code":
            return (
              <pre
                key={i}
                className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-2.5 text-[11.5px] leading-relaxed text-slate-100"
              >
                <code>{node.value}</code>
              </pre>
            );
          case "rule":
            return <hr key={i} className="border-border" />;
          case "quote":
            return (
              <blockquote
                key={i}
                className="space-y-1.5 border-l-2 border-border pl-3 opacity-90"
              >
                <Blocks nodes={node.children} />
              </blockquote>
            );
          case "list":
            return node.ordered ? (
              <ol key={i} start={node.start} className="list-decimal space-y-1 pl-5">
                {node.items.map((item, k) => (
                  <li key={k} className="leading-relaxed">
                    <Inline nodes={item.inline} />
                    {item.children.length > 0 && (
                      <div className="mt-1 space-y-1"><Blocks nodes={item.children} /></div>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={i} className="list-disc space-y-1 pl-5">
                {node.items.map((item, k) => (
                  <li key={k} className="leading-relaxed">
                    <Inline nodes={item.inline} />
                    {item.children.length > 0 && (
                      <div className="mt-1 space-y-1"><Blocks nodes={item.children} /></div>
                    )}
                  </li>
                ))}
              </ul>
            );
          case "table":
            return (
              // 표는 말풍선보다 넓을 수 있어요 — 잘라내지 않고 «가로 스크롤» 로 둬요.
              // 잘라내면 데이터가 조용히 사라지고, 줄바꿈으로 흘리면 행이 뒤섞여요.
              <div key={i} className="-mx-1 overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr>
                      {node.header.map((cell, c) => (
                        <th
                          key={c}
                          className={cn(
                            "whitespace-nowrap border border-border bg-black/[0.04] px-2 py-1 font-semibold",
                            ALIGN_CLASS[node.align[c] ?? "left"],
                          )}
                        >
                          <Inline nodes={cell} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {node.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td
                            key={c}
                            className={cn(
                              "border border-border px-2 py-1 align-top",
                              ALIGN_CLASS[node.align[c] ?? "left"],
                            )}
                          >
                            <Inline nodes={cell} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </>
  );
}

/**
 * 마크다운으로 보이면 그리고, 아니면 **원문을 그대로** 보여줘요.
 *
 * 평문에 렌더러를 통과시키면 `a * b` 처럼 우연히 강조로 읽히는 문장이 생겨요. 판정은
 * `looksLikeMarkdown` 이 하고, 거짓이면 `pre-wrap` 으로 원문을 남겨요 — 이게 「못 읽은 걸 그럴싸하게
 * 그리지 않는다」의 자리예요.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const t = useTranslations("playground");
  const preview = markdownPreview(text);
  if (!preview.truncated && !looksLikeMarkdown(preview.text)) {
    return <span className={cn("whitespace-pre-wrap", className)}>{preview.text}</span>;
  }
  return (
    <div className={cn("space-y-2 text-left", className)}>
      {looksLikeMarkdown(preview.text)
        ? <Blocks nodes={parseMarkdown(preview.text)} />
        : <span className="whitespace-pre-wrap">{preview.text}</span>}
      {preview.truncated && <p role="status" className="text-xs text-muted-foreground">{t("outputSafety.truncated")}</p>}
    </div>
  );
}
