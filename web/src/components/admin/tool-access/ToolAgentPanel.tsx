"use client";

// Agent 탭 (④ AgentToolBinding 축). 이 도구를 승인받은/신청한 Agent 목록 + 승인·회수.
//
// ⚠️ grant 주체에 Agent 를 «신설하지 않아요**(ADR-0099 결정 7). 기존 경로만 써요:
//   - 목록: GET …/agent-bindings (역방향, 서버 8행 페이지네이션 + q) — `listToolAgentBindings`.
//   - 승인: `approveAgentToolBinding` (REQUESTED 행) 또는 선언된 도구의 신규 요청→승인.
//   - 회수: `putAgentToolBinding(..., "REVOKED", ...)`.
// 선언하지 않은 도구는 임의 부여하지 않아요 — 후보는 `getAgentToolCandidates` 가 «선언된»
// operation 만 돌려줘요. exact version 과 승인·정책 결과는 그 경로가 보존해요.

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";
import {
  approveAgentToolBinding,
  reconcileAgentToolBinding,
  getAgentToolCandidates,
  listAgentToolBindings,
  ADMIN_AGENT_CATALOG_SWR_KEY,
  listAllAccessAgents,
  listToolAgentBindings,
  putAgentToolBinding,
  type AssetCard,
  type ToolAgentBinding,
} from "@/lib/api";
import {
  isToolAgentBindingRevocable,
  serverPage,
  submitToolAgentRevocations,
  toolAgentBindingIdentity,
  toolAgentBindingTone,
  toolAgentRevokeRetryTargets,
  toolAgentApprovalIsObserved,
  approveDeclaredAgentTool,
  TOOL_ACCESS_PAGE_SIZE,
  type ToolAgentRevokeResult,
} from "@/lib/toolAccess";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { RevokeAccessDialog } from "@/components/admin/access/RevokeAccessDialog";
import { EmptyState, InlineError, LoadError, LoadingRows } from "@/components/admin/access/shared";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";
import { agentToolBindingErrorMessage } from "@/lib/agentToolBindingError";
import { cn } from "@/lib/ui";
import { ownerLabel } from "@/lib/principalLabel";
import { AccessLoadingProgress } from "@/components/admin/access/AccessLoadingProgress";

