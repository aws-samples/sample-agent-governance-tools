"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";

export function MultiGroupPicker({
  options,
  selected,
  onChange,
  disabled,
}: {
  options: { id: string; label: string; disabled?: boolean }[];
  selected: string[];
  onChange: (groups: string[]) => void;
  disabled: boolean;
}) {
  const t = useTranslations("authorization");
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const filtered = options.filter((option) =>
    `${option.id} ${option.label}`.toLocaleLowerCase().includes(query));
  return (
    <div className="space-y-2">
      <form className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        setQuery(draft.trim().toLocaleLowerCase());
      }}>
        <label htmlFor={inputId} className="sr-only">{t("toolAccess.multiGroup.searchLabel")}</label>
        <Input className="min-w-0" id={inputId} value={draft} disabled={disabled}
          placeholder={t("toolAccess.multiGroup.searchLabel")}
          onChange={(event) => setDraft(event.target.value)} />
        <Button type="submit" variant="outline" disabled={disabled} className="shrink-0 whitespace-nowrap">
          <Icon name="search" size={14} />{t("principalPicker.search")}
        </Button>
      </form>
      {filtered.length === 0 && <p role="status" className="text-xs text-muted-foreground">{t("principalPicker.searchNoResults")}</p>}
      <fieldset disabled={disabled} className="max-h-48 overflow-auto rounded-lg border border-border">
        <legend className="sr-only">{t("toolAccess.multiGroup.resultsLabel")}</legend>
        {filtered.map((option) => (
          <label key={option.id} className="flex items-center gap-3 border-b border-border px-3 py-2 text-xs last:border-b-0">
            <input type="checkbox" className="size-4 shrink-0 accent-primary"
              checked={selected.includes(option.id)} disabled={disabled || option.disabled}
              onChange={(event) => { if (disabled || option.disabled) return; onChange(event.target.checked
                ? [...new Set([...selected, option.id])]
                : selected.filter((id) => id !== option.id)); }} />
            <span className="break-words">{option.label}</span>
          </label>
        ))}
      </fieldset>
      <p role="status" className="text-xs">{t("toolAccess.redesign.selectedCount", { count: selected.length })}</p>
      <ul className="flex flex-wrap gap-2">
        {selected.map((id) => {
          const label = options.find((option) => option.id === id)?.label ?? id;
          return (
            <li key={id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border py-1 pl-3 pr-1 text-xs">
              <span className="min-w-0 break-words">{label}</span>
              <button type="button" disabled={disabled}
                aria-label={t("toolAccess.multiUser.remove", { label })}
                onClick={() => onChange(selected.filter((item) => item !== id))}
                className="shrink-0 rounded-full p-1 hover:bg-accent">
                <Icon name="close" size={12} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
