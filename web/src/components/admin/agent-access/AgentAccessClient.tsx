"use client";

// /admin/agent-access (IA-114) — 사람 → Agent 호출 자격을 «Agent 축» 으로 관리하는 화면.
//
// 인가 모델은 현행 그대로예요 — owner OR 직접 principal OR allowed_group (ADR-0101
// `AgentInvokeAuthorization`, default_effect DENY). 이 화면은 그 세 갈래를 목록으로 보여주고
// 「추가 허용」과 「회수」만 해요. 새 인가 축을 만들지 않아요.
//
// 저장은 기존 GET/PUT /api/assets/{agent}/invoke-authorization 를 그대로 써요 — PUT 은 전체
// allowlist 를 1회 저장하는 계약이라(부분 patch 아님), 화면이 들고 있는 전체를 매번 보내요.

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import useSWR from "swr";
import {singleFlight} from "@/lib/inFlight";
import { useLocale, useTranslations } from "next-intl";
import {
  ALL_USERS_SWR_KEY,
  ADMIN_AGENT_CATALOG_SWR_KEY,
  getAgentInvokeAuthorization,
  getCognitoUser,
  listAllAccessAgents,
  listAllCognitoUsers,
  listCognitoUsersByIds,
  putAgentInvokeAuthorization,
  type AgentInvokeAuthorization,
  type AssetCard,
  type CognitoUser,
} from "@/lib/api";
import {
  agentAccessRows,
  diffDesiredAgainstServer,
  filterAgentAccessRows,
  groupsStillGranting,
  paginateAgentAccessRows,
  selectableInvokeGroups,
  saveAgentAccessChange,
  sortAgentAccessRows,
  type AgentAccessChange,
  type AgentAccessRow,
} from "@/lib/agentAccess";
import { userDisplayName } from "@/lib/cognitoUsers";
import { translateToolGrantGroup } from "@/lib/toolAccess";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RevokeAccessDialog } from "@/components/admin/access/RevokeAccessDialog";
import { MultiGroupPicker } from "@/components/admin/access/MultiGroupPicker";
import { MultiUserPicker } from "@/components/admin/tool-access/MultiUserPicker";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import {
  EmptyState,
  Field,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
  SectionHeading,
} from "@/components/admin/access/shared";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";
import { AccessLoadingProgress } from "@/components/admin/access/AccessLoadingProgress";

