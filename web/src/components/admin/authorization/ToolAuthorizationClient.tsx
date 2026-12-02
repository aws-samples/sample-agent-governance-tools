"use client";

import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useLocale, useTranslations } from "next-intl";
import {
  approveAuthorizationRequestForRequester,
  diagnoseAuthorizationRequest,
  listAuthorizationRequests,
  authorizationRequestQuery,
  authorizationPageBounds,
  type AuthorizationRequestOptions,
  type AuthorizationRequestPage,
  type AuthorizationRequestRow,
  type AuthorizationRequestDiagnosis,
  type ChainApprovalResult,
  type ChainTarget,
} from "@/lib/api";
import {
  AUTHORIZATION_COLUMNS,
  CHAIN_LAYERS,
  DEFAULT_SORT,
  defaultAuthorizationFilters,
  authorizationDateParts,
  authorizationRequestObservationKey,
  authorizationMutationAffectsRow,
  validRequesterDiagnosis,
  changeAuthorizationQuery,
  validateAuthorizationDates,
  actionLabel,
  agentColumnLabel,
  agentColumnNote,
  assetStateBadges,
  chainApprovalMessage,
  chainApprovalTone,
  defaultGrantPrincipal,
  isActionable,
  layerTone,
  nextAction,
  progressSteps,
  requesterName,
  stepFor,
  type ChainAction,
  type AssetStateBadgeTone,
  type LayerTone,
  type SortKey,
  type Translate,
  type AuthorizationFilters,
  type AuthorizationQueryChange,
  type AuthorizationQueryState,
} from "@/lib/authorizationChain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HelpPopover } from "@/components/ui/help-popover";
import { SensitivityDisclosure } from "@/components/admin/SensitivityDisclosure";
import {
  EmptyState,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
} from "@/components/admin/access/shared";
import { cn } from "@/lib/ui";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

// 도구 인가 승인 (/admin/tool-authorization) — ADR-0099(층 2개)·0146.
//
// **기존 «Tool binding 승인 큐»(/admin/agents/approvals)를 확장한 게 아니에요.** 그 화면은
// ④층 하나만 다루고, 이 화면은 두 층을 엮어요.
//
// 축이 다른 화면이 하나 더 있어요 — `/admin/tool-access` 는 **도구** 축으로 ⑦층을 CRUD 해요
// (「이 도구를 부를 수 있는 사람·그룹」). 이 화면은 **신청** 축이에요(「이 agent 의 이 신청을
// 승인할까」). 합치지 않아요 — ADR-0099 결정 7.
//
// IA-106·IA-107 (2026-09-21, handoff §2):
//   ① 목록 8건·페이지네이션, 우측 상단 「총 n건」(= 전체 검색 결과 `total_items`)
//   ② 검색 카드 안에 「검색 대상: 권한 요청건 / 전체」 + Agent·신청자·신청일, 우측 하단 [초기화][검색]
//   ③ 정렬 UI·별도 다시 조회 버튼 제거. 서버 기본 순서(requestedAt desc + agent asc) 유지.
//      같은 조건 검색도 세대 토큰으로 실제 재조회.
//   ④ 행 펼침·사람/그룹 선택 패널 제거. 조작은 requester-bound facade 하나 —
//      이 신청의 ④ 승인 + **저장된 원래 신청자**의 ⑦ grant 만. 임의 principal 입력 없음.
//
// 자산·agent·신청자는 **id 가 아니라 값**으로 보여줘요. record_id 는 사람이 구분할 수 없어요.

const CACHE_KEY = "admin/authorization-requests";
const PAGE_SIZE = 8;
const NO_ROWS: AuthorizationRequestRow[] = [];

type Observation = {
  key: string;
  attempt: number;
  generation: number;
  controller: AbortController;
  diagnosis?: AuthorizationRequestDiagnosis;
  failed?: boolean;
};

// Limit browser diagnosis requests to four across pages. Aborting a fetch drops
// its result; backend work may continue because the BFF does not forward abort.
// Cancelled queued work never reaches the API.
const diagnosisQueue: Array<() => void> = [];
let activeDiagnoses = 0;
function drainDiagnoses() {
  while (activeDiagnoses < 4 && diagnosisQueue.length) diagnosisQueue.shift()!();
}
function observeRequest(target: ChainTarget, signal: AbortSignal, priority = false): Promise<AuthorizationRequestDiagnosis> {
  return new Promise((resolve, reject) => {
    const start = () => {
      if (signal.aborted) {
        reject(new Error("Observation cancelled"));
        return;
      }
      activeDiagnoses++;
      void diagnoseAuthorizationRequest(target, undefined, signal)
        .then(resolve, reject)
        .finally(() => { activeDiagnoses--; drainDiagnoses(); });
    };
    if (priority) diagnosisQueue.unshift(start);
    else diagnosisQueue.push(start);
    drainDiagnoses();
  });
}

