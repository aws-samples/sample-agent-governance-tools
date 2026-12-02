"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";
import {
  getGovInventory,
  type Inventory,
  type InventoryAsset,
} from "@/lib/api";
import { ADMIN_QUEUE } from "@/lib/adminNav";
import { registryStatusLabel } from "@/lib/governance";
import { ownerLabel } from "@/lib/principalLabel";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/ui";
import {
  PendingSourceEmpty,
} from "./MeasurementBadge";

// 자산 유형 필터. "갭"은 미스캔이거나 중복 high인 자산 — 관리자가 먼저 봐야 하는 축이에요.
type TypeFilter = "all" | "Agent" | "MCP" | "Agent Skills" | "gap";

// 테이블 정렬 가능한 컬럼.
type SortKey =
  | "name" | "asset_type" | "owner_team" | "model" | "version"
  | "status" | "overlap" | "authorization_enforcement";

// 위험도 정렬 순위 — 문자열 정렬로는 high가 low보다 뒤로 가서 의미가 없어요.
const BAND_ORDER: Record<string, number> = { high: 3, medium: 2, low: 1, none: 0 };

const TYPE_FILTERS: TypeFilter[] = ["all", "Agent", "MCP", "Agent Skills", "gap"];

export function InventoryClient() {
  const locale = useLocale();
  const t = useTranslations("adminInventory");
  const tGov = useTranslations("governance");
  const { data, error, isLoading, mutate, isValidating } = useSWR<Inventory>(
    "gov/inventory",
    getGovInventory,
    { revalidateOnFocus: true, refreshInterval: 60_000 },
  );
  const [filter, setFilter] = useState<TypeFilter>("all");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({
    key: "name", asc: true,
  });

  const rows = useMemo(() => {
    const assets = data?.assets ?? [];
    const filtered = assets.filter((a) => {
      if (filter === "all") return true;
      if (filter === "gap") {
        return a.overlap_band === "high"
          // Gateway target 이 없는 자산도 갭이에요 (CA-32).
          || a.gateway_target_state === "provisioning"
          || ["log_only", "unmanaged", "unknown"].includes(
            a.authorization_enforcement,
          );
      }
      return a.asset_type === filter;
    });
    return [...filtered].sort((a, b) => {
      const r = compare(a, b, sort.key, locale);
      return sort.asc ? r : -r;
    });
  }, [data, filter, sort, locale]);

  if (isLoading) {
    return (
      <InventoryShell onRefresh={() => mutate()} refreshing={false}>
        <Skeleton />
      </InventoryShell>
    );
  }
  if (error || !data) {
    return (
      <InventoryShell onRefresh={() => mutate()} refreshing={false}>
        <Card className="p-6 text-sm text-red-700">{t("assets.loadError")}</Card>
      </InventoryShell>
    );
  }

  const { kpi, overlap_candidates: candidates } = data;

  return (
    <InventoryShell onRefresh={() => mutate()} refreshing={isValidating}>
      <div className="space-y-5">
        {/* ── KPI ─────────────────────────────────────────────── */}
        <section className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <Kpi label={t("assets.kpi.total")} value={kpi.total}
               note={typeBreakdown(t, kpi.by_type)} />
          <Kpi label={t("assets.kpi.overlapHigh")} value={kpi.overlap_high} cls="text-red-600"
               note={t("assets.kpi.overlapHighNote")} />
        </section>

        {/* ── 자산 인벤토리 테이블 ─────────────────────────────── */}
        <Card className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
            <div className="text-sm font-semibold">
              {t("assets.table.title")}
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {t("assets.table.hint")}
              </span>
            </div>
            <div className="flex gap-1.5">
              {TYPE_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={cn(
                    "rounded border px-2.5 py-1 text-xs",
                    filter === f
                      ? "border-transparent bg-foreground font-semibold text-background"
                      : "border-border text-muted-foreground hover:bg-muted",
                  )}
                >
                  {f === "all"
                    ? t("assets.filter.all")
                    : f === "gap"
                      ? t("assets.filter.gap")
                      : f}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-muted/60 backdrop-blur">
                <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <Th sort={sort} setSort={setSort} k="name">{t("assets.table.column.name")}</Th>
                  <Th sort={sort} setSort={setSort} k="asset_type">{t("assets.table.column.assetType")}</Th>
                  <Th sort={sort} setSort={setSort} k="owner_team">{t("assets.table.column.ownerTeam")}</Th>
                  <th className="px-4 py-2.5 font-semibold">{t("assets.table.column.ownerUser")}</th>
                  <Th sort={sort} setSort={setSort} k="model">{t("assets.table.column.model")}</Th>
                  <Th sort={sort} setSort={setSort} k="version">{t("assets.table.column.version")}</Th>
                  <Th sort={sort} setSort={setSort} k="status">{t("assets.table.column.status")}</Th>
                  <Th sort={sort} setSort={setSort} k="authorization_enforcement">
                    {t("assets.table.column.authorizationEnforcement")}
                  </Th>
                  <th className="whitespace-nowrap px-4 py-2.5 font-semibold">
                    Gateway target
                  </th>
                  <Th sort={sort} setSort={setSort} k="overlap">{t("assets.table.column.overlap")}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={10}
                        className="px-4 py-8 text-center text-xs text-muted-foreground">
                      {t("assets.table.empty")}
                    </td>
                  </tr>
                ) : (
                  rows.map((a) => (
                    <tr key={a.record_id} className="border-t border-border hover:bg-muted/40">
                      <td className="px-4 py-2.5 font-medium">
                        <Link
                          href={`${ADMIN_QUEUE}/${encodeURIComponent(a.record_id)}`}
                          className="text-blue-700 hover:underline"
                        >
                          {a.name}
                        </Link>
                      </td>
                      <td className="px-4 py-2.5">{a.asset_type || "—"}</td>
                      <td className="px-4 py-2.5">{a.owner_team || <Missing />}</td>
                      <td className="px-4 py-2.5" data-testid="inventory-owner">
                        {ownerLabel(a, locale).primary || (
                          <span className="text-xs text-muted-foreground">
                            {t("assets.cell.ownerUnknown")}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">{a.model || "—"}</td>
                      <td className="px-4 py-2.5 tabular-nums">{a.version || "—"}</td>
                      <td className="px-4 py-2.5">{registryStatusLabel(a.status, tGov)}</td>
                      <td className="px-4 py-2.5"><AuthorizationCell asset={a} /></td>
                      <td className="px-4 py-2.5"><GatewayTargetCell asset={a} /></td>
                      <td className="px-4 py-2.5"><OverlapCell asset={a} /></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t border-border px-5 py-2.5 text-[11px] text-muted-foreground">
            {t("assets.table.footer.shown", { total: kpi.total, shown: rows.length })} ·
            <span className="ml-1 text-slate-300">—</span>{" "}
            {t("assets.table.footer.notMeasuredLegend")} ·
            <span className="ml-1 rounded bg-red-50 px-1 text-red-600">
              {t("assets.cell.missing")}
            </span>{" "}
            {t("assets.table.footer.missingOwnerLegend")}
          </div>
        </Card>

        {/* ── 중복 후보 · 미사용 ───────────────────── */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Panel title={t("assets.panel.overlapCandidates.title")} hint="Overlap Analysis">
            {candidates.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                {t("assets.panel.overlapCandidates.empty")}
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {candidates.slice(0, 8).map((c) => (
                  <li key={`${c.record_id}:${c.candidate_record_id}`} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium">
                          {c.name} ↔ {c.candidate_name || c.candidate_record_id}
                        </div>
                        {c.reasons.length > 0 && (
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {c.reasons.join(" · ")}
                          </div>
                        )}
                      </div>
                      <span className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
                        c.band === "high"
                          ? "bg-red-50 text-red-600"
                          : "bg-amber-50 text-amber-700",
                      )}>
                        {c.score}%
                      </span>
                    </div>
                    <Link
                      href={`${ADMIN_QUEUE}/${encodeURIComponent(c.record_id)}`}
                      className="mt-1 inline-block text-[11px] font-medium text-blue-700 hover:underline"
                    >
                      {t("assets.panel.overlapCandidates.detailLink")}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("assets.panel.unused.title")} hint="lifecycle">
            <PendingSourceEmpty blockedBy={t("assets.panel.unused.blockedBy")} />
          </Panel>

        </section>


      </div>
    </InventoryShell>
  );
}

// 시안엔 일/주/월 기준기간 세그먼트가 있지만 넣지 않아요. 지금 집계에 시간축이 없어서
// (Registry 현재 상태 스냅샷) 눌러도 값이 안 바뀌고, **동작하지 않는 컨트롤은 데이터가
// 갱신됐다고 오해시켜요** — "측정 미구현" 배지로 정직하게 알리는 것과 정반대예요.
function InventoryShell({ children, onRefresh, refreshing }: {
  children: React.ReactNode; onRefresh: () => void; refreshing: boolean;
}) {
  const t = useTranslations("adminInventory");
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("assets.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("assets.subtitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="shrink-0 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
        >
          {refreshing ? t("assets.refreshing") : t("assets.refresh")}
        </button>
      </div>
      {children}
    </div>
  );
}

function Panel({ title, hint, children }: {
  title: string; hint: string; children: React.ReactNode;
}) {
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex items-center justify-between border-b border-border px-5 py-3">
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-[11px] text-muted-foreground">{hint}</div>
      </div>
      {children}
    </Card>
  );
}

function Kpi({ label, value, cls, note }: {
  label: string; value: number; cls?: string; note?: string;
}) {
  return (
    <Card className="p-5">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-4xl font-bold tabular-nums", cls)}>{value}</div>
      {note && <div className="mt-1 text-xs text-muted-foreground">{note}</div>}
    </Card>
  );
}

function Th({ children, k, sort, setSort }: {
  children: React.ReactNode; k: SortKey;
  sort: { key: SortKey; asc: boolean };
  setSort: (s: { key: SortKey; asc: boolean }) => void;
}) {
  const on = sort.key === k;
  return (
    <th className="whitespace-nowrap px-4 py-2.5 font-semibold">
      <button
        type="button"
        className={cn("inline-flex items-center gap-1 hover:text-foreground", on && "text-foreground")}
        onClick={() => setSort({ key: k, asc: on ? !sort.asc : true })}
      >
        {children}
        <span className={cn("text-[9px]", on ? "opacity-100" : "opacity-35")}>
          {on && !sort.asc ? "▼" : "▲"}
        </span>
      </button>
    </th>
  );
}

// 소유 정보 누락은 진짜 risk예요(측정 미구현과 달라요) — 등록 시 받았어야 하는 값이니까요.
function Missing() {
  const t = useTranslations("adminInventory");
  return (
    <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-600">
      {t("assets.cell.missing")}
    </span>
  );
}

function AuthorizationCell({ asset }: { asset: InventoryAsset }) {
  const t = useTranslations("adminInventory");
  const state = asset.authorization_enforcement;
  if (state === "not_applicable") {
    return <span className="text-xs text-slate-400">{t("assets.cell.notApplicable")}</span>;
  }
  // 배열의 첫 칸은 «메시지 키» 예요 — 「미관측」과 「미관리」가 번역 뒤에도 서로 다른 상태로
  // 남아야 해서, 라벨을 여기서 문자열로 굳히지 않고 렌더 지점에서 풀어요.
  const fallback = ["assets.cell.authorization.unknown", "bg-slate-100 text-slate-600"];
  const presentation = {
    enforcing: ["assets.cell.authorization.enforcing", "bg-emerald-50 text-emerald-700"],
    log_only: ["assets.cell.authorization.logOnly", "bg-amber-50 text-amber-800"],
    unmanaged: ["assets.cell.authorization.unmanaged", "bg-red-50 text-red-700"],
    unknown: fallback,
  }[state] ?? fallback;
  return (
    <span
      className={cn("whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-semibold", presentation[1])}
      title={t("assets.cell.authorization.sourceTitle", {
        source: asset.authorization_enforcement_source,
      })}
    >
      {t(presentation[0])}
    </span>
  );
}

function GatewayTargetCell({ asset }: { asset: InventoryAsset }) {
  const t = useTranslations("adminInventory");
  // CA-32 ②: Gateway target 이 없는 자산을 드러내요. 도구 목록·endpoint 가 채워져 있어서
  // 다른 열만 보면 정상 자산처럼 보이지만, target 이 없으면 **호출이 불가능해요**.
  const state = asset.gateway_target_state;
  if (state === "not_applicable") {
    return <span className="text-xs text-slate-400">{t("assets.cell.notApplicable")}</span>;
  }
  const fallback = ["assets.cell.gatewayTarget.unknown", "bg-slate-100 text-slate-600"];
  const presentation = {
    ready: ["assets.cell.gatewayTarget.ready", "bg-emerald-50 text-emerald-700"],
    provisioning: ["assets.cell.gatewayTarget.provisioning", "bg-red-50 text-red-700"],
    unmanaged: ["assets.cell.gatewayTarget.unmanaged", "bg-amber-50 text-amber-800"],
    unknown: fallback,
  }[state] ?? fallback;
  return (
    <span
      className={cn(
        "whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-semibold",
        presentation[1],
      )}
      title={
        state === "provisioning"
          ? t("assets.cell.gatewayTarget.provisioningTitle")
          : t("assets.cell.gatewayTarget.descriptorTitle", { state })
      }
    >
      {t(presentation[0])}
    </span>
  );
}

function OverlapCell({ asset }: { asset: InventoryAsset }) {
  const t = useTranslations("adminInventory");
  // "중복검토 안 함"이 반드시 "중복 없음"과 달라야 해요 — 미검토를 보장으로 오인시키면
  // 안 되니까요(overlap_view의 state 4-enum과 같은 취지).
  if (asset.overlap_state === "not_reviewed") {
    return <span className="text-xs text-slate-400">{t("assets.cell.overlap.notReviewed")}</span>;
  }
  if (asset.overlap_state === "reviewing") {
    return <span className="text-xs text-blue-600">{t("assets.cell.overlap.reviewing")}</span>;
  }
  if (asset.overlap_state === "failed") {
    return <span className="text-xs text-red-600">{t("assets.cell.overlap.failed")}</span>;
  }
  if (asset.overlap_band === null || asset.overlap_band === "none") {
    return <span className="text-xs text-emerald-700">{t("assets.cell.overlap.none")}</span>;
  }
  const cls = asset.overlap_band === "high"
    ? "bg-red-50 text-red-600"
    : "bg-amber-50 text-amber-700";
  return (
    <span className={cn("rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums", cls)}>
      {asset.overlap_top_score ?? 0}%
    </span>
  );
}

function Skeleton() {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl bg-muted/50" />
        ))}
      </div>
      <div className="h-80 animate-pulse rounded-xl bg-muted/50" />
    </div>
  );
}

// `t` 를 인자로 받아요 — 컴포넌트가 아니라 순수 함수라 훅을 쓸 수 없어요. 자산 유형 이름
// (`Agent`·`MCP`…)은 백엔드가 준 «데이터» 라 번역하지 않고 그대로 붙여요.
function typeBreakdown(
  t: (key: string) => string,
  byType: Record<string, number>,
): string {
  const parts = Object.entries(byType)
    .filter(([type]) => type)
    .sort((a, b) => b[1] - a[1])
    .map(([type, count]) => `${type} ${count}`);
  return parts.length > 0 ? parts.join(" · ") : t("assets.kpi.noAssets");
}

function compare(a: InventoryAsset, b: InventoryAsset, key: SortKey, locale: string): number {
  if (key === "overlap") {
    const rank = (x: InventoryAsset) =>
      x.overlap_state === "reviewed" ? BAND_ORDER[x.overlap_band ?? "none"] ?? 0 : -1;
    return rank(a) - rank(b);
  }
  return String(a[key] ?? "").localeCompare(String(b[key] ?? ""), locale);
}
