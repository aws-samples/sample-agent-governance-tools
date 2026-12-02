"use client";

import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";

/** Locks the whole application while the ZIP request is in flight. */
export function DownloadProgressOverlay() {
  const t = useTranslations("initializr");
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const hintId = useId();

  useLayoutEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    const previousInert = new Map<HTMLElement, boolean>();
    const lockBackground = () => {
      for (const node of document.body.children) {
        if (node instanceof HTMLElement && node !== root.current && !previousInert.has(node)) {
          previousInert.set(node, node.inert);
          node.inert = true;
        }
      }
    };
    lockBackground();
    const observer = new MutationObserver(lockBackground);
    observer.observe(document.body, { childList: true });
    document.body.style.overflow = "hidden";
    root.current?.focus();
    const blockKeys = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    document.addEventListener("keydown", blockKeys, true);
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", blockKeys, true);
      window.removeEventListener("beforeunload", warnBeforeLeaving);
      document.body.style.overflow = previousOverflow;
      for (const [node, value] of previousInert) node.inert = value;
      queueMicrotask(() => {
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
      });
    };
  }, []);

  return createPortal(
    <div
      ref={root}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-busy="true"
      aria-labelledby={titleId}
      aria-describedby={hintId}
      className="fixed inset-0 z-[1000] flex cursor-wait items-center justify-center bg-slate-900/60 p-6 outline-none"
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center text-card-foreground shadow-xl">
        <p id={titleId} role="status" aria-live="polite" className="font-semibold">
          {t("download.progressTitle")}
        </p>
        <p id={hintId} className="mt-2 text-sm text-muted-foreground">
          {t("download.progressHint")}
        </p>
        <div role="progressbar" aria-label={t("download.progressTitle")}
          className="mt-5 h-2 overflow-hidden rounded-full bg-slate-200">
          <div className="initializr-download-progress h-full w-1/3 rounded-full bg-primary" />
        </div>
      </div>
      <style>{`
        @keyframes initializr-download-progress {
          from { transform: translateX(-100%); }
          to { transform: translateX(300%); }
        }
        .initializr-download-progress { animation: initializr-download-progress 1.4s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .initializr-download-progress { animation: none; transform: translateX(100%); }
        }
      `}</style>
    </div>,
    document.body,
  );
}
