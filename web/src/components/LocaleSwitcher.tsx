"use client";

import { useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";

import { setLocale } from "@/i18n/actions";
import { LOCALES, LOCALE_LABELS, type Locale } from "@/i18n/config";

/**
 * 언어 전환. 상단바와 admin 사이드바 양쪽에 놓여요.
 *
 * 언어 «이름» 은 번역하지 않아요 — 「English」 를 한국어 화면에서 「영어」 로 쓰면, 지금 화면을
 * 못 읽는 사람이 자기 언어를 찾을 수 없어요. 그래서 각 언어를 그 언어로 적어요(endonym).
 * 대신 스크린리더용 라벨은 번역해요.
 */
export function LocaleSwitcher({ className }: { className?: string }) {
  const locale = useLocale() as Locale;
  const router = useRouter();
  const t = useTranslations("common");
  const [pending, startTransition] = useTransition();

  function pick(next: Locale) {
    if (next === locale || pending) return;
    startTransition(async () => {
      await setLocale(next);
      // 쿠키를 새긴 뒤 RSC 트리를 다시 받아요. 이게 없으면 클라이언트 캐시에 남은
      // 옛 언어 페이로드가 계속 보여요.
      router.refresh();
    });
  }

  return (
    <div
      className={`flex h-8 shrink-0 items-center rounded-lg border border-input bg-card p-0.5 ${className ?? ""}`}
      role="group"
      aria-label={t("localeSwitcherLabel")}
    >
      {LOCALES.map((option) => {
        const active = option === locale;
        return (
          <button
            key={option}
            type="button"
            onClick={() => pick(option)}
            disabled={pending}
            aria-current={active ? "true" : undefined}
            className={`h-7 rounded-md px-2 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 ${
              active
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            {LOCALE_LABELS[option]}
          </button>
        );
      })}
    </div>
  );
}
