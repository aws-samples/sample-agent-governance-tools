import { useTranslations } from "next-intl";
import {
  conversationManagerLabel,
  type ConversationManagerObservation,
} from "@/lib/conversationManager";
import { unobservedLabel } from "@/lib/playground/runConfig";

export function ConversationManagerStatus({
  manager,
  compact = false,
}: {
  manager: ConversationManagerObservation | null;
  compact?: boolean;
}) {
  // "use client" 지시자가 없지만 클라이언트 컴포넌트만 이걸 그려요(`RunConfigPanel`,
  // 자산 상세 페이지) — 그래서 `useTranslations` 를 쓸 수 있어요.
  const t = useTranslations("playground");
  // 부재가 아니라 미관측이에요 — 「없음」으로 접지 않아요(ADR-0037 §4). 문구는
  // `lib/playground/runConfig.ts` 의 `UNOBSERVED_LABEL_KEY` 와 같은 말로 맞춰요(같은 키를 읽어요).
  if (manager === null) {
    return (
      <span className="text-xs text-slate-400">
        {unobservedLabel(t)}
      </span>
    );
  }
  return (
    <span className={compact ? "text-xs text-slate-600" : "text-sm text-slate-700"}>
      {conversationManagerLabel(t, manager)}
    </span>
  );
}
