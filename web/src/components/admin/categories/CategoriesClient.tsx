"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { getGovCategories, putGovCategories, type GovCategories } from "@/lib/api";

export function CategoriesClient({ canWrite = false }: { canWrite?: boolean }) {
  const t = useTranslations("admin");
  const { data, error, isLoading, mutate } = useSWR<GovCategories>("gov/categories", getGovCategories);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const lock = useRef(false);
  const categories = draft ?? data?.items ?? [];
  const dirty = !!data && JSON.stringify(categories) !== JSON.stringify(data.items);
  const disabled = !canWrite || saving;
  const suggestions = (data?.in_use_unlisted ?? []).filter(name => !categories.includes(name));

  function add(value: string) {
    const trimmed = value.trim();
    if (disabled || lock.current || !trimmed || categories.includes(trimmed)) return;
    setDraft([...categories, trimmed]);
    setInput("");
  }

  async function save() {
    if (disabled || lock.current || !dirty || !data) return;
    lock.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await putGovCategories(categories);
      await mutate({ ...data, items: saved.items, in_use_unlisted: data.in_use_unlisted.filter(name => !saved.items.includes(name)) }, { revalidate: false });
      setDraft(null);
    } catch { setSaveError(t("categories.saveError")); }
    finally { setSaving(false); lock.current = false; }
  }

  return (
    <section id="categories" aria-labelledby="categories-heading" className="scroll-mt-6">
      <h2 id="categories-heading" className="mb-3 text-sm font-semibold">{t("categories.title")}</h2>
      {isLoading ? <Card className="p-6"><div className="h-40 animate-pulse rounded-lg bg-muted/50" role="status" aria-label={t("minimal.loading")} /></Card> : error || !data ? (
        <Card role="alert" className="flex flex-wrap items-center gap-3 p-5 text-sm text-red-700">
          {t("categories.loadError")}
          <Button variant="outline" size="sm" onClick={() => void mutate()}>{t("settings.retry")}</Button>
        </Card>
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="border-b border-border px-5 py-4 sm:px-6">
            <p className="text-sm leading-relaxed text-muted-foreground">{t("categories.description")}</p>
          </div>
          <div className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_14rem]">
            <div className="min-w-0">
              <form className="mb-4 flex gap-2" onSubmit={event => { event.preventDefault(); add(input); }}>
                <label htmlFor="category-name" className="sr-only">{t("categories.namePlaceholder")}</label>
                <Input id="category-name" value={input} disabled={disabled} onChange={event => setInput(event.target.value)}
                  onKeyDown={event => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }}
                  placeholder={t("categories.namePlaceholder")} className="min-w-0 flex-1" />
                <Button type="submit" variant="outline" disabled={disabled || !input.trim() || categories.includes(input.trim())}>{t("categories.add")}</Button>
              </form>
              {categories.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-10 text-center text-sm text-muted-foreground">{t("categories.empty")}</div>
              ) : (
                <ul aria-label={t("categories.title")} className="divide-y divide-border rounded-lg border border-border">
                  {categories.map((name, index) => (
                    <li key={name} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm sm:px-4">
                      <div className="flex min-w-0 items-center gap-3"><span aria-hidden="true" className="w-5 shrink-0 text-xs tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</span><span className="break-words [overflow-wrap:anywhere]">{name}</span></div>
                      <div className="flex shrink-0 gap-0.5">
                        <IconButton label={t("categories.moveUp", { name })} symbol="↑" disabled={disabled || index === 0} onClick={() => setDraft(swap(categories, index, index - 1))} />
                        <IconButton label={t("categories.moveDown", { name })} symbol="↓" disabled={disabled || index === categories.length - 1} onClick={() => setDraft(swap(categories, index, index + 1))} />
                        <IconButton label={t("categories.remove", { name })} symbol="×" danger disabled={disabled} onClick={() => setDraft(categories.filter(item => item !== name))} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <aside className="self-start rounded-lg bg-muted/40 p-4">
              <h3 className="text-xs font-semibold">{t("categories.inUseUnlisted.title")}</h3>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{suggestions.length === 0 ? t("categories.inUseUnlisted.empty") : t("categories.inUseUnlisted.description")}</p>
              {suggestions.length > 0 && <div className="mt-3 flex flex-wrap gap-2">
                {suggestions.map(name => <button key={name} type="button" disabled={disabled} onClick={() => add(name)}
                  className="max-w-full break-words rounded-full border border-border bg-card px-2.5 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  title={t("categories.inUseUnlisted.addToList")}>{name} <span aria-hidden="true">+</span></button>)}
              </div>}
            </aside>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/20 px-5 py-4 sm:px-6">
            <div className="text-xs text-muted-foreground" role={saveError ? "alert" : "status"}>
              {saveError ? <span className="text-red-700">{saveError}</span> : !canWrite ? t("settings.audit.readOnly") : saving ? t("categories.saving") : dirty ? t("categories.unsaved") : t("categories.saved")}
            </div>
            {canWrite && <div className="flex gap-2">
              {dirty && <Button variant="ghost" size="sm" disabled={saving} onClick={() => { setDraft(null); setSaveError(null); }}>{t("categories.discard")}</Button>}
              <Button size="sm" onClick={() => void save()} disabled={!dirty || saving}>{saving ? t("categories.saving") : t("categories.save")}</Button>
            </div>}
          </div>
        </Card>
      )}
    </section>
  );
}

function IconButton({ label, symbol, disabled, danger = false, onClick }: {
  label: string; symbol: string; disabled: boolean; danger?: boolean; onClick: () => void;
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
    className={`grid size-8 place-items-center rounded-md text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 ${danger ? "text-red-600 hover:bg-red-50" : "text-muted-foreground hover:bg-muted"}`}><span aria-hidden="true">{symbol}</span></button>;
}

function swap(items: string[], first: number, second: number): string[] {
  const next = [...items];
  [next[first], next[second]] = [next[second], next[first]];
  return next;
}
