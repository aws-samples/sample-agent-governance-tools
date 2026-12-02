"use client";

import Link from "next/link";
import useSWR from "swr";
import { useFormatter, useTranslations } from "next-intl";
import { ADMIN_NAV, type AdminNavItem } from "@/lib/adminNav";
import {
  getAdminAuthorizationSummary,
  getAdminCatalogSummary,
} from "@/lib/api/adminConsole";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { AssetStatusChart } from "./AssetStatusChart";

const SUMMARY_OPTIONS = {
  shouldRetryOnError: false,
  revalidateOnFocus: true,
  focusThrottleInterval: 60_000,
  dedupingInterval: 30_000,
  refreshInterval: 0,
};

export function ConsoleHomeClient() {
  const t = useTranslations("admin");
  const catalog = useSWR(
    "/api/admin/catalog-summary",
    getAdminCatalogSummary,
    SUMMARY_OPTIONS,
  );
  const authorization = useSWR(
    "/api/admin/authorization-requests/summary",
    getAdminAuthorizationSummary,
    SUMMARY_OPTIONS,
  );

  return (
    <div className="min-w-0">
      <div className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight">{t("home.title")}</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          {t("home.subtitle")}
        </p>
      </div>

      <section aria-labelledby="console-summary-title" className="mb-6">
        <h2 id="console-summary-title" className="mb-3 text-base font-semibold">
          {t("home.nowSection")}
        </h2>
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <SummaryCard
            id="pending-review-title"
            label={t("home.card.pendingReview.label")}
            href="/admin/queue"
            count={catalog.data?.pending_review}
            observedAt={catalog.data?.observed_at}
            error={Boolean(catalog.error)}
            refreshing={catalog.isValidating}
            onRefresh={() => void catalog.mutate()}
            hint={t("home.card.pendingReview.hint")}
            emptyHint={t("home.card.pendingReview.empty")}
            errorHint={t("home.catalogError")}
            action={t("home.card.pendingReview.action")}
            icon="inbox"
          />
          <SummaryCard
            id="tool-authorization-title"
            label={t("home.card.toolAuthorization.label")}
            href="/admin/tool-authorization"
            count={authorization.data?.pending}
            observedAt={authorization.data?.observed_at}
            error={Boolean(authorization.error)}
            refreshing={authorization.isValidating}
            onRefresh={() => void authorization.mutate()}
            hint={t("home.card.toolAuthorization.hint")}
            emptyHint={t("home.card.toolAuthorization.empty")}
            errorHint={t("home.authorizationError")}
            action={t("home.card.toolAuthorization.action")}
            icon="shield"
          />
        </div>
      </section>

      <section
        aria-labelledby="asset-status-title"
        aria-busy={catalog.isValidating}
        className="mb-9 min-w-0 rounded-xl border border-border bg-card p-4 sm:p-6"
      >
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="asset-status-title" className="text-base font-semibold">
              {t("home.assets.title")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t("home.assets.description")}
            </p>
          </div>
          <RefreshButton
            label={t("home.assets.title")}
            error={Boolean(catalog.error)}
            refreshing={catalog.isValidating}
            onRefresh={() => void catalog.mutate()}
          />
        </div>
        {catalog.error ? (
          <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-700">
            {t("home.catalogError")}
          </p>
        ) : catalog.data ? (
          <>
            {catalog.data.unresolved_requests > 0 && (
              <p role="status" className="mb-4 rounded-lg bg-amber-50 p-4 text-sm text-amber-900">
                {t("home.assets.unresolved", { count: catalog.data.unresolved_requests })}
              </p>
            )}
            <AssetStatusChart rows={catalog.data.asset_status} />
            <div className="mt-5 border-t border-border pt-3">
              <ObservationTime value={catalog.data.observed_at} />
            </div>
          </>
        ) : (
          <LoadingState />
        )}
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {t("home.snapshotNote")}
        </p>
      </section>

      <section aria-labelledby="console-nav-title">
        <h2 id="console-nav-title" className="mb-3 text-base font-semibold">
          {t("home.allScreens")}
        </h2>
        <div className="grid min-w-0 gap-5 lg:grid-cols-3">
          {ADMIN_NAV.map((section) => (
            <div
              key={section.key}
              className="min-w-0 rounded-xl border border-border bg-card p-4"
            >
              <p className="mb-2.5 text-[10px] font-bold uppercase tracking-[0.06em] text-slate-400">
                {t(section.labelKey)}
              </p>
              <div className="space-y-0.5">
                {section.items.map((item) => (
                  <NavCardLink key={item.href} item={item} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function SummaryCard({
  id,
  label,
  count,
  hint,
  emptyHint,
  errorHint,
  href,
  action,
  icon,
  observedAt,
  error,
  refreshing,
  onRefresh,
}: {
  id: string;
  label: string;
  count?: number;
  hint: string;
  emptyHint: string;
  errorHint: string;
  href: string;
  action: string;
  icon: string;
  observedAt?: string;
  error: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations("admin");
  const format = useFormatter();
  return (
    <article
      aria-labelledby={id}
      aria-busy={refreshing}
      className="flex min-w-0 flex-col rounded-xl border border-border bg-card p-5 sm:p-6"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 id={id} className="text-sm font-semibold">{label}</h3>
        <span aria-hidden="true" className="rounded-lg bg-primary/10 p-2 text-primary">
          <Icon name={icon} size={18} />
        </span>
      </div>
      <div className="my-4 flex-1" aria-live="polite">
        {error ? (
          <div role="alert">
            <p className="text-xl font-semibold text-red-700">{t("home.unavailable")}</p>
            <p className="mt-2 text-xs leading-relaxed text-red-700">{errorHint}</p>
          </div>
        ) : count === undefined ? (
          <LoadingState />
        ) : (
          <>
            <p className="break-words text-4xl font-bold tracking-tight tabular-nums [overflow-wrap:anywhere]">
              {format.number(count)}
            </p>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {count === 0 ? emptyHint : hint}
            </p>
          </>
        )}
      </div>
      {!error && observedAt && <ObservationTime value={observedAt} />}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <Link
          href={href}
          className="rounded text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {action} <span aria-hidden="true">→</span>
        </Link>
        <RefreshButton
          label={label}
          error={error}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />
      </div>
    </article>
  );
}

function LoadingState() {
  const t = useTranslations("admin");
  return (
    <div role="status" className="py-3">
      <div aria-hidden="true" className="mb-3 h-7 w-24 rounded bg-muted motion-safe:animate-pulse" />
      <p className="text-xs text-muted-foreground">{t("home.loading")}</p>
    </div>
  );
}

function ObservationTime({ value }: { value: string }) {
  const t = useTranslations("admin");
  const format = useFormatter();
  return (
    <p className="text-[11px] leading-relaxed text-muted-foreground">
      {t("home.observedAt")}{" "}
      <time dateTime={value}>
        {format.dateTime(new Date(value), {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Asia/Seoul",
          timeZoneName: "short",
        })}
      </time>
    </p>
  );
}

function RefreshButton({
  label,
  error,
  refreshing,
  onRefresh,
}: {
  label: string;
  error: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations("admin");
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={refreshing}
      aria-label={t(error ? "home.retryLabel" : "home.refreshLabel", { section: label })}
      onClick={onRefresh}
    >
      {t(refreshing ? "home.refreshing" : error ? "home.retry" : "home.refresh")}
    </Button>
  );
}

function NavCardLink({ item }: { item: AdminNavItem }) {
  const t = useTranslations("admin");
  return (
    <Link
      href={item.href}
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Icon name={item.icon} size={15} className="opacity-80" />
      <span className="min-w-0 truncate">{t(item.labelKey)}</span>
      {item.comingSoon && (
        <span className="ml-auto shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500">
          {t("home.comingSoonBadge")}
        </span>
      )}
      {item.pending && (
        <span className="ml-auto shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-700">
          {t("home.pendingBadge")}
        </span>
      )}
    </Link>
  );
}
