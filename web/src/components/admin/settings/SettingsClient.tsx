"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import { JSON_HEADERS, request } from "@/lib/api/client";
import { CategoriesClient } from "@/components/admin/categories/CategoriesClient";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/ui";

type SettingKey = "auto_overlap_review" | "auto_approve_mcp_registration" | "auto_approve_initializr_agents";
type Settings = Record<SettingKey, boolean> & { updated_at: string; updated_by: string };
const options = [
  { key: "auto_overlap_review", messages: "overlap" },
  { key: "auto_approve_mcp_registration", messages: "mcpApproval" },
  { key: "auto_approve_initializr_agents", messages: "initializrApproval" },
] as const;

export function SettingsClient() {
  const t = useTranslations("admin");
  const { data: me } = useSWR("gov/me", () => request<{ can: { settings_write: boolean } }>("/api/governance/me"));
  const { data, error, isLoading, mutate } = useSWR("manual-review-settings", () => request<Settings>("/api/governance/settings"), { shouldRetryOnError: false });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [optimistic, setOptimistic] = useState<{ key: SettingKey; value: boolean } | null>(null);
  const lock = useRef(false);
  const { confirm, dialog } = useConfirm();
  const canWrite = me?.can.settings_write === true;

  async function refresh() {
    try {
      await mutate(undefined, { revalidate: true, throwOnError: true });
      setFailed(false);
    } catch { setFailed(true); }
  }

  async function toggle(key: SettingKey, messages: "overlap" | "mcpApproval" | "initializrApproval") {
    if (!data || !canWrite || lock.current || failed) return;
    lock.current = true;
    try {
      const next = !data[key];
      if (next && !await confirm({ title: t(`settings.${messages}.confirmTitle`), description: t(`settings.${messages}.confirmDescription`), confirmLabel: t(`settings.${messages}.confirmLabel`) })) return;
      setBusy(true);
      setOptimistic({ key, value: next });
      await request("/api/governance/settings", { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ [key]: next }) });
      await mutate(undefined, { revalidate: true, throwOnError: true });
    } catch { setFailed(true); }
    finally { setBusy(false); setOptimistic(null); lock.current = false; }
  }

  return (
    <div className="max-w-4xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">{t("settings.title")}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">{t("settings.description")}</p>
      </header>
      {dialog}
      <section aria-labelledby="review-settings-heading">
        <h2 id="review-settings-heading" className="mb-3 text-sm font-semibold">{t("settings.reviewHeading")}</h2>
        {isLoading ? (
          <Card className="p-5"><div className="h-16 animate-pulse rounded bg-muted/50" role="status" aria-label={t("minimal.loading")} /></Card>
        ) : error || !data ? (
          <Card role="alert" className="flex flex-wrap items-center gap-3 p-5 text-sm text-red-700">
            {t("settings.loadError")}
            <Button variant="outline" size="sm" onClick={() => void refresh()}>{t("settings.retry")}</Button>
          </Card>
        ) : (
          <Card className="p-5 sm:p-6">
            {options.map(({ key, messages }, index) => {
              const checked = optimistic?.key === key ? optimistic.value : data[key] ?? false;
              return <div key={key} className={cn("flex items-start justify-between gap-5", index > 0 && "mt-5 border-t pt-5")}>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold" id={`${key}-label`}>{t(`settings.${messages}.title`)}</h3>
                  {!canWrite && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{t("settings.audit.readOnly")}</span>}
                </div>
                <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted-foreground">{t(`settings.${messages}.description`)}</p>
              </div>
              <button type="button" role="switch" aria-labelledby={`${key}-label`} aria-checked={checked} disabled={!canWrite || busy || failed} onClick={() => void toggle(key, messages)}
                className={cn("relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2", checked ? "bg-blue-600" : "bg-slate-300", (!canWrite || busy || failed) && "cursor-not-allowed opacity-50")}>
                <span className={cn("absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-[22px]" : "translate-x-0.5")} />
              </button>
            </div>;
            })}
            {busy && <p role="status" className="mt-3 text-xs text-muted-foreground">{t("settings.saving")}</p>}
            {failed && <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 text-sm text-red-700">
              {t("settings.saveError")}
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>{t("settings.retry")}</Button>
            </div>}
          </Card>
        )}
      </section>
      <CategoriesClient canWrite={canWrite} />
    </div>
  );
}