const subscribeToClient = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

export function ToolAuthorizationClient() {
  const locale = useLocale() === "en" ? "en" : "ko";
  const t = useTranslations("authorization");
  // SSR and hydration render the same shell, even across KST midnight. Only the
  // mounted browser reads the clock; its first request already includes the dates.
  const mounted = useSyncExternalStore(subscribeToClient, clientSnapshot, serverSnapshot);
  if (!mounted) {
    return (
      <div aria-busy="true">
        <AuthorizationLoadingProgress />
        <LoadingRows label={t("toolAuthorization.loading")} />
      </div>
    );
  }
  return <AuthorizationRequestBrowser key={locale} locale={locale} />;
}

function AuthorizationLoadingProgress() {
  const t = useTranslations("authorization");
  return (
    <div
      role="progressbar"
      aria-label={t("toolAuthorization.loading")}
      className="mb-4 flex h-8 items-center justify-center gap-1.5"
    >
      {[0, 1, 2, 3].map((dot) => (
        <span
          key={dot}
          aria-hidden="true"
          className="size-1.5 rounded-full bg-primary/75 motion-safe:animate-bounce motion-reduce:animate-none"
          style={{ animationDelay: `${dot * 140}ms` }}
        />
      ))}
    </div>
  );
}

function AuthorizationDateInput({
  field, value, disabled, invalid, onChange,
}: {
  field: "requestedFrom" | "requestedTo";
  value: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("authorization");
  const calendar = useRef<HTMLInputElement>(null);
  const [nativeFallback, setNativeFallback] = useState(false);
  const calendarId = `authorization-${field}-calendar`;
  const calendarLabel = t(`toolAuthorization.search.${field}Calendar`);
  // The native picker accepts valid dates only; invalid text stays available for
  // manual correction and the existing Search validation.
  const calendarValue = validateAuthorizationDates(value, "") === null ? value : "";

  useEffect(() => {
    if (nativeFallback) calendar.current?.focus();
  }, [nativeFallback]);

  function openCalendar() {
    if (disabled) return;
    const input = calendar.current;
    if (input && typeof input.showPicker === "function") {
      try {
        input.showPicker();
        return;
      } catch {
        // Unsupported contexts may reject showPicker despite exposing the method.
      }
    }
    setNativeFallback(true);
    if (nativeFallback) input?.focus();
  }

  return (
    <div className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2">
      <Input
        id={`authorization-${field}`}
        name={field}
        type="text"
        placeholder="YYYY-MM-DD"
        autoComplete="off"
        value={value}
        disabled={disabled}
        className="min-w-0 tabular-nums"
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={invalid}
        aria-describedby="authorization-date-error"
      />
      <Button
        type="button"
        variant="outline"
        className="w-10 shrink-0"
        style={{ paddingInline: 0 }}
        aria-label={calendarLabel}
        aria-controls={calendarId}
        disabled={disabled}
        onClick={openCalendar}
      >
        <svg aria-hidden="true" className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M16 3v4M8 3v4M3 11h18" />
          <path d="M8 15h2M14 15h2M8 18h2" />
        </svg>
      </Button>
      <Input
        ref={calendar}
        id={calendarId}
        type="date"
        value={calendarValue}
        disabled={disabled}
        aria-label={calendarLabel}
        aria-describedby="authorization-date-error"
        tabIndex={nativeFallback ? 0 : -1}
        className={nativeFallback ? "col-span-2 min-w-0" : "pointer-events-none absolute inset-0 opacity-0"}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function AuthorizationRequestBrowser({ locale }: { locale: "ko" | "en" }) {
  const [initialFilters] = useState(defaultAuthorizationFilters);
  const [query, changeQuery] = useReducer(changeAuthorizationQuery, {
    include: "requested",
    page: 1,
    sort: DEFAULT_SORT,
    filters: initialFilters,
    searchGeneration: 0,
  });
  const [draft, setDraft] = useState<AuthorizationFilters>(initialFilters);
  const options: AuthorizationRequestOptions = {
    include: query.include,
    page: query.page,
    pageSize: PAGE_SIZE,
    sortBy: query.sort.key,
    sortDir: query.sort.dir,
    locale,
    ...query.filters,
  };
  // 세대 토큰은 서버 쿼리에는 안 실리고(같은 URL) SWR 키에만 붙어요 — 같은 조건 재검색이
  // 캐시 히트로 끝나지 않게 하려는 거예요(IA-106: 별도 다시 조회 버튼 제거).
  const wireQuery = authorizationRequestQuery(options);
  const queryKey = `${CACHE_KEY}?${wireQuery}#${query.searchGeneration}`;
  return (
    <AuthorizationRequestResults
      // A query change unmounts the rows before the new ones render.
      key={queryKey}
      queryKey={queryKey}
      options={options}
      query={query}
      changeQuery={changeQuery}
      draft={draft}
      setDraft={setDraft}
    />
  );
}

function AuthorizationRequestResults({
  queryKey, options, query, changeQuery, draft, setDraft,
}: {
  queryKey: string;
  options: AuthorizationRequestOptions;
  query: AuthorizationQueryState;
  changeQuery: (change: AuthorizationQueryChange) => void;
  draft: AuthorizationFilters;
  setDraft: (filters: AuthorizationFilters) => void;
}) {
  const t = useTranslations("authorization");
  const { include } = query;
  const { mutate: mutateQueries } = useSWRConfig();
  const [searchError, setSearchError] = useState<"invalid" | "reversed" | null>(null);
  const [observationGenerations, setObservationGenerations] = useState<Record<string, number>>({});
  const [internalListRefresh, setInternalListRefresh] = useState(false);
  const listRefreshPending = useRef<Promise<unknown> | null>(null);
  const { data, error, isLoading, isValidating, mutate } = useSWR<AuthorizationRequestPage>(
    queryKey,
    () => listAuthorizationRequests(options),
    { keepPreviousData: false },
  );
  const rows = data?.requests ?? NO_ROWS;
  const visibleRows = useRef(rows);
  useEffect(() => { visibleRows.current = rows; }, [rows]);
  // Invalidate affected observations immediately after mutation, without putting
  // the clicked request's readback behind a full Registry/directory listing.
  function refresh(changed: AuthorizationRequestRow) {
    setObservationGenerations((current) => {
      const next = { ...current };
      for (const row of visibleRows.current) {
        if (authorizationMutationAffectsRow(row, changed)) {
          const key = rowKey(row);
          next[key] = (next[key] ?? 0) + 1;
        }
      }
      return next;
    });
    void mutateQueries(
        (key) => typeof key === "string" && key.startsWith(`${CACHE_KEY}?`) && key !== queryKey,
        undefined,
        { revalidate: false },
      ).catch(() => undefined);
  }
  // A valid post-mutation diagnosis is rendered first. The list then updates in
  // the background; unchanged rows retain their exact authorization observations.
  const refreshList = useCallback(() => {
    if (listRefreshPending.current) return;
    setInternalListRefresh(true);
    const pending = mutate().catch(() => undefined).finally(() => {
      listRefreshPending.current = null;
      setInternalListRefresh(false);
    });
    listRefreshPending.current = pending;
  }, [mutate]);
  const pagination = data?.pagination;
  const bounds = authorizationPageBounds(query.page, pagination?.total_pages ?? 0);
  const recoveringPage = pagination !== undefined && bounds.page !== query.page;
  // 렌더 중 dispatch 하지 않아요 — React 는 렌더 도중의 setState/dispatch 를 경고하고, 다른
  // 컴포넌트가 걸리면 예외로 올려요. 페이지 보정은 커밋 이후 effect 에서 해요.
  useEffect(() => {
    if (recoveringPage) changeQuery({ type: "page", page: bounds.page });
  }, [recoveringPage, bounds.page, changeQuery]);
  const loading = isLoading || recoveringPage;
  const controlsBusy = loading || isValidating;
  const hasFilters = Object.values(query.filters).some((value) => value.trim());

  function applySearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = validateAuthorizationDates(draft.requestedFrom, draft.requestedTo);
    setSearchError(invalid);
    if (invalid) return;
    // 「검색」 — 같은 조건이어도 세대를 올려 실제 재조회해요.
    changeQuery({
      type: "search",
      filters: { ...draft, agentName: draft.agentName.trim(), requester: draft.requester.trim() },
    });
  }

  return (
    <div className="min-w-0" aria-busy={controlsBusy}>
      <AuthorizationPageHeading
        title={t("toolAuthorization.page.title")}
        description={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {t("toolAuthorization.page.description")}
            <HelpPopover label={t("toolAuthorization.page.helpLabel")}>
              <p>
                {t.rich("toolAuthorization.page.help1", {
                  strong: (chunks) => <strong>{chunks}</strong>,
                })}
              </p>
              <p className="mt-2">{t("toolAuthorization.page.help2")}</p>
            </HelpPopover>
          </span>
        }
      />

      {/* IA-106: 검색 카드. 「검색 대상」(권한 요청건/전체)이 카드 «안» 에 있고, 우측 하단에
          [초기화][검색] 이에요. 정렬 드롭다운·별도 다시 조회 버튼은 없어요. */}
      <AuthorizationSearchFilters
        include={include} draft={draft} controlsBusy={controlsBusy} searchError={searchError}
        onSubmit={applySearch}
        onIncludeChange={(value) => changeQuery({ type: "include", include: value })}
        onDraftChange={(filters) => { setDraft(filters); setSearchError(null); }}
        onReset={() => {
          const defaults = defaultAuthorizationFilters();
          setDraft(defaults);
          setSearchError(null);
          changeQuery({ type: "reset", filters: defaults });
        }}
      />

      {controlsBusy && <AuthorizationLoadingProgress />}

      {/* 우측 상단 「총 n건」 — 전체 검색 결과 수(total_items). */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {data && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
            {t("toolAuthorization.counts.total", {
              total: pagination?.total_items ?? 0,
            })}
          </span>
        )}
      </div>

      {data && !data.directoryObserved && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {t("toolAuthorization.directoryUnobserved")}
        </div>
      )}
      {data?.registryObserved === false && (
        <div role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {t("toolAuthorization.registryUnobserved")}
        </div>
      )}
      {data?.counts.truncated && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {t("toolAuthorization.truncated", {
            limit: data.counts.limit,
            total: data.counts.totalBindings,
          })}
        </div>
      )}

      {loading ? (
        <LoadingRows label={t("toolAuthorization.loading")} />
      ) : error || (data && !pagination) ? (
        <LoadError message={t("toolAuthorization.loadError")} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={
            include === "requested"
              ? t("toolAuthorization.empty.requestedTitle")
              : hasFilters
              ? t("toolAuthorization.empty.searchTitle")
              : t("toolAuthorization.empty.allTitle")
          }
          description={
            include === "requested"
              ? t("toolAuthorization.empty.requestedDescription")
              : hasFilters
              ? t("toolAuthorization.empty.searchDescription")
              : t("toolAuthorization.empty.allDescription")
          }
        />
      ) : (
        <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-border">
          <table role="table" className="block w-full border-collapse text-left xl:table xl:table-fixed" aria-label={t("toolAuthorization.page.title")}>
            <thead role="rowgroup" className="hidden xl:table-header-group">
              <tr role="row" className="border-b border-border bg-muted/40">
                {AUTHORIZATION_COLUMNS.map((column) => (
                  <PlainTh key={column.key ?? "actions"} column={column} />
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup" className="block xl:table-row-group">
              {rows.map((row) => (
                <RequestRow
                  key={rowKey(row)} row={row} onChanged={refresh}
                  generation={observationGenerations[rowKey(row)] ?? 0} onReadback={refreshList}
                  refreshing={isValidating && !internalListRefresh}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pagination && !error && (
        <nav aria-label={t("toolAuthorization.pagination.label")} className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Button size="sm" variant="outline" disabled={controlsBusy || !bounds.hasPrevious} onClick={() => changeQuery({ type: "page", page: query.page - 1 })}>
            {t("toolAuthorization.pagination.previous")}
          </Button>
          <span aria-live="polite" className="text-sm text-muted-foreground">
            {t("toolAuthorization.pagination.page", { page: bounds.page, pages: bounds.totalPages, total: pagination.total_items })}
          </span>
          <Button size="sm" variant="outline" disabled={controlsBusy || !bounds.hasNext} onClick={() => changeQuery({ type: "page", page: query.page + 1 })}>
            {t("toolAuthorization.pagination.next")}
          </Button>
        </nav>
      )}
    </div>
  );
}

function rowKey(row: AuthorizationRequestRow): string {
  return JSON.stringify([row.agentId, row.assetId, row.assetVersion, row.operationId, row.requestedBy, row.requestedAt]);
}

// IA-106: 헤더는 정렬 클릭이 없어요 — 서버 기본 순서만 써요(정렬 UI 제거). 라벨만 그려요.
function PlainTh({ column }: { column: { key: SortKey | null; labelKey: string } }) {
  const t = useTranslations("authorization");
  const label = column.labelKey ? t(column.labelKey) : "";
  return (
    <th
      role="columnheader"
      scope="col"
      className="px-2 py-2 text-[11.5px] font-semibold text-muted-foreground [overflow-wrap:anywhere]"
    >
      {label}
      {column.key === "progress" && (
        <HelpPopover label={t("toolAuthorization.progressHelpLabel")}>
          {t.rich("toolAuthorization.progressHelp", {
            strong: (chunks) => <strong>{chunks}</strong>,
          })}
        </HelpPopover>
      )}
    </th>
  );
}

const TONE_CLASS: Record<LayerTone, string> = {
  ok: "bg-emerald-500 border-emerald-500",
  todo: "bg-white border-amber-500",
  blocked: "bg-red-500 border-red-500",
  // 관측하지 못한 상태는 초록도 빨강도 아니에요 (ADR-0037 §4).
  unknown: "bg-slate-300 border-slate-300",
};

const TONE_LABEL_KEYS: Record<LayerTone, string> = {
  ok: "toolAuthorization.tone.ok",
  todo: "toolAuthorization.tone.todo",
  blocked: "toolAuthorization.tone.blocked",
  unknown: "toolAuthorization.tone.unknown",
};

function toneLabel(t: Translate, tone: LayerTone): string {
  return t(TONE_LABEL_KEYS[tone] ?? TONE_LABEL_KEYS.unknown);
}

const ASSET_BADGE_CLASS: Record<AssetStateBadgeTone, string> = {
  neutral: "bg-slate-100 text-slate-700",
  ok: "bg-emerald-100 text-emerald-700",
  warn: "bg-amber-100 text-amber-800",
  unknown: "bg-slate-200 text-slate-700",
};

function RequestCell({
  labelKey, children, className,
}: { labelKey: string; children: ReactNode; className?: string }) {
  const t = useTranslations("authorization");
  return (
    <td role="cell" className={cn("block min-w-0 px-3 py-2.5 text-[12px] [overflow-wrap:anywhere] xl:table-cell xl:px-2", className)}>
      <span className="mb-1 block text-[11px] font-semibold text-muted-foreground xl:hidden">{t(labelKey)}</span>
      {children}
    </td>
  );
}

function RequestTimestamp({ value }: { value: string }) {
  const locale = useLocale();
  const parts = authorizationDateParts(value, locale);
  if (!parts) return <>—</>;
  return (
    <time dateTime={value}>
      <span className="block">{parts.date}</span>
      <span className="block">{parts.time}</span>
    </time>
  );
}

/**
 * 신청 한 행 — 펼침·모달이 없어요(IA-107). 조작은 이 행 안에서 requester-bound facade 하나예요:
 * 이 신청의 ④ 승인 + **저장된 원래 신청자**의 ⑦ grant. 관리자가 주체를 고르지 않아요.
 *
 * 표시된 페이지의 정확한 키 진단을 두 칸과 작업 버튼에 함께 적용.
 * 조회 실패·미확인은 회색 유지. 완료 표시는 원래 신청자에 대한 두 층 충족 관측 필요.
 */
function RequestRow({
  row,
  onChanged,
  generation,
  onReadback,
  refreshing,
}: {
  row: AuthorizationRequestRow;
  onChanged: (row: AuthorizationRequestRow) => void;
  generation: number;
  onReadback: () => void;
  refreshing: boolean;
}) {
  const t = useTranslations("authorization");
  const locale = useLocale();
  const apiMessage = useApiErrorMessage();
  const assetBadges = assetStateBadges(t, row);
  const assetObserved = row.assetObservation === "observed";
  const assetFound = assetObserved && row.assetFound === true;
  const grantDefault = defaultGrantPrincipal(t, row);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [result, setResult] = useState<ChainApprovalResult>();
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  const [observation, setObservation] = useState<Observation>();
  const readController = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const approving = useRef(false);
  const readbackPending = useRef(false);
  const observationKey = authorizationRequestObservationKey(row);
  const expectedRequester = row.requestedBy;
  const target = useMemo<ChainTarget>(() => ({
    agentId: row.agentId, assetId: row.assetId,
    assetVersion: row.assetVersion, operationId: row.operationId,
  }), [row.agentId, row.assetId, row.assetVersion, row.operationId]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      readController.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (busy || refreshing) return;
    const controller = new AbortController();
    readController.current = controller;
    const scope = { key: observationKey, attempt, generation, controller };
    const isReadback = readbackPending.current;
    void observeRequest(target, controller.signal, isReadback).then((diagnosis) => {
      if (controller.signal.aborted) return;
      // A partial or contradictory response cannot borrow the missing layer
      // from the list to authorize a write. Both layers must have one valid state.
      const matches = validRequesterDiagnosis(target, expectedRequester, diagnosis);
      setObservation(matches ? { ...scope, diagnosis } : { ...scope, failed: true });
      if (matches && isReadback) {
        readbackPending.current = false;
        onReadback();
      }
    }, () => {
      if (!controller.signal.aborted) setObservation({ ...scope, failed: true });
    });
    return () => controller.abort();
  }, [observationKey, expectedRequester, target, attempt, busy, generation, onReadback, refreshing]);

  const current = !busy && !refreshing && observation?.key === observationKey
    && observation.attempt === attempt && observation.generation === generation
    && !observation.controller.signal.aborted
    ? observation : undefined;
  const observed = current?.diagnosis;
  const steps = progressSteps(row, observed?.steps);
  const action = nextAction(row, observed?.steps);
  const statusOnly = grantDefault.mustPick || (!isActionable(action) && action !== "observe" && action !== "none");
  const complete = !statusOnly && observed?.ready === true
    && CHAIN_LAYERS.every(({ layer }) => stepFor(observed.steps, layer)?.state === "SATISFIED");
  const reading = !busy && !current;
  const needsRead = !observed || action === "observe" || (action === "none" && !complete);
  // Mutation acknowledgments describe attempted work. Only a fresh diagnosis can
  // turn either the action or the result message into a completion claim.
  const resultTone = result ? chainApprovalTone(result) : undefined;
  const feedback = result && {
    tone: resultTone !== "ok" ? resultTone : complete ? "ok" : current ? "warn" : "pending",
    message: resultTone !== "ok" || complete
      ? chainApprovalMessage(t, result)
      : t(current ? "toolAuthorization.observation.readbackIncomplete" : "toolAuthorization.observation.readbackPending"),
  };

  // requester-bound facade 만 불러요 — 주체 본문이 없어요. 신청자를 확정하지 못한 신청
  // (`mustPick`)은 서버가 `principal_unverifiable` 로 막을 것이라, 화면에서도 조작을 열지 않고
  // 「이 화면에서 처리 불가」로 안내해요(임의 principal 입력이 없으니까요).
  const canApprove = Boolean(observed) && isActionable(action) && !grantDefault.mustPick;
  const pendingApproval = reading && isActionable(action) && !grantDefault.mustPick;

  async function approve() {
    if (!alive.current || approving.current || !canApprove || readController.current?.signal.aborted) return;
    approving.current = true;
    readController.current?.abort();
    retry();
    setBusy(true);
    setFailure("");
    setResult(undefined);
    try {
      const result: ChainApprovalResult = await approveAuthorizationRequestForRequester(target);
      if (!alive.current) return;
      // HTTP 200 + `completed:false` 도 «성공/실패» 가 아니라 `steps` 로 그려요 —
      // 부분 실패는 멱등이라 같은 신청으로 다시 눌러 남은 단계만 이어서 해요.
      setResult(result);
    } catch (caught) {
      if (alive.current) setFailure(apiMessage(caught, t("toolAuthorization.requestFailed")));
    } finally {
      approving.current = false;
      if (alive.current) {
        readbackPending.current = true;
        onChanged(row);
        setBusy(false);
        // Reread even if SWR retained an identical list snapshot or approval failed
        // after writing one layer. Earlier GET responses cannot satisfy this attempt.
        retry();
      }
    }
  }

  return (
    <tr role="row" className="grid grid-cols-1 border-b border-border align-top sm:grid-cols-2 xl:table-row">
      <RequestCell labelKey="chain.column.agentName">
        <div className="font-medium" title={row.agentId}>
          {agentColumnLabel(row)}
        </div>
        {agentColumnNote(t, row) && (
          <div className="text-[11px] text-muted-foreground">
            {agentColumnNote(t, row)}
          </div>
        )}
      </RequestCell>
      <RequestCell labelKey="chain.column.assetName">
        <div className="font-medium">{assetFound ? row.assetName : row.assetId}</div>
        <div className="text-[11px] text-muted-foreground">
          {!assetObserved
            ? t("toolAuthorization.row.registryUnobserved")
            : assetFound
              ? `v${row.assetVersion}`
              : t("toolAuthorization.row.registryMissing")}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {assetBadges.map((badge) => (
            <Badge
              key={badge.axis}
              variant="type"
              className={cn("max-w-full whitespace-normal text-[10px]", ASSET_BADGE_CLASS[badge.tone])}
              title={badge.detail}
            >
              {badge.label}
            </Badge>
          ))}
        </div>
      </RequestCell>
      <RequestCell labelKey="chain.column.operationId">
        <div className="font-mono text-[12px] font-semibold">{row.operationId}</div>
        {/* 행 펼침 없이도 민감도 + 출처/rationale 를 compact 하게 보존해요 (IA-107, 인수인계
            §공통: 「권한 출처 표시 유지」). `SensitivityDisclosure` 가 등급 배지(또는 미관측
            배지)와 출처 문장을 함께 그려요 — 자산 없이 이 한 곳이 근거예요(ADR-0037 §4). */}
        <div className="mt-1">
          <SensitivityDisclosure
            sensitivity={row.sensitivity}
            source={row.sensitivitySource}
            status={row.sensitivityStatus}
          />
        </div>
      </RequestCell>
      <RequestCell labelKey="chain.column.requestJustification" className="leading-relaxed">
        <span className="whitespace-pre-wrap">{row.requestJustification || <span className="text-muted-foreground">—</span>}</span>
      </RequestCell>
      <RequestCell labelKey="chain.column.requester">
        <div className="font-medium">{requesterName(row, locale) || (
          <span className="text-muted-foreground">
            {row.requesterObservation === "NOT_IN_DIRECTORY"
              ? t("toolAuthorization.row.systemGenerated")
              : "—"}
          </span>
        )}</div>
        <div className="text-[11.5px] text-muted-foreground">{row.requestedByEmail || "—"}</div>
      </RequestCell>
      <RequestCell labelKey="chain.column.requestedAt" className="text-[11.5px] text-muted-foreground">
        <RequestTimestamp value={row.requestedAt} />
      </RequestCell>
      <RequestCell labelKey="chain.column.approvedAt" className="text-[11.5px] text-muted-foreground">
        <RequestTimestamp value={row.approvedAt} />
      </RequestCell>
      <RequestCell labelKey="chain.column.progress">
        <ProgressChain steps={steps} />
      </RequestCell>
      <RequestCell labelKey="toolAuthorization.row.actions" className="xl:text-right">
        <div className="flex flex-col items-stretch gap-1.5 xl:items-end">
          {statusOnly && <RequestStatusNote t={t} action={action} mustPick={grantDefault.mustPick} />}
          {complete ? (
            <Button size="sm" disabled variant="outline">
              {t("toolAuthorization.observation.complete")}
            </Button>
          ) : canApprove || pendingApproval ? (
            <Button
              size="sm"
              onClick={approve}
              disabled={busy || !canApprove}
              className="h-auto min-h-8 max-w-full whitespace-normal py-1.5"
            >
              {busy ? t("toolAuthorization.panel.processing") : actionLabel(t, action)}
            </Button>
          ) : needsRead ? (
            <Button size="sm" variant="outline" disabled={reading || busy} onClick={retry}>
              {busy ? t("toolAuthorization.panel.processing")
                : reading ? t("toolAuthorization.observation.loading") : t("toolAuthorization.observation.retry")}
            </Button>
          ) : !statusOnly ? (
            <RequestStatusNote t={t} action={action} mustPick={grantDefault.mustPick} />
          ) : null}
          {pendingApproval && <p role="status" className="text-[11px] text-muted-foreground">{t("toolAuthorization.observation.loading")}</p>}
          {current?.failed && <p className="text-[11px] text-muted-foreground" role="status">{t("toolAuthorization.observation.failed")}</p>}
          {/* 도구 축으로 건너가는 딥링크 — 조작 가능 여부와 무관하게 떠 있어요. 신청자에게
              부여가 끝난 뒤 관리자가 「다른 사람에게도 부여」·「회수」를 찾는 곳이에요
              (도구 축 `/admin/tool-access`, ADR-0099 결정 7). */}
          <a
            className="text-[11px] font-medium text-[#1d4ed8] underline underline-offset-2"
            href={`/admin/tool-access?asset=${encodeURIComponent(row.assetId)}&tool=${encodeURIComponent(row.operationId)}`}
          >
            {t("toolAuthorization.panel.manageGrantsLink")}
          </a>
          {failure && <InlineError message={failure} />}
          {feedback && (
            <div
              role={feedback.tone === "warn" ? "alert" : "status"}
              className={cn(
                "rounded-md border px-2 py-1.5 text-[11.5px]",
                feedback.tone === "ok"
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                  : feedback.tone === "pending"
                    ? "border-blue-300 bg-blue-50 text-blue-900"
                    : "border-amber-300 bg-amber-50 text-amber-900",
              )}
            >
              {feedback.message}
            </div>
          )}
        </div>
      </RequestCell>
    </tr>
  );
}

/**
 * 조작할 수 없는 신청의 안내 문구.
 *
 * `mustPick`(신청자 미확정)일 때가 핵심이에요 — 이 화면은 임의 principal 을 받지 않으니,
 * 「부여 대상을 고르라」가 아니라 「이 화면에서 처리 불가」로 안내하고 도구 축 링크로 보내요.
 * 나머지(미승인 자산·버전 미관측·orphan 등)는 `actionLabel` 이 이미 사유를 말해요.
 */
function RequestStatusNote({
  t, action, mustPick,
}: {
  t: Translate;
  action: ChainAction;
  mustPick: boolean;
}) {
  const alerts: ChainAction[] = ["revoke_orphan", "asset_not_approved", "asset_observation_unknown"];
  const isAlert = alerts.includes(action);
  const requesterBlocked = mustPick && (isActionable(action) || action === "observe" || action === "none");
  const message =
    requesterBlocked
      ? t("toolAuthorization.requesterUnverifiable")
      : actionLabel(t, action);
  return (
    <p
      role={isAlert || requesterBlocked ? "alert" : undefined}
      className={cn(
        "text-[11.5px] text-muted-foreground",
        (isAlert || requesterBlocked) &&
          "rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900",
      )}
    >
      {message}
    </p>
  );
}

/**
 * 진행선 — 단건 진단으로 관측한 steps가 색의 근거. 목록만으로 사람 권한 충족 표시 불가.
 */
function ProgressChain({ steps }: { steps: AuthorizationRequestRow["steps"] }) {
  const t = useTranslations("authorization");
  return (
    <div className="flex flex-wrap items-center gap-0">
      {CHAIN_LAYERS.map((definition, index) => {
        const status = stepFor(steps, definition.layer);
        const tone: LayerTone = status ? layerTone(status.state) : "unknown";
        const title = t(definition.titleKey);
        return (
          <Fragment key={definition.layer}>
            {index > 0 && (
              <span
                aria-hidden
                className={cn(
                  "mx-1.5 h-0.5 w-3.5",
                  tone === "ok" ? "bg-emerald-500" : "bg-slate-300",
                )}
              />
            )}
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className={cn("h-2.5 w-2.5 shrink-0 rounded-full border-2", TONE_CLASS[tone])}
              />
              <span
                className={cn(
                  "whitespace-nowrap text-[11px]",
                  tone === "ok" ? "text-muted-foreground" : "font-semibold text-amber-800",
                  tone === "blocked" && "font-semibold text-red-700",
                  tone === "unknown" && "font-normal text-muted-foreground",
                )}
                title={`${title}: ${toneLabel(t, tone)}`}
              >
                {title}
              </span>
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

export function AuthorizationPageHeading({ title, description }: { title: string; description: ReactNode }) {
  return <div className="flow-root min-h-[124px] sm:min-h-[76px]">
    <PageHeading title={title} description={description} />
  </div>;
}

export function AuthorizationSearchFilters({
  include, draft, controlsBusy, searchError, onSubmit, onIncludeChange, onDraftChange, onReset, agentLabel,
}: {
  include: "requested" | "all";
  draft: AuthorizationFilters;
  controlsBusy: boolean;
  searchError: "invalid" | "reversed" | null;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  onIncludeChange: (value: "requested" | "all") => void;
  onDraftChange: (filters: AuthorizationFilters) => void;
  onReset: () => void;
  agentLabel?: string;
}) {
  const t = useTranslations("authorization");
  return (
      <form onSubmit={onSubmit} className="mb-4 space-y-3 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-muted-foreground">
            {t("toolAuthorization.search.scopeLabel")}
          </span>
          <div className="inline-flex overflow-hidden rounded-lg border border-input">
            {(["requested", "all"] as const).map((value) => (
              <button
                key={value}
                type="button"
                disabled={controlsBusy}
                aria-pressed={include === value}
                onClick={() => onIncludeChange(value)}
                className={cn(
                  "px-3.5 py-1.5 text-[12.5px] font-semibold",
                  include === value ? "bg-foreground text-background" : "bg-card text-muted-foreground",
                )}
              >
                {value === "requested"
                  ? t("toolAuthorization.filter.requested")
                  : t("toolAuthorization.filter.all")}
              </button>
            ))}
          </div>
        </div>
        <fieldset disabled={controlsBusy} className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {([
            ["agentName", "text"], ["requester", "search"],
          ] as const).map(([field, type]) => (
            <label key={field} className="min-w-0 space-y-1 text-xs font-medium">
              <span>{field === "agentName" && agentLabel ? agentLabel : t(`toolAuthorization.search.${field}`)}</span>
              <Input
                type={type}
                value={draft[field]}
                name={field}
                className="min-w-0"
                onChange={(event) => {
                  onDraftChange({ ...draft, [field]: event.target.value });
                }}
              />
            </label>
          ))}
          {(["requestedFrom", "requestedTo"] as const).map((field) => (
            <div key={field} className="min-w-0 space-y-1 text-xs font-medium">
              <label htmlFor={`authorization-${field}`}>{t(`toolAuthorization.search.${field}`)}</label>
              <AuthorizationDateInput
                field={field}
                value={draft[field]}
                disabled={controlsBusy}
                invalid={searchError !== null}
                onChange={(value) => {
                  onDraftChange({ ...draft, [field]: value });
                }}
              />
            </div>
          ))}
        </fieldset>
        <div id="authorization-date-error" role={searchError ? "alert" : undefined}>
          {searchError && <InlineError message={t(`toolAuthorization.search.${searchError}`)} />}
        </div>
        {/* 우측 하단 [초기화][검색]. 「초기화」도 세대를 올려 실제 재조회해요. */}
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" type="button" variant="outline" disabled={controlsBusy} onClick={onReset}>
            {t("toolAuthorization.search.clear")}
          </Button>
          <Button size="sm" type="submit" disabled={controlsBusy}>{t("toolAuthorization.search.submit")}</Button>
        </div>
      </form>
  );
}
