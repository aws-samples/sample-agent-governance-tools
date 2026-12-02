"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input, Select } from "@/components/ui/input";
import {
  ALL_USERS_SWR_KEY,
  getCatalog,
  listAllCognitoUsers,
  listAuditTimeline,
  type AuditDecision,
  type AuditTimelineFilters,
  type AuditTimelinePage,
} from "@/lib/api";
import {
  AUDIT_EXPORT_MAX_PAGES,
  AUDIT_EXPORT_MAX_ROWS,
  AuditCoverageUnknownError,
  agentDisplay,
  agentKind,
  agentKindKey,
  auditEventTypeDisplay,
  auditEventsCsv,
  auditFindingLines,
  auditOperationDisplay,
  auditToolUsageCell,
  auditToolUsageIndex,
  collectAuditExport,
  defaultAuditRange,
  formatKst,
  invocationOutcomeDisplay,
  kstInputToUtc,
  principalDisplay,
  timelineListState,
  type AuditToolUsage,
} from "@/lib/auditCalls";
import { cn } from "@/lib/ui";

const PAGE_SIZE = 50;

type FilterDraft = {
  from: string;
  to: string;
  decision: "" | AuditDecision;
  agentId: string;
  principalId: string;
};

type InitialFilterState = {
  draft: FilterDraft;
  applied: AuditTimelineFilters;
};

function initialFilterState(): InitialFilterState {
  const range = defaultAuditRange();
  return {
    draft: {
      ...range,
      decision: "",
      agentId: "",
      principalId: "",
    },
    applied: {
      from: kstInputToUtc(range.from),
      to: kstInputToUtc(range.to),
    },
  };
}

/**
 * 내보내기 결과 문구의 «톤» 이에요.
 *
 * ⚠️ 옛 판은 문구에 「실패」·「않았」·「잘렸」이 들어 있는지로 색을 정했어요 — 한국어 문자열이
 * 사실상 상태값이었던 거예요. 문구를 카탈로그로 옮기면 그 비교가 조용히 다 거짓이 되고 모든
 * 결과가 회색으로 떠요. 그래서 톤을 상태로 들고 다녀요.
 */
type ExportTone = "" | "info" | "warning" | "error";

type ExportState = {
  running: boolean;
  rows: number;
  pages: number;
  message: string;
  tone: ExportTone;
};

const EXPORT_IDLE: ExportState = {
  running: false,
  rows: 0,
  pages: 0,
  message: "",
  tone: "",
};