export function AgentAccessClient({ initialAgentId = "" }: { initialAgentId?: string }) {
  const t = useTranslations("authorization");
  const locale = useLocale();
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    ADMIN_AGENT_CATALOG_SWR_KEY,
    listAllAccessAgents,
  );
  const [selection, setSelection] = useState<{ id: string; agent?: AssetCard }>({ id: initialAgentId });
  const [agentQuery, setAgentQuery] = useState("");
  const [locked, setLocked] = useState(false);
  const lock = useRef(false);

  const agents = useMemo(() => data ?? [], [data]);
  const filteredAgents = useMemo(() => {
    const normalized = agentQuery.trim().toLocaleLowerCase();
    if (!normalized) return agents;
    return agents.filter((agent) =>
      [agent.name, agent.description, agent.owner_name, agent.owner_name_en, agent.owner_user, agent.owner_email].some(
        (value) => value && value.toLocaleLowerCase().includes(normalized),
      ),
    );
  }, [agents, agentQuery]);

  // Pin the first observed selection and retain its last card through catalog refreshes.
  // A missing card must not unmount the panel that owns pending picks or a modal lock.
  const selectedInCatalog = selection.id
    ? agents.find((agent) => agent.record_id === selection.id)
    : agents[0];
  if (selectedInCatalog && selectedInCatalog !== selection.agent) {
    setSelection({ id: selectedInCatalog.record_id, agent: selectedInCatalog });
  }
  const selected = selectedInCatalog ?? selection.agent;
  const catalogError = error ? t("agentAccess.agentsLoadError")
    : isLoading ? t("agentAccess.agentsLoading")
      : !selectedInCatalog ? t("agentAccess.linkedAgentMissing") : "";

  const selector = (
    <aside className="min-w-0 self-start rounded-xl border border-border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">{t("agentAccess.agentFieldLabel")}</h2>
      <Field label={t("agentAccess.agentSearchLabel")} htmlFor="agent-access-search">
        <Input id="agent-access-search" value={agentQuery} disabled={locked}
          onChange={(event) => { if (!lock.current) setAgentQuery(event.target.value); }}
          placeholder={t("agentAccess.agentSearchPlaceholder")} />
      </Field>
      <div className="mt-3 grid max-h-60 gap-1 overflow-auto lg:max-h-[480px]" aria-label={t("agentAccess.agentFieldLabel")}>
        {filteredAgents.map((agent) => (
          <button key={agent.record_id} type="button" disabled={locked}
            aria-pressed={selected?.record_id === agent.record_id}
            className={`min-w-0 rounded-lg border p-3 text-left text-sm disabled:opacity-60 ${selected?.record_id === agent.record_id ? "border-primary bg-primary/5" : "border-transparent hover:bg-accent"}`}
            onClick={() => { if (!lock.current) setSelection({ id: agent.record_id, agent }); }}>
            <span className="block break-words font-medium">{agent.name}</span>
            <span className="text-xs text-muted-foreground">v{agent.version}</span>
          </button>
        ))}
        {filteredAgents.length === 0 && <p role="status" className="py-3 text-sm text-muted-foreground">{t("agentAccess.agentSearchNoResults")}</p>}
      </div>
    </aside>
  );

  return (
    <div className="min-w-0">
      <PageHeading
        title={t("agentAccess.title")}
        description={t("agentAccess.description")}
      />
      {(isLoading || isValidating) && <AccessLoadingProgress label={t("agentAccess.agentsLoading")} />}

      {selected && catalogError && (
        <div className="mb-4 space-y-3">
          <LoadError message={catalogError} />
          <Button variant="outline" onClick={() => void mutate()}>{t("agentAccess.retry")}</Button>
        </div>
      )}
      {selected ? (
        <AgentAccessPanel
          key={selected.record_id}
          agent={selected}
          locale={locale}
          selector={selector}
          catalogUnavailable={Boolean(catalogError)}
          onLock={(value) => { lock.current = value; setLocked(value); }}
        />
      ) : isLoading ? (
        <>
          {error && <LoadError message={t("agentAccess.agentsLoadError")} />}
          <LoadingRows label={t("agentAccess.agentsLoading")} />
        </>
      ) : error ? (
        <div className="space-y-3">
          <LoadError message={t("agentAccess.agentsLoadError")} />
          <Button variant="outline" onClick={() => void mutate()}>{t("agentAccess.retry")}</Button>
        </div>
      ) : agents.length === 0 && !selection.id ? (
        <EmptyState
          title={t("agentAccess.noAgentsTitle")}
          description={t("agentAccess.noAgentsDescription")}
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
          {selector}
          <LoadError message={t("agentAccess.linkedAgentMissing")} />
        </div>
      )}
    </div>
  );
}

const rowKey = (row: AgentAccessRow) => `${row.kind}:${row.id}`;

