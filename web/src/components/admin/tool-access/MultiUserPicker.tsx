"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { listCognitoUsers, type CognitoUser } from "@/lib/api";
import { uniqueToolGrantUsers } from "@/lib/toolAccess";
import { userDisplayName } from "@/lib/cognitoUsers";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { InlineError } from "@/components/admin/access/shared";
import { AccessLoadingProgress } from "@/components/admin/access/AccessLoadingProgress";

/** Shared by tool and Agent access; approval keeps its single-recipient contract. */
export function MultiUserPicker({
  selected,
  onChange,
  disabled,
  disabledReason,
}: {
  selected: CognitoUser[];
  onChange: (users: CognitoUser[]) => void;
  disabled: boolean;
  disabledReason?: (user: CognitoUser) => string | undefined;
}) {
  const t = useTranslations("authorization");
  const locale = useLocale();
  const apiMessage = useApiErrorMessage();
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [results, setResults] = useState<CognitoUser[]>([]);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const requestId = useRef(0);
  const selectedIds = new Set(selected.map((user) => user.sub));
  useEffect(() => () => { requestId.current++; }, []);

  function label(user: CognitoUser) {
    const name = userDisplayName(user, locale);
    return name && user.email ? `${name} · ${user.email}` : name || user.email || t("departments.unnamedUser");
  }

  async function search(page = "") {
    if (disabled) return;
    const value = page ? searchedQuery : query.trim();
    const id = ++requestId.current;
    setSearchError("");
    if (!page) {
      setResults([]);
      setNextPage(null);
      setSearchedQuery(value);
    }
    setSearching(true);
    try {
      const response = await listCognitoUsers({ query: value, page });
      if (id !== requestId.current) return;
      setResults((previous) => uniqueToolGrantUsers(page ? [...previous, ...response.items] : response.items));
      setNextPage(response.next_page);
      if (!page && response.items.length === 0 && !response.next_page) {
        setSearchError(t("principalPicker.searchNoResults"));
      }
    } catch (caught) {
      if (id === requestId.current) {
        setSearchError(apiMessage(caught, t("principalPicker.searchFailed")));
      }
    } finally {
      if (id === requestId.current) setSearching(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-[11.5px] text-muted-foreground">{t("toolAccess.addPanel.principalPickerHint")}</p>
      <form onSubmit={(event) => { event.preventDefault(); void search(); }} className="flex gap-2">
        <label htmlFor={inputId} className="sr-only">{t("toolAccess.multiUser.searchLabel")}</label>
        <Input
          id={inputId}
          value={query}
          disabled={disabled}
          placeholder={t("toolAccess.multiUser.searchPlaceholder")}
          onChange={(event) => {
            requestId.current++;
            setQuery(event.target.value);
            setSearching(false);
            setSearchError("");
            setResults([]);
            setNextPage(null);
          }}
        />
        <Button type="submit" variant="outline" disabled={disabled || searching} className="shrink-0">
          <Icon name="search" size={14} />
          {searching ? t("principalPicker.searching") : t("principalPicker.search")}
        </Button>
      </form>
      {searching && <AccessLoadingProgress label={t("principalPicker.searching")} />}
      {searchError && <InlineError message={searchError} />}
      {results.length > 0 && (
        <fieldset disabled={disabled} className="max-h-48 space-y-0 overflow-auto rounded-lg border border-border">
          <legend className="sr-only">{t("toolAccess.multiUser.resultsLabel")}</legend>
          {results.map((user) => (
            <label key={user.sub} className="flex min-w-0 items-center gap-3 border-b border-border px-3 py-2 text-[12px] hover:bg-accent">
              <input
                type="checkbox"
                checked={selectedIds.has(user.sub)}
                disabled={!user.sub || Boolean(disabledReason?.(user))}
                onChange={(event) => {
                  if (disabled) return;
                  onChange(event.target.checked
                    ? uniqueToolGrantUsers([...selected, user])
                    : selected.filter((item) => item.sub !== user.sub));
                }}
                className="size-4 shrink-0 accent-primary"
              />
              <span className="min-w-0 break-all">{label(user)}</span>
              {disabledReason?.(user) && (
                <span className="text-xs text-muted-foreground">{disabledReason(user)}</span>
              )}
              {user.status === "DISABLED" && (
                <span className="shrink-0 text-amber-800">{t("toolAccess.multiUser.disabledUser")}</span>
              )}
            </label>
          ))}
        </fieldset>
      )}
      {nextPage && (
        <Button type="button" size="sm" variant="outline" disabled={disabled || searching} onClick={() => void search(nextPage)}>
          {t("toolAccess.multiUser.loadMore")}
        </Button>
      )}
      <p role="status" className="text-[12px] font-medium">
        {t("toolAccess.multiUser.selectedCount", { count: selected.length })}
      </p>
      {selected.length > 0 && (
        <ul aria-label={t("toolAccess.multiUser.selectedLabel")} className="flex flex-wrap gap-2">
          {selected.map((user) => (
            <li key={user.sub} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border py-1 pl-3 pr-1 text-[12px]">
              <span className="min-w-0 break-all">{label(user)}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t("toolAccess.multiUser.remove", { label: label(user) })}
                onClick={() => { if (!disabled) onChange(selected.filter((item) => item.sub !== user.sub)); }}
                className="shrink-0 rounded-full p-1 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
