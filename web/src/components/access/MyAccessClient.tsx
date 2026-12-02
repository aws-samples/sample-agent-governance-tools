"use client";

import useSWR from "swr";
import { useTranslations, useLocale } from "next-intl";
import { AssetPoliciesPanel } from "@/components/access/AssetPoliciesPanel";
import { Badge } from "@/components/ui/badge";
import {
  listAvailableAccessConnections,
  listMyAccessGrants,
  type AccessGrant,
} from "@/lib/api";
import { cn } from "@/lib/ui";

export function MyAccessClient() {
  const t = useTranslations("authorization");
  const {
    data: grants,
    error: grantsError,
    isLoading: grantsLoading,
  } = useSWR("me/access-grants", listMyAccessGrants);
  const { data: connections } = useSWR(
    "access/connections",
    listAvailableAccessConnections,
  );
  const connectionNames = new Map(
    connections?.map((item) => [item.connection_id, item.name]) ?? [],
  );

  return (
    <div className="mx-auto max-w-6xl space-y-9">
      <div>
        <h1 className="text-2xl font-bold">{t("myAccess.title")}</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          {t("myAccess.description")}
        </p>
      </div>

      <section aria-labelledby="my-grants-title">
        <div className="mb-4">
          <h2 id="my-grants-title" className="text-base font-semibold">
            {t("myAccess.grantsTitle")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("myAccess.grantsNote")}
          </p>
        </div>

        {grantsLoading ? (
          <LoadingRows label={t("myAccess.loading")} />
        ) : grantsError ? (
          <LoadError message={t("myAccess.loadError")} />
        ) : grants?.length === 0 ? (
          <EmptyState
            title={t("myAccess.emptyTitle")}
            description={t("myAccess.emptyDescription")}
          />
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {grants?.map((grant) => (
              <GrantRow
                key={grant.grant_id}
                grant={grant}
                connectionName={
                  connectionNames.get(grant.connection_id) ?? grant.connection_id
                }
                noExpiryLabel={t("myAccess.noExpiry")}
              />
            ))}
          </div>
        )}
      </section>

      <section className="border-t border-border pt-8" aria-labelledby="asset-policy-title">
        {/* `mode` prop 을 없앴어요 (IH-162 · ADR-0112) — 저장소 전체에서 항상 `"owner"` 였고,
            PENDING/APPROVED 를 가르는 실제 판별자는 서버의 `principal.is_admin` 이에요. */}
        <AssetPoliciesPanel />
      </section>
    </div>
  );
}

function GrantRow({
  grant,
  connectionName,
  noExpiryLabel,
}: {
  grant: AccessGrant;
  connectionName: string;
  noExpiryLabel: string;
}) {
  const locale = useLocale();
  return (
    <div className="grid min-w-0 gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] md:items-center">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-all text-sm font-semibold">{connectionName}</span>
          <StatusBadge status={effectiveGrantStatus(grant)} />
        </div>
        <p className="mt-1 break-all text-xs text-muted-foreground">
          {grant.connection_id}
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {grant.capabilities.map((capability) => (
          <Badge
            key={capability}
            variant="outline"
            className="max-w-full break-all"
          >
            {capability}
          </Badge>
        ))}
      </div>
      <span className="text-xs text-muted-foreground md:text-right">
        {grant.expires_at ? formatEpoch(locale, grant.expires_at) : noExpiryLabel}
      </span>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const normalized = status.toUpperCase();
  const style =
    normalized === "ACTIVE"
      ? "bg-emerald-100 text-emerald-700"
      : normalized === "REVOKED" || normalized === "EXPIRED"
        ? "bg-red-100 text-red-700"
        : "bg-slate-100 text-slate-600";
  return (
    <Badge variant="type" className={cn("shrink-0", style)}>
      {status}
    </Badge>
  );
}

function LoadingRows({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-2">
      {Array.from({ length: 2 }).map((_, index) => (
        <div key={index} className="h-16 animate-pulse rounded-lg bg-muted/60" />
      ))}
    </div>
  );
}

function LoadError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700"
    >
      {message}
    </div>
  );
}

function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-9 text-center">
      <div className="text-sm font-medium">{title}</div>
      <p className="mx-auto mt-1 max-w-xl text-sm text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

// 시각 «표기» 는 로케일을 따라가요 — `ko-KR` 로 고정하면 영어 화면에 「오전」이 새요.
// 타임존은 계속 `Asia/Seoul` 이에요(감사 추적이 저장소 전체에서 KST 기준).
function formatEpoch(locale: string, value: number): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value * 1000));
}

function effectiveGrantStatus(grant: AccessGrant): string {
  if (
    grant.status === "ACTIVE" &&
    grant.expires_at &&
    grant.expires_at <= Math.floor(Date.now() / 1000)
  ) {
    return "EXPIRED";
  }
  return grant.status;
}