function AgentAccessPanel({
  agent,
  locale,
  selector,
  onLock,
  catalogUnavailable = false,
}: {
  agent: AssetCard;
  locale: string;
  selector?: ReactNode;
  onLock?: (locked: boolean) => void;
  catalogUnavailable?: boolean;
}) {
  const t = useTranslations("authorization");
  const apiMessage = useApiErrorMessage();

  const profileReads = useMemo(() => singleFlight<string, CognitoUser>(), []);
  const readProfile = useCallback((id: string) => profileReads(id, () => getCognitoUser(id)), [profileReads]);
  // Resolve the known owner while authorization is loading, not after it.
  const ownerProfile = useSWR(
    agent.owner_user ? ["admin/identity/user", agent.owner_user] : null,
    () => readProfile(agent.owner_user),
  );
  const authKey = `assets/${agent.record_id}/invoke-authorization`;
  const authorization = useSWR<AgentInvokeAuthorization>(authKey, () =>
    getAgentInvokeAuthorization(agent.record_id),
  );
  const recipientIds = authorization.data
    ? [...new Set([
      authorization.data.owner_principal_id, ...authorization.data.allowed_principals,
    ])].sort() : null;
  const directory = useSWR(
    recipientIds ? ["admin/access/recipients", ...recipientIds] : null,
    () => listCognitoUsersByIds(recipientIds ?? [], id =>
      id === agent.owner_user && ownerProfile.data && !ownerProfile.error
        ? Promise.resolve(ownerProfile.data) : readProfile(id)),
    { keepPreviousData: false },
  );
  const groupLabel = useCallback((id: string) => translateToolGrantGroup(t, id), [t]);

  const [tab, setTab] = useState<"user" | "group">("user");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<AgentAccessRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [unobserved, setUnobserved] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [memberGroup, setMemberGroup] = useState<string | null>(null);
  // Full membership is only needed when the user opens the group member dialog.
  const groupDirectory = useSWR(memberGroup ? ALL_USERS_SWR_KEY : null, listAllCognitoUsers);
  const saving = useRef(false);
  const writeError = useRef<unknown>(undefined);

  const usersBySub = useMemo(() => {
    const map = new Map<string, CognitoUser>();
    for (const user of directory.data ?? []) map.set(user.sub, user);
    return map;
  }, [directory.data]);

  const auth = authorization.data;
  const availableGroups = auth?.available_groups;
  const members = memberGroup && groupDirectory.data && !groupDirectory.error && availableGroups?.includes(memberGroup)
    ? groupDirectory.data.filter((user) => user.groups.includes(memberGroup)) : undefined;

  const labelOf = useMemo(
    () =>
      (row: AgentAccessRow): string => {
        if (row.kind === "group") return groupLabel(row.id);
        if (row.user) return userDisplayName(row.user, locale) || row.user.email || t("departments.unnamedUser");
        return t("departments.unnamedUser");
      },
    [locale, groupLabel, t],
  );

  const allRows = useMemo(() => {
    if (!auth) return [] as AgentAccessRow[];
    const rows = agentAccessRows(auth, usersBySub);
    return sortAgentAccessRows(rows, labelOf, locale);
  }, [auth, usersBySub, labelOf, locale]);

  const filtered = useMemo(
    () => filterAgentAccessRows(allRows, query, groupLabel),
    [allRows, query, groupLabel],
  );
  const paged = paginateAgentAccessRows(filtered, page);
  const selectedRows = allRows.filter((row) => row.kind !== "owner" && selected.has(rowKey(row)));

  // 오너 이름·email — 소유 표시용. 디렉터리 우선, 없으면 카드의 owner 값으로 폴백.
  const ownerUser = auth ? usersBySub.get(auth.owner_principal_id) : undefined;
  const ownerName = ownerUser
    ? userDisplayName(ownerUser, locale) || ownerUser.email
    : t("agentAccess.ownerUnknown");
  const ownerEmail = ownerUser?.email || agent.owner_email || "";

  const writeBlocked = !auth || unobserved || Boolean(authorization.error) || catalogUnavailable || !availableGroups;
  const disabled = busy || Boolean(pending) || writeBlocked;

  async function persist(change: AgentAccessChange): Promise<AgentInvokeAuthorization | null> {
    if (saving.current || writeBlocked) return null;
    saving.current = true;
    onLock?.(true);
    setBusy(true);
    setError("");
    setNotice("");
    writeError.current = undefined;
    try {
      const result = await saveAgentAccessChange(agent.record_id, change, {
        get: getAgentInvokeAuthorization, put: putAgentInvokeAuthorization,
      });
      if (result.status !== "observed") {
        setUnobserved(true);
        setError(result.status === "unknown"
          ? t("agentAccess.saveUnknown")
          : apiMessage(result.error, t("agentAccess.loadError")));
        return null;
      }
      writeError.current = result.writeError;
      await authorization.mutate(result.authorization, { revalidate: false });
      return result.authorization;
    } finally {
      saving.current = false;
      onLock?.(false);
      setBusy(false);
    }
  }

  function closeRevokeDialog() {
    if (saving.current) return;
    setPending(null);
    onLock?.(false);
  }

  async function confirmRevoke() {
    if (!pending || busy || saving.current || writeBlocked) return;
    const snapshot = pending;
    const saved = await persist({ kind: "revoke", rows: snapshot });
    if (saved) {
      const diff = diffDesiredAgainstServer(saved, [], [],
        snapshot.filter((row) => row.kind === "principal").map((row) => row.id),
        snapshot.filter((row) => row.kind === "group").map((row) => row.id));
      const remaining = new Set([
        ...diff.stillPresentPrincipals.map((id) => `principal:${id}`),
        ...diff.stillPresentGroups.map((id) => `group:${id}`),
      ]);
      setSelected(remaining);
      const groups = [...new Set(snapshot.flatMap((row) =>
        row.kind === "principal" ? groupsStillGranting(row.user, saved.allowed_groups, availableGroups) : []))];
      if (remaining.size) setError(writeError.current
        ? `${apiMessage(writeError.current, t("agentAccess.saveFailed"))} ${t("agentAccess.revokeUnreflected")}`
        : t("agentAccess.revokeUnreflected"));
      else setNotice(groups.length
        ? t("agentAccess.revokedButGroupRemains", { groups: groups.map(groupLabel).join(", ") })
        : t("agentAccess.revoked"));
      setPage((previous) => paginateAgentAccessRows(filterAgentAccessRows(agentAccessRows(saved, usersBySub), query, groupLabel), previous).page);
    }
    closeRevokeDialog();
  }

  async function retryRead() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setReloading(true);
    onLock?.(true);
    try {
      await directory.mutate();
      const observed = await getAgentInvokeAuthorization(agent.record_id);
      await authorization.mutate(observed, { revalidate: false });
      setUnobserved(false);
      setError("");
      setNotice(t("agentAccess.reloaded"));
    } catch {
      setError(t("agentAccess.loadError"));
    } finally {
      saving.current = false;
      setBusy(false);
      setReloading(false);
      onLock?.(false);
    }
  }

  const loading = authorization.isLoading || authorization.isValidating || reloading
    || directory.isLoading || directory.isValidating;
  const progress = loading && <AccessLoadingProgress label={t("agentAccess.loading")} />;

  if (authorization.isLoading && !auth) {
    return <div className="grid gap-5 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">{selector}<div>
      {progress}
      {authorization.error && <LoadError message={t("agentAccess.loadError")} />}
      <LoadingRows label={t("agentAccess.loading")} count={3} />
    </div></div>;
  }
  if (!auth) {
    return <div className="grid gap-5 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">{selector}<div className="space-y-3">
      {progress}
      <LoadError message={t("agentAccess.loadError")} />
      <Button variant="outline" disabled={busy} onClick={retryRead}>{t("agentAccess.retry")}</Button>
    </div></div>;
  }

  return (
    <div className="min-w-0 space-y-6">
      {progress}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
      {selector}
      <div className="min-w-0 space-y-4">
      {/* 선택 Agent — 이름 아래 설명·소유자 이름·email. */}
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-lg font-semibold tracking-tight">{agent.name}</h2>
          <span className="text-xs text-muted-foreground">v{agent.version}</span>
        </div>
        {agent.description && (
          <p className="mt-1 max-w-3xl break-keep text-sm text-muted-foreground">
            {agent.description}
          </p>
        )}
        <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-1 text-[12.5px]">
          <div className="flex items-center gap-1.5">
            <dt className="text-muted-foreground">{t("agentAccess.ownerLabel")}</dt>
            <dd className="font-medium">{ownerName}</dd>
          </div>
          {ownerEmail && (
            <div className="flex items-center gap-1.5">
              <dt className="text-muted-foreground">{t("agentAccess.ownerEmailLabel")}</dt>
              <dd className="min-w-0 break-all">{ownerEmail}</dd>
            </div>
          )}
        </dl>
      </div>

      {/* 사용자/그룹 탭 */}
      <div>
        <div className="mb-3 flex gap-1 border-b border-border">
          <TabButton active={tab === "user"} disabled={disabled} onClick={() => setTab("user")}>
            {t("agentAccess.tab.users")}
          </TabButton>
          <TabButton active={tab === "group"} disabled={disabled} onClick={() => setTab("group")}>
            {t("agentAccess.tab.groups")}
          </TabButton>
        </div>

        {/* 추가 허용 패널 */}
        <AddPanel
          tab={tab}
          auth={auth}
          directoryLoading={directory.isLoading}
          busy={disabled}
          onAdd={async (subs, groups) => {
            const saved = await persist({ kind: "add", principals: subs, groups });
            if (!saved) return { principals: subs, groups };
            const diff = diffDesiredAgainstServer(saved, subs, groups, [], []);
            const incomplete = diff.unreflectedPrincipals.length > 0 || diff.unreflectedGroups.length > 0;
            if (incomplete) setError(writeError.current
              ? `${apiMessage(writeError.current, t("agentAccess.saveFailed"))} ${t("agentAccess.addUnreflected")}`
              : t("agentAccess.addUnreflected"));
            else setNotice(t("agentAccess.added"));
            return { principals: diff.unreflectedPrincipals, groups: diff.unreflectedGroups };
          }}
        />
      </div>
      </div>
      </div>

        {notice && (
          <p role="status" className="mt-3 text-[12.5px] text-emerald-700">
            {notice}
          </p>
        )}
        {(error || authorization.error || unobserved) && (
          <div className="flex flex-wrap items-center gap-3"><InlineError message={error || t("agentAccess.loadError")} />
            {(unobserved || authorization.error) && <Button variant="outline" disabled={busy} onClick={retryRead}>{t("agentAccess.retry")}</Button>}
          </div>
        )}
        {directory.error && <div className="flex flex-wrap items-center gap-3">
          <InlineError message={t("agentAccess.directoryFailed")} />
          <Button variant="outline" disabled={busy} onClick={() => void directory.mutate()}>{t("agentAccess.retryDirectory")}</Button>
        </div>}

        {/* 목록 + 검색 + pagination */}
        <section className="rounded-xl border border-border bg-card p-4" aria-label={t("agentAccess.list.title")}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <SectionHeading
              title={t("agentAccess.list.title")}
              description=""
            />
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs text-muted-foreground">{t("agentAccess.totalCount", { count: paged.total })}</span>
              <span className="text-xs text-muted-foreground">{t("toolAccess.redesign.selectedCount", { count: selectedRows.length })}</span>
              <Button variant="destructive" size="sm" disabled={disabled || selectedRows.length === 0}
                onClick={() => { if (!disabled) { setPending([...selectedRows]); onLock?.(true); } }}>
                {t("toolAccess.redesign.revokeSelected")}
              </Button>
            </div>
          </div>
            <div className="mb-3 w-full sm:max-w-sm">
              <Input
                aria-label={t("agentAccess.listSearchLabel")}
                value={query}
                onChange={(event) => { setQuery(event.target.value); setPage(0); }}
                placeholder={t("agentAccess.listSearchPlaceholder")}
              />
            </div>

          {paged.total === 0 ? (
            <EmptyState
              title={t("agentAccess.list.emptyTitle")}
              description={t("agentAccess.list.emptyDescription")}
            />
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {paged.rows.map((row) => (
                <li
                  key={`${row.kind}:${row.id}`}
                  className="flex min-w-0 items-center justify-between gap-3 px-3 py-2.5"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input type="checkbox" className="size-4 shrink-0 accent-primary"
                      disabled={disabled || row.kind === "owner"}
                      checked={row.kind !== "owner" && selected.has(rowKey(row))}
                      aria-label={t("toolAccess.history.selectSubject", { subject: labelOf(row) })}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(rowKey(row)); else next.delete(rowKey(row));
                          return next;
                        });
                      }} />
                    {row.kind === "owner" ? (
                      <Badge variant="type" className="shrink-0 bg-blue-100 text-blue-800">
                        {t("agentAccess.row.owner")}
                      </Badge>
                    ) : row.kind === "group" ? (
                      <Badge variant="outline" className="shrink-0">
                        {t("agentAccess.row.group")}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="shrink-0">
                        {t("agentAccess.row.user")}
                      </Badge>
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium">
                        {row.kind === "group"
                          ? groupLabel(row.id)
                          : row.user
                            ? userDisplayName(row.user, locale) || row.user.email
                            : directory.isLoading
                              ? t("agentAccess.userLoading")
                              : row.kind === "owner" && ownerEmail
                                ? ownerEmail
                                : t("agentAccess.userUnknown")}
                      </span>
                      {row.kind !== "group" && row.user?.email && (
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {row.user.email}
                        </span>
                      )}
                      {(row.kind !== "group" && !row.user || row.kind === "group" && !selectableInvokeGroups(availableGroups ?? []).includes(row.id)) && (
                        <span className="block break-all text-[11px] text-muted-foreground">{row.id}</span>
                      )}
                      <span className="block text-[11px] text-muted-foreground">
                        {row.kind === "owner" ? t("agentAccess.source.owner")
                          : row.kind === "group" ? t(!availableGroups ? "departments.unknown" : selectableInvokeGroups(availableGroups).includes(row.id) ? "agentAccess.source.group" : "departments.historical")
                          : t("agentAccess.source.direct")}
                        {row.kind === "principal" && groupsStillGranting(row.user, auth.allowed_groups, availableGroups ?? []).length > 0
                          ? ` · ${t("agentAccess.source.inherited", { groups: groupsStillGranting(row.user, auth.allowed_groups, availableGroups ?? []).map(groupLabel).join(", ") })}`
                          : ""}
                      </span>
                    </span>
                  </span>
                  {row.kind === "owner" && (
                    <span className="max-w-20 shrink-0 text-right text-[11px] text-muted-foreground">
                      {t("agentAccess.ownerFixed")}
                    </span>
                  )}
                  {row.kind === "group" && (
                    <Button size="sm" variant="outline" disabled={disabled}
                      onClick={() => setMemberGroup(row.id)}>{t("agentAccess.members.open")}</Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {paged.pageCount > 1 && (
            <div className="mt-3 flex items-center justify-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={paged.page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                <Icon name="back" size={14} />
                {t("agentAccess.prevPage")}
              </Button>
              <span className="text-[12px] text-muted-foreground">
                {t("agentAccess.pageIndicator", {
                  page: paged.page + 1,
                  pageCount: paged.pageCount,
                })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={paged.page >= paged.pageCount - 1}
                onClick={() => setPage((p) => Math.min(paged.pageCount - 1, p + 1))}
              >
                {t("agentAccess.nextPage")}
              </Button>
            </div>
          )}
        </section>

      {/* 공통 회수 팝업 — 선택 목록 + '권한을 회수 하시겠습니까?' + 취소/회수만. */}
      <RevokeAccessDialog
        targets={pending?.map((row) => ({ id: rowKey(row), label: labelOf(row) })) ?? null}
        busy={busy}
        confirmDisabled={writeBlocked}
        onConfirm={confirmRevoke}
        onCancel={closeRevokeDialog}
      />
      {memberGroup !== null && <Modal open title={t("agentAccess.members.title", { group: groupLabel(memberGroup) })}
        onClose={() => setMemberGroup(null)}>
        {groupDirectory.isLoading ? <LoadingRows label={t("agentAccess.userLoading")} />
          : members === undefined
            ? <InlineError message={t("agentAccess.members.unobserved")} />
            : <ul className="max-h-80 divide-y divide-border overflow-auto">
              {(members ?? []).map((user) => (
                <li key={user.sub} className="py-3 text-sm">
                  <p className="font-medium">{userDisplayName(user, locale) || t("agentAccess.userUnknown")}</p>
                  <p className="break-all text-xs text-muted-foreground">{user.email}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {user.sub === auth.owner_principal_id ? t("agentAccess.source.owner")
                      : auth.allowed_principals.includes(user.sub) ? t("agentAccess.members.directAndGroup")
                        : t("agentAccess.source.inherited", { groups: groupLabel(memberGroup) })}
                  </p>
                </li>
              ))}
              {members?.length === 0 &&
                <li className="py-3 text-sm text-muted-foreground">{t("agentAccess.members.empty")}</li>}
            </ul>}
        <Link href="/admin/users" className="mt-4 inline-block text-sm text-primary underline underline-offset-4">
          {t("agentAccess.members.manageUsers")}
        </Link>
      </Modal>}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={active}
      className={
        active
          ? "border-b-2 border-primary px-3 py-2 text-sm font-semibold text-foreground"
          : "border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
      }
    >
      {children}
    </button>
  );
}

// Both access screens share search, checkbox selection, chips, and retry retention.
function AddPanel({ tab, auth, directoryLoading, busy, onAdd }: {
  tab: "user" | "group";
  auth: AgentInvokeAuthorization;
  directoryLoading: boolean;
  busy: boolean;
  onAdd: (subs: string[], groups: string[]) => Promise<{ principals: string[]; groups: string[] }>;
}) {
  const t = useTranslations("authorization");
  const availableGroups = auth.available_groups ?? [];
  const [pickedUsers, setPickedUsers] = useState<CognitoUser[]>([]);
  const [pickedGroups, setPickedGroups] = useState<string[]>([]);
  const submitting = useRef(false);
  // A subsequent read can settle an unknown write without sending it again.
  const usersToAdd = pickedUsers.filter((user) =>
    user.sub !== auth.owner_principal_id && !auth.allowed_principals.includes(user.sub));
  const groupsToAdd = pickedGroups.filter((group) => selectableInvokeGroups(availableGroups).includes(group)).filter((group) => !auth.allowed_groups.includes(group));
  // Retire observed additions from state so a later revoke cannot resurrect them.
  if (usersToAdd.length !== pickedUsers.length) setPickedUsers(usersToAdd);
  if (groupsToAdd.length !== pickedGroups.length) setPickedGroups(groupsToAdd);
  const count = tab === "user" ? usersToAdd.length : groupsToAdd.length;

  async function submitAdd() {
    if (!count || busy || submitting.current) return;
    submitting.current = true;
    try {
      const result = await onAdd(
        tab === "user" ? usersToAdd.map((user) => user.sub) : [],
        tab === "group" ? groupsToAdd : [],
      );
      if (tab === "user") setPickedUsers((previous) => previous.filter((user) => result.principals.includes(user.sub)));
      else setPickedGroups(result.groups);
    } finally {
      submitting.current = false;
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
      <SectionHeading title={t(tab === "user" ? "agentAccess.add.usersTitle" : "agentAccess.add.groupsTitle")} description="" />
      {tab === "user" ? (
        <MultiUserPicker selected={usersToAdd} onChange={setPickedUsers} disabled={busy}
          disabledReason={(user) => user.sub === auth.owner_principal_id
            ? t("agentAccess.add.ownerAlready")
            : auth.allowed_principals.includes(user.sub) ? t("agentAccess.add.alreadyAllowed") : undefined} />
      ) : (
        <MultiGroupPicker selected={groupsToAdd} onChange={setPickedGroups} disabled={busy}
          options={selectableInvokeGroups(availableGroups ?? []).map((id) => ({
            id, label: translateToolGrantGroup(t, id), disabled: auth.allowed_groups.includes(id),
          }))} />
      )}
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={!count || busy} onClick={submitAdd}>
          {busy ? t("agentAccess.add.saving") : t("agentAccess.add.submitCount", { count })}
        </Button>
        {directoryLoading && <span className="text-xs text-muted-foreground">{t("agentAccess.userLoading")}</span>}
      </div>
    </div>
  );
}
