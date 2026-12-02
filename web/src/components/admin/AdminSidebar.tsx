"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { ADMIN_NAV, ADMIN_BASE, type AdminNavItem } from "@/lib/adminNav";
import { Icon } from "@/components/ui/icon";
import { LocaleSwitcher } from "@/components/LocaleSwitcher";
import { cn } from "@/lib/ui";

// 관리자 콘솔 전용 사이드바 (반응형).
// - 데스크톱(lg+): 좌측 고정 사이드바 212px.
// - 모바일/태블릿(<lg): 상단 바 + 햄버거 → 슬라이드 드로어.
// 일반 포탈 Sidebar 와 달리 상단바가 없고, 메뉴는 텍스트+인라인 SVG 아이콘만 써요.
export function AdminSidebar() {
  const pathname = usePathname() || "/";
  const t = useTranslations("admin");
  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    <>
      {/* 모바일 상단 바 (<lg 에서만) */}
      <div className="flex items-center gap-3 border-b border-border bg-[#fcfdfe] px-4 py-3 lg:hidden">
        <button
          onClick={() => setDrawerOpen(true)}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent"
          aria-label={t("sidebar.openMenu")}
        >
          <Icon name="menu" size={20} />
        </button>
        <Link href={ADMIN_BASE} className="text-[15px] font-extrabold tracking-tight">
          {t("sidebar.title")}
        </Link>
      </div>

      {/* 데스크톱 고정 사이드바 (lg+) */}
      <div className="hidden lg:block">
        <SidebarNav pathname={pathname} />
      </div>

      {/* 모바일 드로어 (<lg) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" onClick={() => setDrawerOpen(false)}>
          <div className="absolute inset-0 bg-black/40" />
          <div
            className="absolute left-0 top-0 h-full"
            onClick={(e) => e.stopPropagation()}
          >
            <SidebarNav pathname={pathname} onNavigate={() => setDrawerOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

// 사이드바 본체 — 데스크톱 고정·모바일 드로어 양쪽에서 재사용.
function SidebarNav({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
}) {
  const t = useTranslations("admin");

  return (
    <nav className="flex h-full w-[212px] shrink-0 flex-col overflow-y-auto border-r border-border bg-[#fcfdfe] p-3.5">
      <div className="mb-1 px-2.5 pt-1">
        <Link
          href={ADMIN_BASE}
          onClick={onNavigate}
          className="text-base font-extrabold tracking-tight"
        >
          {t("sidebar.title")}
        </Link>
        <div className="mt-0.5 text-[11px] text-muted-foreground">Agora Admin</div>
      </div>

      {ADMIN_NAV.map((section) => (
        <div key={section.key}>
          <p className="mb-1.5 mt-4 px-1.5 text-[10px] font-bold uppercase tracking-[0.06em] text-slate-400">
            {t(section.labelKey)}
          </p>
          {section.items.map((item) => (
            <NavLink
              key={item.href}
              item={item}
              pathname={pathname}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ))}

      <SidebarFooter />
    </nav>
  );
}

// 사이드바 항목 하나. 활성 판정은 base(콘솔 홈)만 정확 일치, 나머지는 prefix 예요.
// base 를 prefix 로 보면 /admin 홈이 모든 하위 경로에서 활성으로 오탐돼요.
// /admin/queue/[id] 는 queue 항목의 prefix 에 걸려서 별도 처리가 필요 없어요.
function NavLink({
  item,
  pathname,
  onNavigate,
}: {
  item: AdminNavItem;
  pathname: string;
  onNavigate?: () => void;
}) {
  const t = useTranslations("admin");
  const matchingHref = ADMIN_NAV
    .flatMap((section) => section.items)
    .map((candidate) => candidate.href)
    .filter((href) =>
      href === ADMIN_BASE
        ? pathname === ADMIN_BASE
        : pathname === href || pathname.startsWith(href + "/")
    )
    .sort((left, right) => right.length - left.length)[0];
  const active = matchingHref === item.href;

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "mb-0.5 flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]",
        active
          ? "bg-[#e0edff] font-semibold text-blue-800"
          : "text-muted-foreground hover:bg-accent",
      )}
    >
      <Icon name={item.icon} size={16} className="opacity-80" />
      <span className="min-w-0 truncate">{t(item.labelKey)}</span>
      {/* 「Coming soon」 — 화면은 열리지만 지금 끝까지 쓸 수 없다는 공시예요(adminNav 의
          `comingSoon` 주석에 근거). 링크를 죽이지 않아요: 화면 안에 왜 못 쓰는지가 있어요. */}
      {item.comingSoon && (
        <span className="ml-auto shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500">
          {t("sidebar.comingSoon")}
        </span>
      )}
      {item.pending && (
        <span
          title={t("sidebar.pendingBackend")}
          aria-label={t("sidebar.pendingBackend")}
          className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
        />
      )}
    </Link>
  );
}

// 사이드바 하단 — 표시 언어 전환.
function SidebarFooter() {
  return (
    <div className="mt-auto border-t border-border px-2.5 py-3">
      {/* 관리자 콘솔에는 상단바(TopBar)가 없어서 언어 전환이 여기 있어야 해요 — 없으면 콘솔에
          들어온 사람은 언어를 바꿀 방법이 없어요. */}
      <LocaleSwitcher />
    </div>
  );
}