export function AuditCallsClient() {
  const t = useTranslations("adminAudit");
  const locale = useLocale();
  const [initial] = useState(initialFilterState);
  const [draft, setDraft] = useState(initial.draft);
  const [filters, setFilters] = useState(initial.applied);
  const [filterError, setFilterError] = useState("");
  const [exportState, setExportState] = useState<ExportState>(EXPORT_IDLE);

  const {
    data: pages,
    error,
    isLoading,
    isValidating,
    size,
    setSize,
  } = useSWRInfinite<AuditTimelinePage>(
    (pageIndex, previousPage) => {
      if (previousPage && !previousPage.next_cursor) return null;
      return [
        "admin/access/audit",
        filters.from,
        filters.to,
        filters.decision ?? "",
        filters.agent_id ?? "",
        filters.principal_id ?? "",
        pageIndex === 0 ? "" : previousPage?.next_cursor ?? "",
      ] as const;
    },
    (key) =>
      listAuditTimeline({
        from: key[1] as string,
        to: key[2] as string,
        decision: key[3] ? (key[3] as AuditDecision) : undefined,
        agent_id: (key[4] as string) || undefined,
        principal_id: (key[5] as string) || undefined,
        cursor: (key[6] as string) || undefined,
        limit: PAGE_SIZE,
      }),
    { revalidateFirstPage: false },
  );

  const {
    data: users = [],
    error: usersError,
    isLoading: usersLoading,
  } = useSWR(
    ALL_USERS_SWR_KEY,
    listAllCognitoUsers,
  );
  const usersBySub = useMemo(
    () => new Map(users.map((user) => [user.sub, user])),
    [users],
  );
  const {
    data: agentCatalog,
    error: agentsError,
    isLoading: agentsLoading,
  } = useSWR("catalog/agents/all-for-audit-calls", () =>
    getCatalog("Agent", 0, 100),
  );
  const agentsById = useMemo(
    () =>
      new Map(
        (agentCatalog?.items ?? []).map((agent) => [
          agent.record_id,
          agent.name,
        ]),
      ),
    [agentCatalog],
  );
  const items = useMemo(
    () => pages?.flatMap((page) => page.items) ?? [],
    [pages],
  );
  // 도구 요약은 `event_id` 로 붙는 사이드카예요 (`AGENT_INVOKE` 행에만 있어요).
  const { byEventId: toolUsageByEvent, serverReported: toolUsageReported } =
    useMemo(() => auditToolUsageIndex(pages ?? []), [pages]);
  const unknownCoverage = pages?.find(
    (page) => page.coverage.status === "unknown",
  )?.coverage;
  const backfilledFrom = pages
    ?.map((page) => page.coverage.backfilled_from)
    .find((value): value is string => Boolean(value));
  const nextCursor = pages?.at(-1)?.next_cursor ?? null;
  const viewPage: AuditTimelinePage = {
    items,
    next_cursor: nextCursor,
    coverage: unknownCoverage ?? {
      status: "ok",
      reason: "",
      backfilled_from: backfilledFrom ?? null,
      backfill_status: "completed",
    },
  };
  const listState = timelineListState(viewPage);

  function applyFilters(event: React.FormEvent) {
    event.preventDefault();
    // ⚠️ 실패 «종류» 는 예외 문구가 아니라 갈래로 갈라요 — 문구는 카탈로그에 있어요.
    let from: string;
    let to: string;
    try {
      from = kstInputToUtc(draft.from);
      to = kstInputToUtc(draft.to);
    } catch {
      setFilterError(t("calls.filter.badDateTime"));
      return;
    }
    if (new Date(from) >= new Date(to)) {
      setFilterError(t("calls.filter.rangeOrder"));
      return;
    }
    setFilterError("");
    setExportState(EXPORT_IDLE);
    setFilters({
      from,
      to,
      decision: draft.decision || undefined,
      agent_id: draft.agentId.trim() || undefined,
      principal_id: draft.principalId.trim() || undefined,
    });
    void setSize(1);
  }

  async function exportCsv() {
    setExportState({ ...EXPORT_IDLE, running: true });
    try {
      const result = await collectAuditExport(filters, listAuditTimeline, {
        maxRows: AUDIT_EXPORT_MAX_ROWS,
        onProgress: (rows, pages) =>
          setExportState({ running: true, rows, pages, message: "", tone: "" }),
      });
      const csv = auditEventsCsv(
        t,
        result.items,
        usersBySub,
        agentsById,
        result.toolUsage,
        result.toolUsageReported,
      );
      const blob = new Blob([`\uFEFF${csv}`], {
        type: "text/csv;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `audit-calls-${new Date().toISOString().slice(0, 10)}${
        result.truncated ? "-truncated" : ""
      }.csv`;
      link.click();
      URL.revokeObjectURL(url);
      setExportState({
        running: false,
        rows: result.items.length,
        pages: result.pages,
        message: result.truncated
          ? t("calls.export.truncated", {
              pages: result.pages.toLocaleString(),
              rows: result.items.length.toLocaleString(),
            })
          : t("calls.export.done", {
              rows: result.items.length.toLocaleString(),
            }),
        tone: result.truncated ? "warning" : "info",
      });
    } catch (caught) {
      const message =
        caught instanceof AuditCoverageUnknownError
          ? t("calls.export.coverageUnknown")
          : t("calls.export.failed");
      setExportState({ running: false, rows: 0, pages: 0, message, tone: "error" });
    }
  }

  return (
    <div className="min-w-0">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{t("calls.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("calls.subtitle")}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={
              exportState.running ||
              isLoading ||
              usersLoading ||
              agentsLoading
            }
            onClick={() => void exportCsv()}
          >
            <Icon name="download" size={15} />
            {exportState.running
              ? t("calls.export.preparing", {
                  pages: exportState.pages.toLocaleString(),
                  rows: exportState.rows.toLocaleString(),
                })
              : t("calls.export.button")}
          </Button>
          {exportState.message && (
            <p
              className={cn(
                "max-w-sm text-right text-xs",
                exportState.tone === "error"
                  ? "text-red-700"
                  : exportState.tone === "warning"
                    ? "text-amber-700"
                    : "text-muted-foreground",
              )}
              role="status"
            >
              {exportState.message}
            </p>
          )}
          {!exportState.message && !exportState.running && (
            <p className="text-xs text-muted-foreground">
              {t("calls.export.limit", {
                pages: AUDIT_EXPORT_MAX_PAGES.toLocaleString(),
                rows: AUDIT_EXPORT_MAX_ROWS.toLocaleString(),
              })}
            </p>
          )}
        </div>
      </header>

      <form
        onSubmit={applyFilters}
        className="mb-4 grid gap-3 border-y border-border py-4 md:grid-cols-2 xl:grid-cols-[minmax(180px,1fr)_minmax(180px,1fr)_140px_minmax(160px,1fr)_minmax(180px,1fr)_auto]"
      >
        <FilterField label={t("calls.filter.from")} htmlFor="audit-from">
          <Input
            id="audit-from"
            type="datetime-local"
            step={1}
            required
            value={draft.from}
            onChange={(event) =>
              setDraft((current) => ({ ...current, from: event.target.value }))
            }
          />
        </FilterField>
        <FilterField label={t("calls.filter.to")} htmlFor="audit-to">
          <Input
            id="audit-to"
            type="datetime-local"
            step={1}
            required
            value={draft.to}
            onChange={(event) =>
              setDraft((current) => ({ ...current, to: event.target.value }))
            }
          />
        </FilterField>
        <FilterField label={t("calls.filter.decision")} htmlFor="audit-decision">
          <Select
            id="audit-decision"
            value={draft.decision}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                decision: event.target.value as FilterDraft["decision"],
              }))
            }
            className="w-full"
          >
            {/* value 는 백엔드로 가는 «데이터» 예요 — 라벨만 옮겨요. */}
            <option value="">{t("calls.filter.decisionAll")}</option>
            <option value="ALLOW">ALLOW</option>
            <option value="DENY">DENY</option>
          </Select>
        </FilterField>
        <FilterField label={t("calls.filter.agent")} htmlFor="audit-agent">
          <Input
            id="audit-agent"
            placeholder="Agent ID"
            value={draft.agentId}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                agentId: event.target.value,
              }))
            }
          />
        </FilterField>
        <FilterField label={t("calls.filter.principal")} htmlFor="audit-principal">
          <Input
            id="audit-principal"
            placeholder="principal sub"
            value={draft.principalId}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                principalId: event.target.value,
              }))
            }
          />
        </FilterField>
        <div className="flex items-end">
          <Button type="submit" className="w-full xl:w-auto">
            <Icon name="search" size={15} />
            {t("calls.filter.submit")}
          </Button>
        </div>
        {filterError && (
          <p className="text-sm text-red-700 md:col-span-2 xl:col-span-6">
            {filterError}
          </p>
        )}
      </form>

      {backfilledFrom && (
        <div className="mb-4 border-l-4 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t("calls.banner.notBackfilled", { time: formatKst(backfilledFrom, locale) })}
        </div>
      )}
      {usersError && (
        <div className="mb-4 border-l-4 border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          {t("calls.banner.usersJoinFailed")}
        </div>
      )}
      {agentsError && (
        <div className="mb-4 border-l-4 border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          {t("calls.banner.agentsJoinFailed")}
        </div>
      )}

      {isLoading ? (
        <LoadingRows />
      ) : error && !pages?.length ? (
        <Message tone="error">{t("calls.state.loadFailed")}</Message>
      ) : listState === "unknown" && items.length === 0 ? (
        <Message tone="warning">{t("calls.state.coverageChecking")}</Message>
      ) : listState === "empty" ? (
        <Message>{t("calls.state.empty")}</Message>
      ) : listState === "continuation" ? (
        <Message tone="neutral">{t("calls.state.continuation")}</Message>
      ) : (
        <AuditTable
          items={items}
          usersBySub={usersBySub}
          agentsById={agentsById}
          toolUsageByEvent={toolUsageByEvent}
          toolUsageReported={toolUsageReported}
        />
      )}

      {error && pages?.length ? (
        <p className="mt-3 text-sm text-red-700">
          {t("calls.state.nextPageFailed")}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {t("calls.shownCount", { count: items.length.toLocaleString() })}
        </p>
        {nextCursor && !unknownCoverage && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isValidating}
            onClick={() => void setSize(size + 1)}
          >
            {isValidating ? t("calls.loadingMore") : t("calls.loadMore")}
          </Button>
        )}
      </div>
    </div>
  );
}

function AuditTable({
  items,
  usersBySub,
  agentsById,
  toolUsageByEvent,
  toolUsageReported,
}: {
  items: AuditTimelinePage["items"];
  usersBySub: Map<string, Awaited<ReturnType<typeof listAllCognitoUsers>>[number]>;
  agentsById: ReadonlyMap<string, string>;
  toolUsageByEvent: ReadonlyMap<string, AuditToolUsage>;
  toolUsageReported: boolean;
}) {
  const t = useTranslations("adminAudit");
  const locale = useLocale();
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[1320px] text-left text-sm">
        <thead className="bg-muted/70 text-xs text-muted-foreground">
          <tr>
            <Th>{t("calls.table.timestamp")}</Th>
            <Th>{t("calls.table.eventType")}</Th>
            <Th>{t("calls.table.principal")}</Th>
            <Th>{t("calls.table.agent")}</Th>
            <Th>{t("calls.table.operation")}</Th>
            <Th>{t("calls.table.tools")}</Th>
            <Th>{t("calls.table.result")}</Th>
            <Th>{t("calls.table.reason")}</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {items.map((item) => {
            const principal = principalDisplay(t, item.principal_id, usersBySub);
            const agent = agentDisplay(t, item.agent_id, agentsById);
            const kind = agentKind(item.workload_id);
            const operation = auditOperationDisplay(t, item.operation_id);
            const eventType = auditEventTypeDisplay(t, item.event_type);
            const outcome = invocationOutcomeDisplay(t, item);
            const toolCell = auditToolUsageCell(
              t,
              item,
              toolUsageByEvent.get(item.event_id),
              toolUsageReported,
            );
            const findings = auditFindingLines(item);
            return (
              <tr key={item.event_id} className="hover:bg-muted/40">
                <Td className="whitespace-nowrap text-xs text-muted-foreground">
                  {formatKst(item.timestamp, locale)}
                </Td>
                <Td className="max-w-48">
                  <span
                    className={cn(
                      "inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium",
                      eventType.kind === "invoke"
                        ? "bg-cyan-100 text-cyan-800"
                        : eventType.kind === "admin"
                          ? "bg-violet-100 text-violet-800"
                          : eventType.kind === "security"
                            ? "bg-red-100 text-red-800"
                            : eventType.kind === "decision"
                              ? "bg-slate-100 text-slate-700"
                              : "bg-amber-100 text-amber-900",
                    )}
                    title={item.event_type}
                  >
                    {eventType.label}
                  </span>
                </Td>
                <Td className="max-w-64">
                  <div className="truncate font-medium">{principal.primary}</div>
                  <div
                    className="truncate text-xs text-muted-foreground"
                    title={item.principal_id}
                  >
                    {principal.secondary}
                  </div>
                </Td>
                <Td className="max-w-64">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium" title={agent.primary}>
                        {agent.primary}
                      </div>
                      <div
                        className="truncate font-mono text-xs text-muted-foreground"
                        title={item.agent_id}
                      >
                        {agent.secondary}
                      </div>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium",
                        kind === "external"
                          ? "bg-amber-100 text-amber-800"
                          : kind === "managed"
                            ? "bg-blue-100 text-blue-800"
                            : // workload_id 가 비어 있으면 추측하지 않아요.
                              "bg-slate-100 text-slate-600",
                      )}
                      title={
                        kind === "unrecorded"
                          ? t("calls.table.workloadUnrecorded")
                          : item.workload_id
                      }
                    >
                      {t(agentKindKey(kind))}
                    </span>
                  </div>
                </Td>
                <Td className="max-w-80">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{operation.label}</span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[11px] font-medium",
                        operation.kind === "admin"
                          ? "bg-violet-100 text-violet-800"
                          : operation.kind === "agent"
                            ? "bg-cyan-100 text-cyan-800"
                            : "bg-slate-100 text-slate-700",
                      )}
                    >
                      {operation.kind === "admin"
                        ? t("calls.table.operationKind.admin")
                        : operation.kind === "agent"
                          ? t("calls.table.operationKind.agent")
                          : t("calls.table.operationKind.other")}
                    </span>
                  </div>
                  {outcome && (
                    <div
                      className={cn(
                        "mt-1 text-xs",
                        outcome.tone === "success"
                          ? "text-emerald-700"
                          : outcome.tone === "failure"
                            ? "text-red-700"
                            : "text-amber-800",
                      )}
                    >
                      {outcome.label}
                    </div>
                  )}
                </Td>
                <Td className="max-w-72 text-xs">
                  {toolCell.kind === "tools" ? (
                    <ul className="space-y-1">
                      {toolCell.tools.map((tool) => (
                        <li key={tool.fullName} title={tool.fullName}>
                          <span className="font-mono font-medium">
                            {tool.toolName}
                          </span>
                          <span className="text-muted-foreground">
                            {" "}
                            ×{tool.callCount}
                          </span>
                          {tool.errorCount > 0 && (
                            <span className="text-red-700">
                              {" "}
                              {t("calls.table.errorCount", {
                                count: tool.errorCount,
                              })}
                            </span>
                          )}
                          {tool.targetName && (
                            <div className="truncate text-[11px] text-muted-foreground">
                              {tool.targetName}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div
                      className={cn(
                        toolCell.kind === "unknown"
                          ? "text-amber-800"
                          : "text-muted-foreground",
                      )}
                    >
                      {toolCell.label}
                    </div>
                  )}
                  {toolCell.kind === "unknown" && toolCell.detail && (
                    <div className="mt-1 text-[11px] text-amber-800">
                      {toolCell.detail}
                    </div>
                  )}
                  {toolCell.kind === "unknown" && toolCell.tools.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                      {toolCell.tools.map((tool) => (
                        <li key={tool.fullName} title={tool.fullName}>
                          <span className="font-mono">{tool.toolName}</span> ×
                          {tool.callCount}
                        </li>
                      ))}
                    </ul>
                  )}
                </Td>
                <Td>
                  <span
                    className={cn(
                      "inline-flex rounded px-2 py-0.5 text-xs font-semibold",
                      item.decision === "ALLOW"
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-red-100 text-red-800",
                    )}
                  >
                    {item.decision}
                  </span>
                </Td>
                <Td className="max-w-56 break-words text-xs">
                  <div>{item.reason || "-"}</div>
                  {findings.length > 0 && (
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-amber-800">
                      {findings.map((finding, index) => (
                        <li key={`${index}:${finding}`}>{finding}</li>
                      ))}
                    </ul>
                  )}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FilterField({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <label htmlFor={htmlFor} className="min-w-0">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 font-medium">{children}</th>;
}

function Td({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <td className={cn("px-3 py-3 align-top", className)}>{children}</td>;
}

function LoadingRows() {
  const t = useTranslations("adminAudit");
  return (
    <div className="space-y-2" aria-label={t("calls.loadingAria")}>
      {Array.from({ length: 6 }).map((_, index) => (
        <div
          key={index}
          className="h-14 animate-pulse rounded-md bg-muted/60"
        />
      ))}
    </div>
  );
}

function Message({
  children,
  tone = "neutral",
}: {
  children: React.ReactNode;
  tone?: "neutral" | "warning" | "error";
}) {
  return (
    <div
      className={cn(
        "border-y border-border px-4 py-12 text-center text-sm",
        tone === "error"
          ? "bg-red-50 text-red-800"
          : tone === "warning"
            ? "bg-amber-50 text-amber-900"
            : "text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}
