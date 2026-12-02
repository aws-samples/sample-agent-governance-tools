"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { AuthControls } from "@/components/AuthControls";
import { LocaleSwitcher } from "@/components/LocaleSwitcher";
import { Icon } from "@/components/ui/icon";

// 상단바: 로고 + 통합 검색창 + 사용자.
// 검색은 "통합" — 입력 후 제출하면 /catalog/browse?q= 로 이동해 둘러보기 그리드를 필터해요.
// useSearchParams 를 쓰므로 layout 에서 <Suspense> 로 감싸 prerender 시 빌드 에러를 막아요.
export function TopBar() {
  const router = useRouter();
  const params = useSearchParams();
  const t = useTranslations("common");
  const [q, setQ] = useState(params.get("q") ?? "");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const query = q.trim();
    router.push(query ? `/catalog/browse?q=${encodeURIComponent(query)}` : "/catalog/browse");
  }

  return (
    <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-card px-3 py-2.5 pl-14 sm:gap-4 sm:px-5 lg:pl-5">
      <Link href="/catalog/browse" className="text-lg font-extrabold tracking-tight">
        Agora
      </Link>

      {/* 통합 검색창 */}
      <form onSubmit={submit} className="flex min-w-0 max-w-[440px] flex-1 items-center sm:ml-2.5">
        <div className="flex h-9 w-full items-center gap-2 rounded-lg border border-input bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring">
          <Icon name="search" size={15} className="text-muted-foreground" />
          <input
            id="agora-search"
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("search.placeholder")}
            className="min-w-0 w-full bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      </form>

      <div className="ml-auto flex min-w-0 items-center gap-2">
        <LocaleSwitcher />
        <AuthControls />
      </div>
    </header>
  );
}
