"use client";

// 그룹/사용자 탭 (⑦ grant 축). 검색·체크·chips·다중 부여 + 8행 목록 + 공통 회수 팝업.
//
// 판정·문구는 `lib/toolAccess.ts`. 기존 grant 경로(listToolGrants/putToolGrant/revokeToolGrant)와
// 다건 제출·회수 헬퍼(submitUserToolGrants/submitToolGrantRevocations)를 그대로 써요.
//
// Group recipients use the deployed server allowlist; existing authorization semantics are preserved.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";
import {
  listToolGrants,
  putToolGrant,
  revokeToolGrant,
  type AssetToolDrift,
  type CognitoUser,
} from "@/lib/api";
import {
  filterToolGrantRows,
  grantStatusPresentation,
  isToolGrantRevocable,
  isToolGrantGroup,
  translateToolGrantGroup,
  paginateRows,
  selectableToolGrantGroups,
  snapshotToolGrantRevocations,
  sortToolGrantRows,
  submitToolGrantRevocations,
  submitUserToolGrants,
  submitGroupToolGrants,
  type GroupToolGrantResult,
  toolGrantApprover,
  toolGrantIdentity,
  toolGrantName,
  toolGrantRetryUsers,
  toolGrantRevokeRetryTargets,
  toolGrantTableStatus,
  toolGrantTimestamp,
  observedToolGrantChange,
  type ToolGrantRevokeResult,
  type UserToolGrantResult,
} from "@/lib/toolAccess";
import { userDisplayName } from "@/lib/cognitoUsers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { RevokeAccessDialog } from "@/components/admin/access/RevokeAccessDialog";
import { MultiGroupPicker } from "@/components/admin/access/MultiGroupPicker";
import { EmptyState, InlineError, LoadError, LoadingRows } from "@/components/admin/access/shared";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";
import { cn } from "@/lib/ui";
import { MultiUserPicker } from "./MultiUserPicker";
import { AccessLoadingProgress } from "@/components/admin/access/AccessLoadingProgress";