export function ToolAgentPanel({
  assetId,
  operationId,
  tool,
  busy,
  beginMutation,
  endMutation,
  unavailable = false,
}: {
  assetId: string;
  operationId: string;
  tool: string;
  busy: boolean;
  beginMutation: () => boolean;
  endMutation: () => void;
  unavailable?: boolean;
}) {
  const t = useTranslations("authorization");
  const locale = useLocale();

  const [page, setPage] = useState(1); // 서버 계약은 1-기반
  const [query, setQuery] = useState("");
  const listKey = `admin/tools/${assetId}/${operationId}/agent-bindings?p=${page}&q=${query}`;
  const { data, error, isLoading, isValidating, mutate } = useSWR(listKey, () =>
    listToolAgentBindings(assetId, operationId, {
      page,
      pageSize: TOOL_ACCESS_PAGE_SIZE,
      query,
    }), { keepPreviousData: false },
  );

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<ToolAgentBinding[] | null>(null);
  const [revokeResults, setRevokeResults] = useState<ToolAgentRevokeResult[]>([]);
  const [failure, setFailure] = useState("");
  const [revoking, setRevoking] = useState(false);

  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);

  const bindings = data?.bindings ?? [];
  const unobserved = !data || data.observed === false;
  const paged = data
    ? serverPage(bindings, data.total, data.page || page)
    : serverPage([], 0, page);

  const eligible = bindings.filter(isToolAgentBindingRevocable);
  const pickedCount = eligible.filter((b) => selected.has(toolAgentBindingIdentity(b))).length;

  function agentName(binding: ToolAgentBinding): string {
    const en = binding.agentNameEn;
    const ko = binding.agentName;
    return (locale.startsWith("en") ? en || ko : ko || en) || t("toolAccess.redesign.agent.nameUnknown");
  }
  function ownerName(binding: ToolAgentBinding): string {
    return ownerLabel({
      owner_name: binding.ownerName, owner_name_en: binding.ownerNameEn,
      owner_email: binding.ownerEmail, owner_label_reason: binding.ownerLabelReason,
    }, locale).primary ?? t("toolAccess.redesign.agent.ownerUnknown");
  }

  function openConfirm() {
    const snapshot = bindings.filter(
      (b) => selected.has(toolAgentBindingIdentity(b)) && isToolAgentBindingRevocable(b),
    );
    if (unavailable || error || isLoading || snapshot.length === 0 || !beginMutation()) return;
    setPending(snapshot);
  }
  function cancelConfirm() {
    setPending(null);
    endMutation();
  }

  async function confirmRevoke() {
    if (!current.current || !pending || revoking || unavailable || error || isLoading) return;
    setRevoking(true);
    setRevokeResults([]);
    setFailure("");
    try {
      const outcomes = await submitToolAgentRevocations(
        pending,
        (binding) =>
          putAgentToolBinding(
            binding.agent_record_id,
            binding.asset_id,
            binding.asset_version,
            binding.operation_id,
            "REVOKED",
            binding.request_justification || "",
          ),
        () => current.current,
      );
      if (current.current) {
        setRevokeResults(outcomes);
        setSelected(
          new Set(toolAgentRevokeRetryTargets(outcomes).map(toolAgentBindingIdentity)),
        );
      }
      await mutate();
    } catch (caught) {
      if (current.current) setFailure(agentToolBindingErrorMessage(t, caught));
    } finally {
      setPending(null);
      setRevoking(false);
      endMutation();
    }
  }

  const unresolved = toolAgentRevokeRetryTargets(revokeResults);
  const confirmed = revokeResults.length - unresolved.length;

  return (
    <div className="min-w-0 space-y-5">
      {/* 승인(추가) 패널 */}
      <ToolAgentApprovePanel
        assetId={assetId}
        operationId={operationId}
        tool={tool}
        busy={busy}
        unavailable={unavailable}
        beginMutation={beginMutation}
        endMutation={endMutation}
        onApproved={() => mutate()}
      />

      {/* 목록 */}
      <section className="space-y-3 rounded-lg border border-border p-3">
        {(isLoading || isValidating) && <AccessLoadingProgress label={t("toolAccess.redesign.agent.listTitle")} />}
        {error && <LoadError message={t("toolAccess.redesign.agent.loadError")} />}
        {failure && <InlineError message={failure} />}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">{t("toolAccess.redesign.agent.listTitle")}</h3>
          <div className="w-full sm:w-64">
            <Input
              aria-label={t("toolAccess.redesign.listSearchLabel")}
              value={query}
              disabled={busy}
              onChange={(event) => { setQuery(event.target.value); setPage(1); setSelected(new Set()); }}
              placeholder={t("toolAccess.redesign.agentListSearchPlaceholder")}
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
              disabled={busy || unavailable || isLoading || Boolean(error) || pickedCount === 0}
              onClick={openConfirm}
            >
              {t("toolAccess.redesign.revokeSelected")}
            </Button>
          </div>
        </div>

        {isLoading && !data ? (
          <LoadingRows label={t("toolAccess.redesign.agent.listTitle")} />
        ) : data ? (
          <>
            {unobserved && (
              <p role="alert" className="text-xs text-amber-800">
                {t("toolAccess.redesign.agent.listUnknown")}
              </p>
            )}
            {paged.total === 0 && !unobserved ? (
              <EmptyState
                title={t("toolAccess.redesign.agent.empty")}
                description={t("toolAccess.history.hint")}
              />
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {bindings.map((binding) => {
                  const key = toolAgentBindingIdentity(binding);
                  const tone = toolAgentBindingTone(binding);
                  const revocable = isToolAgentBindingRevocable(binding);
                  return (
                    <li key={key} className="flex min-w-0 items-start gap-3 px-3 py-2.5">
                      <input
                        type="checkbox"
                        aria-label={agentName(binding)}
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
                          <span className="truncate text-[13px] font-medium">{agentName(binding)}</span>
                          <span className="text-[11px] text-muted-foreground">v{binding.asset_version}</span>
                          <Badge
                            variant="type"
                            className={cn(
                              tone === "active"
                                ? "bg-emerald-100 text-emerald-700"
                                : tone === "pending"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-200 text-slate-700",
                            )}
                          >
                            {t(`toolAccess.redesign.agent.status.${tone}`)}
                          </Badge>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {t("toolAccess.redesign.agent.columnOwner")}: {ownerName(binding)}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {paged.pageCount > 1 && (
              <div className="flex items-center justify-center gap-2">
                <Button size="sm" variant="outline" disabled={busy || page <= 1} onClick={() => { setPage((p) => Math.max(1, p - 1)); setSelected(new Set()); }}>
                  <Icon name="back" size={14} />
                  {t("toolAccess.redesign.prevPage")}
                </Button>
                <span className="text-[12px] text-muted-foreground">
                  {t("toolAccess.redesign.pageIndicator", { page: paged.page + 1, pageCount: paged.pageCount })}
                </span>
                <Button size="sm" variant="outline" disabled={busy || paged.page >= paged.pageCount - 1} onClick={() => { setPage((p) => p + 1); setSelected(new Set()); }}>
                  {t("toolAccess.redesign.nextPage")}
                </Button>
              </div>
            )}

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
                <p>{t("toolAccess.redesign.agent.revokeSummary", { confirmed, total: revokeResults.length, tool })}</p>
                {unresolved.length > 0 && <p>{t("toolAccess.redesign.agent.retryHint")}</p>}
              </div>
            )}
          </>
        ) : null}
      </section>

      <RevokeAccessDialog
        confirmDisabled={unavailable || isLoading || Boolean(error)}
        targets={pending?.map((binding) => ({ id: toolAgentBindingIdentity(binding), label: agentName(binding) })) ?? null}
        busy={revoking}
        onConfirm={confirmRevoke}
        onCancel={cancelConfirm}
      />
    </div>
  );
}

// ── 승인(추가) 패널 ─────────────────────────────────────────────────────────
//
// Agent 를 검색해 다중 선택하고, «선언된» 도구만 승인해요. 각 후보는 candidates 를 조회해 이
// operation 을 선언했는지 확인하고, 미선언이면 비활성 + 「도구 미선언」 표시로 부여를 막아요.

function ToolAgentApprovePanel({
  assetId,
  operationId,
  tool,
  busy,
  beginMutation,
  endMutation,
  onApproved,
  unavailable = false,
}: {
  assetId: string;
  operationId: string;
  tool: string;
  busy: boolean;
  beginMutation: () => boolean;
  endMutation: () => void;
  onApproved: () => Promise<unknown>;
  unavailable?: boolean;
}) {
  const t = useTranslations("authorization");
  const apiMessage = useApiErrorMessage();
  const locale = useLocale();

  const { data, error, isLoading, isValidating } = useSWR(
    ADMIN_AGENT_CATALOG_SWR_KEY,
    listAllAccessAgents,
  );
  const agents = useMemo(() => data ?? [], [data]);
  const disabled = busy || unavailable || isLoading || Boolean(error);

  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]); // agent record_id
  const [summary, setSummary] = useState("");
  const [unresolvedCount, setUnresolvedCount] = useState(0);
  const [pendingPolicyCount, setPendingPolicyCount] = useState(0);
  const [blocked, setBlocked] = useState<{ agentId: string; reason: "not_declared" | "justification_required" }[]>([]);
  const [justification, setJustification] = useState("");
  const [failure, setFailure] = useState("");

  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return agents;
    return agents.filter((a) =>
      [a.name, a.description, a.owner_name, a.owner_name_en, a.owner_email].some(
        (v) => v && v.toLocaleLowerCase().includes(needle),
      ),
    );
  }, [agents, query]);

  function toggle(id: string, checked: boolean) {
    if (disabled) return;
    setPicked((cur) => (checked ? [...new Set([...cur, id])] : cur.filter((x) => x !== id)));
  }

  async function submitApprove() {
    if (!current.current || disabled || picked.length === 0 || !beginMutation()) return;
    setSummary("");
    setFailure("");
    setBlocked([]);
    let succeeded = 0;
    let alreadyApproved = 0;
    const failedIds: string[] = [];
    const pendingPolicyIds: string[] = [];
    const blockedResults: { agentId: string; reason: "not_declared" | "justification_required" }[] = [];
    try {
      for (const agentId of picked) {
        if (!current.current) break;
        try {
          const approved = await approveDeclaredAgentTool(
            { agentId, assetId, operationId, justification },
            { candidates: getAgentToolCandidates, bindings: listAgentToolBindings,
              request: putAgentToolBinding, approve: approveAgentToolBinding,
              reconcile: reconcileAgentToolBinding },
          );
          if (approved.kind === "blocked") blockedResults.push({ agentId, reason: approved.reason });
          else if (approved.kind === "pending_policy") pendingPolicyIds.push(agentId);
          else if (approved.kind === "already_approved") alreadyApproved++;
          else if (toolAgentApprovalIsObserved(approved.result)) succeeded++;
          else failedIds.push(agentId);
        } catch {
          failedIds.push(agentId);
        }
      }
      if (current.current) {
        setSummary(
          t("toolAccess.redesign.agent.summary", {
            tool, total: picked.length, succeeded, alreadyApproved, blocked: blockedResults.length,
            pendingPolicy: pendingPolicyIds.length, unresolved: failedIds.length,
          }),
        );
        setPicked([...blockedResults.map(result => result.agentId), ...pendingPolicyIds, ...failedIds]);
        setBlocked(blockedResults);
        setUnresolvedCount(failedIds.length);
        setPendingPolicyCount(pendingPolicyIds.length);
        // Local admission failures sent no writes and need no permission refresh.
        if (succeeded || alreadyApproved || pendingPolicyIds.length || failedIds.length) await onApproved();
      }
    } catch (caught) {
      if (current.current) setFailure(apiMessage(caught, t("toolAccess.requestFailed")));
    } finally {
      endMutation();
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-border p-3">
      {(isLoading || isValidating) && <AccessLoadingProgress label={t("toolAccess.redesign.agent.candidatesLoading")} />}
      {error && <LoadError message={t("toolAccess.redesign.agent.candidatesLoadError")} />}
      <div>
        <h3 className="text-[12.5px] font-semibold">{t("toolAccess.redesign.agent.addTitle")}</h3>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          {t("toolAccess.redesign.agent.addDescription")}
        </p>
      </div>

      <Input
        aria-label={t("toolAccess.redesign.agent.addTitle")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t("toolAccess.redesign.agentListSearchPlaceholder")}
      />

      {isLoading && !data ? (
        <LoadingRows label={t("toolAccess.redesign.agent.candidatesLoading")} count={2} />
      ) : !data ? null : filtered.length === 0 ? (
        <p className="text-[11.5px] text-muted-foreground">{t("toolAccess.redesign.agent.noCandidates")}</p>
      ) : (
        <fieldset className="max-h-48 space-y-0 overflow-auto rounded-lg border border-border">
          <legend className="sr-only">{t("toolAccess.redesign.agent.addTitle")}</legend>
          {filtered.map((agent: AssetCard) => (
            <label
              key={agent.record_id}
              className="flex min-w-0 items-center gap-3 border-b border-border px-3 py-2 text-[12px] last:border-b-0 hover:bg-accent"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                disabled={disabled}
                checked={picked.includes(agent.record_id)}
                onChange={(event) => toggle(agent.record_id, event.target.checked)}
              />
              <span className="min-w-0">
                <span className="block truncate font-medium">{agent.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  v{agent.version}
                  {" · "}{t("toolAccess.redesign.agent.columnOwner")}:{" "}
                  {ownerLabel(agent, locale).primary ?? t("toolAccess.redesign.agent.ownerUnknown")}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((id) => {
            const agent = agents.find((a) => a.record_id === id);
            return (
              <span
                key={id}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-card py-1 pl-2.5 pr-1 text-xs"
              >
                <span className="max-w-64 truncate">{agent?.name ?? id}</span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setPicked((cur) => cur.filter((x) => x !== id))}
                  className="rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label={t("toolAccess.multiUser.remove", { label: agent?.name ?? id })}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <label className="block space-y-1 text-xs">
        <span>{t("agentTools.row.justificationFieldLabel")}</span>
        <Input value={justification} disabled={disabled} onChange={(event) => setJustification(event.target.value)} />
        <span className="block text-muted-foreground">{t("toolAccess.redesign.agent.justificationHint")}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <Button size="sm" disabled={disabled || picked.length === 0} onClick={submitApprove}>
          {busy
            ? t("toolAccess.redesign.agent.approveProcessing")
            : t("toolAccess.redesign.agent.approveSelected", { count: picked.length })}
        </Button>
        {failure && <InlineError message={failure} />}
      </div>

      {summary && (
        <div role={unresolvedCount || blocked.length || pendingPolicyCount ? "alert" : "status"} className={cn(
          "rounded-md border px-3 py-2 text-[12.5px]",
          unresolvedCount || blocked.length || pendingPolicyCount ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-300 bg-emerald-50 text-emerald-900",
        )}>
          {summary}
          {unresolvedCount > 0 && <p>{t("toolAccess.redesign.agent.retryHint")}</p>}
          {pendingPolicyCount > 0 && <p>{t("toolAccess.redesign.agent.pendingPolicyHint")}</p>}
          {blocked.length > 0 && <ul className="mt-1 space-y-1">
            {blocked.map(result => <li key={result.agentId}>
              {t(`toolAccess.redesign.agent.blocked.${result.reason}`, {
                agent: agents.find(agent => agent.record_id === result.agentId)?.name ?? result.agentId,
              })}
            </li>)}
          </ul>}
        </div>
      )}
    </section>
  );
}