export function ToolGroupUserPanel({
  mode,
  assetId,
  operationId,
  tool,
  busy,
  beginMutation,
  endMutation,
  unavailable = false,
}: {
  mode: "group" | "principal";
  assetId: string;
  assetName: string;
  operationId: string;
  tool: string;
  targetMode?: AssetToolDrift["target_mode"];
  busy: boolean;
  beginMutation: () => boolean;
  endMutation: () => void;
  unavailable?: boolean;
}) {
  const t = useTranslations("authorization");
  const locale = useLocale();
  const apiMessage = useApiErrorMessage();


  const cacheKey = `admin/tools/${assetId}/${operationId}/grants`;
  const { data, error, isLoading, isValidating, mutate } = useSWR(cacheKey, () =>
    listToolGrants(assetId, operationId),
  );

  // 부여 상태
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [groupResults, setGroupResults] = useState<GroupToolGrantResult[]>([]);
  const [revoking, setRevoking] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState<CognitoUser[]>([]);
  const [userResults, setUserResults] = useState<UserToolGrantResult[]>([]);
  const [failure, setFailure] = useState("");

  // 목록 상태
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<ReturnType<typeof snapshotToolGrantRevocations> | null>(null);
  const [revokeResults, setRevokeResults] = useState<ToolGrantRevokeResult[]>([]);

  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);

  const groupLabel = useCallback((id: string) => translateToolGrantGroup(t, id), [t]);
  const allowedGroups = data?.allowedGroups ?? [];
  const validGroups = selectedGroups.filter((id) => isToolGrantGroup(id, allowedGroups));
  if (data && validGroups.length !== selectedGroups.length) setSelectedGroups(validGroups);

  const rows = useMemo(
    () => filterToolGrantRows(data?.grants ?? [], mode, query, groupLabel),
    [data?.grants, mode, query, groupLabel],
  );
  const sorted = useMemo(
    () => sortToolGrantRows(rows, { key: "subject", direction: "asc" }, locale, new Set(), groupLabel),
    [rows, locale, groupLabel],
  );
  const paged = paginateRows(sorted, page);
  const unobserved = data?.grantsObservation !== "observed";

  const eligible = paged.rows.filter(isToolGrantRevocable);
  const pickedCount = eligible.filter((row) => selected.has(toolGrantIdentity(row))).length;

  async function readGrants() {
    // SWR revalidation can resolve with stale cached data after a fetch failure.
    // Mutation completion therefore uses an independent request, then updates the cache.
    try {
      const observed = await listToolGrants(assetId, operationId);
      if (observed.assetId !== assetId || observed.operationId !== operationId) throw new Error("Grant read coordinates changed");
      await mutate(observed, { revalidate: false });
      return observed;
    } catch {
      if (current.current) setFailure(t("toolAccess.grantsLoadError"));
      return undefined;
    }
  }

  async function runGrant() {
    if (!current.current || unavailable || (mode === "group" && (!data || error)) || !beginMutation()) return;
    setFailure("");
    setGroupResults([]);
    setUserResults([]);
    try {
      if (mode === "principal") {
        if (selectedUsers.length === 0) return;
        const results = await submitUserToolGrants(
          { assetId, operationId, users: selectedUsers, expiresAt: null },
          putToolGrant,
          () => current.current,
        );
        const observed = await readGrants();
        for (const result of results) result.status = observedToolGrantChange(observed, "principal", result.user.sub, "grant", result.status);
        if (current.current) {
          setUserResults(results);
          setSelectedUsers(toolGrantRetryUsers(results));
        }
      } else {
        const refreshed = await listToolGrants(assetId, operationId);
        const freshGroups = refreshed.allowedGroups;
        if (!Array.isArray(freshGroups)) throw new Error(t("toolAccess.listUnknown"));
        const results = await submitGroupToolGrants(
          { assetId, operationId, groups: selectedGroups, allowedGroups: freshGroups }, putToolGrant, () => current.current,
        );
        const observed = await readGrants();
        for (const result of results) result.status = observedToolGrantChange(observed, "group", result.group, "grant", result.status);
        if (current.current) {
          setGroupResults(results);
          setSelectedGroups(results.filter((result) => result.status !== "succeeded").map((result) => result.group));
        }
      }
    } catch (caught) {
      if (current.current) setFailure(apiMessage(caught, t("toolAccess.requestFailed")));
    } finally {
      endMutation();
    }
  }

  function openConfirm() {
    const snapshot = snapshotToolGrantRevocations(assetId, operationId, paged.rows, selected);
    if (unavailable || error || snapshot.length === 0 || !beginMutation()) return;
    setPending(snapshot);
  }

  function cancelConfirm() {
    setPending(null);
    endMutation();
  }

  async function confirmRevoke() {
    if (!current.current || !pending || revoking || unavailable || error) return;
    setRevoking(true);
    setRevokeResults([]);
    try {
      const outcomes = await submitToolGrantRevocations(pending, revokeToolGrant, () => current.current);
      const observed = await readGrants();
      for (const outcome of outcomes) {
        const status = observedToolGrantChange(observed, outcome.target.grant.subjectKind, outcome.target.grant.subjectId, "revoke",
          outcome.status === "revoked" || outcome.status === "already_revoked" ? "succeeded" : outcome.status === "rejected" ? "failed" : outcome.status);
        outcome.status = status === "succeeded" ? "revoked" : status === "failed" ? "rejected" : status;
      }
      if (current.current) {
        setRevokeResults(outcomes);
        setSelected(
          new Set(toolGrantRevokeRetryTargets(outcomes).map((tg) => toolGrantIdentity(tg.grant))),
        );
      }
    } catch (caught) {
      if (current.current) setFailure(apiMessage(caught, t("toolAccess.requestFailed")));
    } finally {
      setPending(null);
      setRevoking(false);
      endMutation();
    }
  }

  const unresolved = toolGrantRevokeRetryTargets(revokeResults);
  const confirmed = revokeResults.length - unresolved.length;

  function subjectName(grant: (typeof paged.rows)[number]): string {
    return grant.subjectKind === "group"
      ? groupLabel(grant.subjectId)
      : toolGrantName(grant, locale, t("departments.unnamedUser"));
  }

  return (
    <div className="min-w-0 space-y-5">
      {(isLoading || isValidating) && <AccessLoadingProgress label={t("toolAccess.grantsLoading")} />}
      {error && <LoadError message={t("toolAccess.grantsLoadError")} />}

      {mode === "group" && <p className="text-xs text-muted-foreground">{t("toolAccess.groupHint")}</p>}
      {/* 부여 패널 */}
      <section className="space-y-3 rounded-lg border border-border p-3">
        <h3 className="text-[12.5px] font-semibold">{t("toolAccess.addPanel.title")}</h3>
        {mode === "group" ? (
          <MultiGroupPicker selected={selectedGroups} onChange={setSelectedGroups} disabled={busy || unavailable || !data || Boolean(error)}
            options={selectableToolGrantGroups(allowedGroups).map((id) => ({
              id, label: groupLabel(id),
            }))} />
        ) : (
          <MultiUserPicker selected={selectedUsers} onChange={setSelectedUsers} disabled={busy || unavailable} />
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button
            size="sm"
            onClick={runGrant}
            disabled={busy || unavailable || (mode === "group" && (!data || Boolean(error))) || (mode === "principal" ? selectedUsers.length === 0 : selectedGroups.length === 0)}
          >
            {busy
              ? t("toolAccess.redesign.grantProcessing")
              : mode === "principal" && selectedUsers.length > 0
                ? t("toolAccess.multiUser.submit", { count: selectedUsers.length })
                : t("toolAccess.addPanel.submit")}
          </Button>
          {failure && <InlineError message={failure} />}
          <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={() => { void mutate(); }}>
            <Icon name="refresh" size={14} />
            {t("toolAccess.addPanel.refresh")}
          </Button>
        </div>

        {userResults.length > 0 && (
          <div
            role={userResults.every((r) => r.status === "succeeded") ? "status" : "alert"}
            className={cn(
              "space-y-1 rounded-md border px-3 py-2 text-[12.5px]",
              userResults.every((r) => r.status === "succeeded")
                ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                : "border-amber-300 bg-amber-50 text-amber-900",
            )}
          >
            <p>{t("toolAccess.multiUser.summary", {
              tool,
              succeeded: userResults.filter((r) => r.status === "succeeded").length,
              total: userResults.length,
            })}</p>
            <ul className="max-h-48 space-y-1 overflow-auto">
              {userResults.map((r) => (
                <li key={r.user.sub} className="break-words">
                  {userDisplayName(r.user, locale) || r.user.email || t("departments.unnamedUser")}
                  {" — "}{t(`toolAccess.multiUser.result.${r.status}`)}
                </li>
              ))}
            </ul>
            {userResults.some((r) => r.status !== "succeeded") && (
              <p>{t("toolAccess.multiUser.retryHint")}</p>
            )}
          </div>
        )}
        {groupResults.length > 0 && (
          <div role={groupResults.every((result) => result.status === "succeeded") ? "status" : "alert"}
            className="space-y-1 rounded-md border border-border px-3 py-2 text-xs">
            {groupResults.map((result) => <p key={result.group}>
              {groupLabel(result.group)} · {t(`toolAccess.multiUser.result.${result.status}`)}
            </p>)}
            {groupResults.some((result) => result.status !== "succeeded") && <p>{t("toolAccess.multiUser.retryHint")}</p>}
          </div>
        )}
      </section>

      {/* 목록 */}
      <section className="space-y-3 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">{t("toolAccess.history.title")}</h3>
          <div className="w-full sm:w-64">
            <Input
              aria-label={t("toolAccess.redesign.listSearchLabel")}
              value={query}
              onChange={(event) => { setQuery(event.target.value); setPage(0); setSelected(new Set()); }}
              placeholder={t("toolAccess.redesign.listSearchPlaceholder")}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-muted-foreground">
            {unobserved
              ? t("toolAccess.redesign.totalUnknown")
              : t("toolAccess.redesign.totalCount", { count: paged.total })}
          </span>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">
              {t("toolAccess.redesign.selectedCount", { count: pickedCount })}
            </span>
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || unavailable || Boolean(error) || pickedCount === 0}
              onClick={openConfirm}
            >
              {t("toolAccess.redesign.revokeSelected")}
            </Button>
          </div>
        </div>

        {isLoading && !data ? (
          <LoadingRows label={t("toolAccess.grantsLoading")} />
        ) : data ? (
          <>
            {unobserved && (
              <p role="alert" className="text-xs text-amber-800">{t("toolAccess.listUnknown")}</p>
            )}
            {paged.total === 0 ? (
              <EmptyState
                title={t(
                  unobserved
                    ? "toolAccess.history.unknown"
                    : query
                      ? "toolAccess.history.noMatches"
                      : `toolAccess.history.empty.${mode}`,
                )}
                description={t("toolAccess.history.hint")}
              />
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {paged.rows.map((grant) => {
                  const key = toolGrantIdentity(grant);
                  const status = grantStatusPresentation(toolGrantTableStatus(grant));
                  const historical = grant.subjectKind === "group" && !isToolGrantGroup(grant.subjectId, allowedGroups);
                  const revocable = isToolGrantRevocable(grant);
                  const approver = toolGrantApprover(grant, locale);
                  return (
                    <li key={key} className="flex min-w-0 items-start gap-3 px-3 py-2.5">
                      <input
                        type="checkbox"
                        aria-label={t("toolAccess.history.selectSubject", { subject: subjectName(grant) })}
                        className="mt-1 size-4 shrink-0 accent-primary"
                        checked={revocable && selected.has(key)}
                        disabled={busy || unavailable || Boolean(error) || !revocable}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(key); else next.delete(key);
                            return next;
                          });
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-[13px] font-medium">{subjectName(grant)}</span>
                          {historical ? <Badge variant="outline">{t(error || !data ? "departments.unknown" : "departments.historical")}</Badge> : <Badge
                            variant="type"
                            className={cn(
                              status.tone === "ok"
                                ? "bg-emerald-100 text-emerald-700"
                                : status.tone === "expired"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-200 text-slate-700",
                            )}
                          >
                            {t(`toolAccess.history.status.${status.tone}`)}
                          </Badge>}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {grant.subjectKind === "group"
                            ? `${t("toolAccess.subjectKind.group")} · ${grant.subjectId}`
                            : grant.subjectEmail || grant.subjectId}
                          {approver ? ` · ${t("toolAccess.history.approver")}: ${approver}` : ""}
                          {toolGrantTimestamp(grant.approvedAt) !== null
                            ? ` · ${new Intl.DateTimeFormat(locale, {
                                dateStyle: "medium",
                                timeStyle: "short",
                                timeZone: "Asia/Seoul",
                              }).format(toolGrantTimestamp(grant.approvedAt) as number)}`
                            : ""}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {paged.pageCount > 1 && (
              <div className="flex items-center justify-center gap-2">
                <Button size="sm" variant="outline" disabled={paged.page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                  <Icon name="back" size={14} />
                  {t("toolAccess.redesign.prevPage")}
                </Button>
                <span className="text-[12px] text-muted-foreground">
                  {t("toolAccess.redesign.pageIndicator", { page: paged.page + 1, pageCount: paged.pageCount })}
                </span>
                <Button size="sm" variant="outline" disabled={paged.page >= paged.pageCount - 1} onClick={() => setPage((p) => Math.min(paged.pageCount - 1, p + 1))}>
                  {t("toolAccess.redesign.nextPage")}
                </Button>
              </div>
            )}

            <p className="text-[11px] text-muted-foreground">{t("toolAccess.history.timezone")}</p>

            {revokeResults.length > 0 && (
              <div
                role={unresolved.length ? "alert" : "status"}
                className={cn(
                  "space-y-1 rounded-md border px-3 py-2 text-xs",
                  unresolved.length
                    ? "border-amber-300 bg-amber-50 text-amber-900"
                    : "border-emerald-300 bg-emerald-50 text-emerald-900",
                )}
              >
                <p>{t("toolAccess.history.summary", { confirmed, total: revokeResults.length, tool })}</p>
                <p>{t(unresolved.length ? "toolAccess.history.retryHint" : "toolAccess.history.otherAccess")}</p>
              </div>
            )}
          </>
        ) : null}
      </section>

      {/* 공통 회수 팝업 — 선택 목록 + 질문 + 취소/회수만. */}
      <RevokeAccessDialog
        confirmDisabled={unavailable || Boolean(error)}
        targets={pending?.map((target) => ({ id: toolGrantIdentity(target.grant), label: subjectName(target.grant) })) ?? null}
        busy={revoking}
        onConfirm={confirmRevoke}
        onCancel={cancelConfirm}
      />
    </div>
  );
}
