"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";

import {
  approveAuthorizationInventoryGate,
  getAuthorizationInventoryGate,
  type AgentAuthorizationInventoryItem,
  type AuthorizationInventory,
  type AuthorizationInventoryGateView,
  type ObservationCount,
  type ObservationDistribution,
} from "@/lib/api";
import {
  approvalHistoryPresentation,
  approvalCurrencyLabel,
  cleanupCandidatePresentation,
  gatePresentation,
  inventoryDetailPresentation,
  type Translate,
} from "@/lib/authorizationInventory";
import { cn } from "@/lib/ui";
import { Icon } from "@/components/ui/icon";

export function AuthorizationInventoryClient() {
  const t = useTranslations("adminInventory");
  const { data, error, isLoading, isValidating, mutate } =
    useSWR<AuthorizationInventoryGateView>(
      "admin/identity/fail-closed-authorization-gate",
      getAuthorizationInventoryGate,
      { refreshInterval: 0, revalidateOnFocus: false },
    );
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [approvalError, setApprovalError] = useState("");

  async function approve() {
    if (!data?.gate.can_approve || !confirmed || submitting) return;
    setSubmitting(true);
    setApprovalError("");
    try {
      const updated = await approveAuthorizationInventoryGate(
        data.gate.observation_id,
      );
      await mutate(updated, { revalidate: false });
      setConfirmed(false);
    } catch (approvalFailure) {
      setApprovalError(
        // ⚠️ 서버가 준 `detail` 문장은 백엔드가 만든 한국어예요(예: 「관측 결과가 unknown이라
        // 승인할 수 없어요.」). 웹에서는 번역할 수 없어 그대로 보여줘요 — 사유를 버리는 것이
        // 더 나쁘니까요(AGENTS.md 「Dropping a reason you were handed」).
        approvalFailure instanceof Error
          ? approvalFailure.message
          : t("authorization.approveFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{t("authorization.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("authorization.subtitle")}
          </p>
        </div>
        <button
          type="button"
          title={t("authorization.refresh")}
          aria-label={t("authorization.refresh")}
          disabled={isValidating}
          onClick={() => {
            setConfirmed(false);
            setApprovalError("");
            void mutate();
          }}
          className="grid size-8 place-items-center rounded border border-border bg-background hover:bg-muted disabled:opacity-50"
        >
          <Icon
            name="refresh"
            size={16}
            className={isValidating ? "animate-spin" : ""}
          />
        </button>
      </header>

      {isLoading ? (
        <LoadingState />
      ) : error || !data ? (
        <div className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {t("authorization.loadError")}
        </div>
      ) : (
        <div className="space-y-6">
          <GatePanel
            data={data}
            confirmed={confirmed}
            submitting={submitting}
            approvalError={approvalError}
            onConfirmed={setConfirmed}
            onApprove={() => void approve()}
          />
          <Summary inventory={data.inventory} />
          <InventoryDetails inventory={data.inventory} />
        </div>
      )}
    </div>
  );
}

function GatePanel({
  data,
  confirmed,
  submitting,
  approvalError,
  onConfirmed,
  onApprove,
}: {
  data: AuthorizationInventoryGateView;
  confirmed: boolean;
  submitting: boolean;
  approvalError: string;
  onConfirmed: (value: boolean) => void;
  onApprove: () => void;
}) {
  const t = useTranslations("adminInventory");
  const locale = useLocale();
  const presentation = gatePresentation(t, data.gate);
  const unreadableApprovals = data.approval_history.filter(
    (item) => item.state === "unknown",
  );
  const canApprove = data.gate.can_approve
    && data.approval_observation === "observed";
  return (
    <section
      aria-labelledby="fail-closed-gate-title"
      className={cn(
        "rounded-md border px-4 py-4",
        presentation.tone === "warning"
          ? "border-amber-300 bg-amber-50"
          : presentation.tone === "danger"
            ? "border-red-300 bg-red-50"
            : "border-slate-300 bg-slate-50",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="fail-closed-gate-title" className="text-sm font-semibold">
              {t("authorization.gate.title")}
            </h2>
            <span
              className={cn(
                "rounded px-2 py-0.5 text-xs font-semibold",
                presentation.tone === "warning"
                  ? "bg-amber-200 text-amber-950"
                  : presentation.tone === "danger"
                    ? "bg-red-200 text-red-950"
                    : "bg-slate-200 text-slate-800",
              )}
            >
              {presentation.label}
            </span>
            {data.approved && (
              <span className="rounded bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800">
                {t("authorization.gate.approvedBadge")}
              </span>
            )}
          </div>
          <p className="mt-2 text-sm">{presentation.detail}</p>
          {data.gate.state === "unknown" && data.inventory.reason && (
            <p className="mt-1 break-words text-xs text-amber-900">
              {data.inventory.reason}
            </p>
          )}
          <code className="mt-2 block break-all text-[11px] text-slate-700">
            AGORA_RUNTIME_FAIL_CLOSED_ON_UNKNOWN_AUTHORIZATION
          </code>
          {data.gate.affected_agent_ids.length > 0 && (
            <p className="mt-2 break-all font-mono text-xs text-red-800">
              {data.gate.affected_agent_ids.join(", ")}
            </p>
          )}
        </div>

        <div className="w-full max-w-md border-l-0 border-slate-300 pl-0 sm:border-l sm:pl-4">
          <label className="flex items-start gap-2 text-xs">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={!canApprove || submitting}
              onChange={(event) => onConfirmed(event.target.checked)}
              className="mt-0.5 size-4"
            />
            <span>{t("authorization.gate.confirm")}</span>
          </label>
          <button
            type="button"
            disabled={!canApprove || !confirmed || submitting}
            onClick={onApprove}
            className="mt-3 inline-flex h-9 items-center gap-2 rounded border border-slate-900 bg-slate-900 px-3 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:border-slate-300 disabled:bg-slate-300"
          >
            <Icon name="check" size={15} />
            {submitting
              ? t("authorization.gate.approving")
              : t("authorization.gate.approve")}
          </button>
          {approvalError && (
            <p role="alert" className="mt-2 text-xs text-red-700">
              {approvalError}
            </p>
          )}
        </div>
      </div>

      {data.latest_approval && (
        <div className="mt-4 border-t border-slate-300 pt-3 text-xs text-slate-700">
          {t("authorization.latestApproval.prefix", {
            approver: data.latest_approval.approved_by,
          })}
          {" · "}
          <time dateTime={data.latest_approval.approved_at}>
            {formatTimestamp(data.latest_approval.approved_at, locale)}
          </time>
          {" · "}
          {t("authorization.latestApproval.affected", {
            count: data.latest_approval.evidence.affected_agent_count,
          })}
          {" · "}
          {approvalCurrencyLabel(t, data.approved)}
        </div>
      )}
      {unreadableApprovals.map((item) => {
        const history = approvalHistoryPresentation(t, item);
        return (
          <div
            key={`${item.observation_id}:${item.approved_at}`}
            role="alert"
            className="mt-3 border-t border-amber-300 pt-3 text-xs text-amber-950"
          >
            <span className="font-semibold">{history.label}</span>
            {" · "}
            {history.detail}
            <code className="mt-1 block break-all text-[10px]">
              {item.observation_id}
            </code>
          </div>
        );
      })}
    </section>
  );
}

function Summary({ inventory }: { inventory: AuthorizationInventory }) {
  const t = useTranslations("adminInventory");
  const summary = inventory.summary;
  // `id` 를 따로 두는 이유 — React key 로 라벨을 쓰면 로케일마다 key 가 바뀌어요.
  // `IDENTITY`·`TOOL 0 · POLICY 0` 은 원장 상태 토큰이라 번역하지 않아요.
  const metrics: Array<{ id: string; label: string; value: ObservationCount }> = [
    { id: "identity", label: "IDENTITY", value: summary.identity_total },
    {
      id: "no-tool-no-policy",
      label: "TOOL 0 · POLICY 0",
      value: summary.agents_without_tools_or_policies,
    },
    {
      id: "missing-client-reference",
      label: t("authorization.summary.metric.missingClientReference"),
      value: summary.missing_client_reference_count,
    },
    {
      id: "orphan-clients",
      label: t("authorization.summary.metric.orphanClients"),
      value: summary.orphan_client_count,
    },
    {
      id: "catalog-orphans",
      label: t("authorization.summary.metric.catalogOrphans"),
      value: summary.catalog_orphan_count,
    },
    {
      id: "evaluated",
      label: t("authorization.summary.metric.evaluated"),
      value: summary.fail_closed_evaluated_agent_count,
    },
    {
      id: "unknown-authorization",
      label: t("authorization.summary.metric.unknownAuthorization"),
      value: summary.unknown_agent_count,
    },
  ];
  return (
    <section aria-labelledby="inventory-summary-title">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="inventory-summary-title" className="text-sm font-semibold">
          {t("authorization.summary.title")}
        </h2>
        <InventoryObservation status={inventory.status} reason={inventory.reason} />
      </div>
      <div className="grid grid-cols-2 border-l border-t border-border sm:grid-cols-4 xl:grid-cols-7">
        {metrics.map((metric) => (
          <div
            key={metric.id}
            className="min-h-24 border-b border-r border-border bg-background p-3"
          >
            <div className="text-xs text-muted-foreground">{metric.label}</div>
            <div
              className={cn(
                "mt-2 text-2xl font-semibold tabular-nums",
                metric.value === "unknown" && "text-amber-700",
              )}
            >
              {countLabel(t, metric.value)}
            </div>
          </div>
        ))}
      </div>
      <div className="grid border-x border-b border-border lg:grid-cols-2">
        <Distribution
          label="TOOL effective_state"
          value={summary.tool_effective_state_counts}
        />
        <Distribution
          label="POLICY status"
          value={summary.policy_status_counts}
          className="border-t border-border lg:border-l lg:border-t-0"
        />
      </div>
    </section>
  );
}

function InventoryObservation({
  status,
  reason,
}: {
  status: AuthorizationInventory["status"];
  reason: string;
}) {
  const t = useTranslations("adminInventory");
  return (
    <span
      title={reason || undefined}
      className={cn(
        "rounded px-2 py-0.5 text-xs font-medium",
        status === "unknown"
          ? "bg-amber-100 text-amber-800"
          : "bg-blue-50 text-blue-800",
      )}
    >
      {status === "unknown"
        ? t("authorization.summary.incomplete")
        : t("authorization.summary.observed")}
    </span>
  );
}

function InventoryDetails({
  inventory,
}: {
  inventory: AuthorizationInventory;
}) {
  const t = useTranslations("adminInventory");
  const unavailable = inventoryDetailPresentation(
    t,
    inventory.status,
    inventory.reason,
  );
  if (unavailable) {
    return (
      <section
        aria-labelledby="inventory-details-unavailable-title"
        className="border border-amber-300 bg-amber-50 px-4 py-4 text-amber-950"
      >
        <h2
          id="inventory-details-unavailable-title"
          className="text-sm font-semibold"
        >
          {unavailable.title}
        </h2>
        <p className="mt-1 break-words text-xs">{unavailable.detail}</p>
      </section>
    );
  }
  return (
    <>
      <AgentTable agents={inventory.agents} />
      <CleanupCandidates inventory={inventory} />
    </>
  );
}

function Distribution({
  label,
  value,
  className,
}: {
  label: string;
  value: ObservationDistribution;
  className?: string;
}) {
  const t = useTranslations("adminInventory");
  return (
    <div className={cn("min-h-20 p-3", className)}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {value === "unknown" ? (
          <span className="rounded bg-amber-100 px-2 py-1 text-xs text-amber-800">
            {t("authorization.observation.unknown")}
          </span>
        ) : Object.keys(value).length === 0 ? (
          <span className="text-xs text-muted-foreground">
            {t("authorization.observation.noEntries")}
          </span>
        ) : (
          Object.entries(value).map(([state, count]) => (
            <span
              key={state}
              className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-700"
            >
              {state} {count.toLocaleString()}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

function AgentTable({
  agents,
}: {
  agents: AgentAuthorizationInventoryItem[];
}) {
  const t = useTranslations("adminInventory");
  return (
    <section aria-labelledby="agent-ledger-title">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="agent-ledger-title" className="text-sm font-semibold">
          {t("authorization.agents.title")}
        </h2>
        <span className="text-xs text-muted-foreground">
          {t("authorization.agents.count", { count: agents.length })}
        </span>
      </div>
      <div className="overflow-x-auto border border-border">
        <table className="w-full min-w-[1120px] table-fixed text-left text-xs">
          <thead className="bg-muted/60 text-muted-foreground">
            <tr>
              <th className="w-44 px-3 py-2 font-medium">Agent</th>
              <th className="w-36 px-3 py-2 font-medium">IDENTITY</th>
              <th className="w-36 px-3 py-2 font-medium">TOOL</th>
              <th className="w-44 px-3 py-2 font-medium">POLICY</th>
              <th className="w-28 px-3 py-2 font-medium">Cognito</th>
              <th className="w-40 px-3 py-2 font-medium">Catalog</th>
              <th className="w-32 px-3 py-2 font-medium">CLIENTCLAIM</th>
              <th className="w-40 px-3 py-2 font-medium">
                {t("authorization.agents.verdictColumn")}
              </th>
            </tr>
          </thead>
          <tbody>
            {agents.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                  {t("authorization.agents.empty")}
                </td>
              </tr>
            ) : (
              agents.map((agent) => <AgentRow key={agent.record_id} agent={agent} />)
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function AgentRow({ agent }: { agent: AgentAuthorizationInventoryItem }) {
  const t = useTranslations("adminInventory");
  return (
    <tr className="border-t border-border align-top">
      <td className="break-all px-3 py-3 font-mono">{agent.record_id}</td>
      <td className="px-3 py-3">
        <StatusText value={agent.identity_status} />
        <div className="mt-1 break-words text-[11px] text-muted-foreground">
          {agent.identity_type}
        </div>
        <div
          title={agent.client_id || undefined}
          className="mt-1 break-all font-mono text-[10px] text-muted-foreground"
        >
          {agent.client_id || t("authorization.agents.noClient")}
        </div>
        {agent.policy_principal_id !== agent.client_id && (
          <div
            title={agent.policy_principal_id}
            className="mt-1 break-all font-mono text-[10px] text-red-700"
          >
            {t("authorization.agents.principal", {
              value: agent.policy_principal_id || t("authorization.agents.none"),
            })}
          </div>
        )}
      </td>
      <td className="px-3 py-3">
        <span className="font-semibold tabular-nums">{agent.tool_count}</span>
        <div className="mt-1 break-words text-[11px] text-muted-foreground">
          {distributionText(t, agent.tool_effective_state_counts)}
        </div>
      </td>
      <td className="px-3 py-3">
        <span className="font-semibold tabular-nums">{agent.policy_count}</span>
        <div className="mt-1 break-words text-[11px] text-muted-foreground">
          {distributionText(t, agent.policy_status_counts)}
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          {cedarStatusText(t, agent)}
        </div>
      </td>
      <td className="px-3 py-3">
        <BooleanObservation value={agent.client_exists} />
      </td>
      <td className="break-words px-3 py-3">{catalogLabel(t, agent.catalog_record)}</td>
      <td className="break-words px-3 py-3">{claimLabel(t, agent.client_claim)}</td>
      <td className="px-3 py-3">
        <Verdict verdict={agent.authorization_verdict} />
        {agent.reasons.length > 0 && (
          <div className="mt-1 break-words text-[11px] text-muted-foreground">
            {agent.reasons.join(" · ")}
          </div>
        )}
      </td>
    </tr>
  );
}

function CleanupCandidates({
  inventory,
}: {
  inventory: AuthorizationInventory;
}) {
  const t = useTranslations("adminInventory");
  return (
    <section aria-labelledby="cleanup-candidates-title">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="cleanup-candidates-title" className="text-sm font-semibold">
          {t("authorization.cleanup.title")}
        </h2>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
          {t("authorization.cleanup.reportOnly")}
        </span>
      </div>
      <div className="divide-y divide-border border border-border">
        <CandidateGroup
          title={t("authorization.cleanup.group.agentArtifact")}
          count={inventory.reclaim_candidates.length}
        >
          {inventory.reclaim_candidates.length === 0 ? (
            <EmptyRow />
          ) : (
            inventory.reclaim_candidates.map((candidate) => {
              const item = cleanupCandidatePresentation(t, candidate);
              return (
                <div
                  key={candidate.record_id}
                  className="grid gap-1 px-3 py-2 text-xs sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                >
                  <span className="break-all font-mono">{item.title}</span>
                  <span className="break-all text-muted-foreground">{item.detail}</span>
                  <span className="text-slate-600">{item.reason}</span>
                </div>
              );
            })
          )}
        </CandidateGroup>
        <CandidateGroup
          title={t("authorization.cleanup.group.orphanClients")}
          count={inventory.orphan_clients.length}
        >
          {inventory.orphan_clients.length === 0 ? (
            <EmptyRow />
          ) : (
            inventory.orphan_clients.map((client) => (
              <div
                key={client.client_id}
                className="grid gap-1 px-3 py-2 text-xs sm:grid-cols-2"
              >
                <span className="break-all font-mono">{client.client_id}</span>
                <span className="break-words text-muted-foreground">
                  {client.name || t("authorization.cleanup.noName")}
                </span>
              </div>
            ))
          )}
        </CandidateGroup>
        <CandidateGroup
          title={t("authorization.cleanup.group.unmanagedPolicies")}
          count={inventory.unmanaged.length}
        >
          {inventory.unmanaged.length === 0 ? (
            <EmptyRow />
          ) : (
            inventory.unmanaged.map((policy) => (
              <div
                key={policy.policy_id}
                className="grid gap-1 px-3 py-2 text-xs sm:grid-cols-2"
              >
                <span className="break-all font-mono">{policy.policy_id}</span>
                <span className="break-words text-muted-foreground">
                  {policy.name || t("authorization.cleanup.noName")} · {policy.remote_status}
                </span>
              </div>
            ))
          )}
        </CandidateGroup>
      </div>
    </section>
  );
}

function CandidateGroup({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center justify-between bg-muted/40 px-3 py-2 text-xs font-medium">
        <span>{title}</span>
        <span className="tabular-nums">{count.toLocaleString()}</span>
      </div>
      {children}
    </div>
  );
}

function EmptyRow() {
  const t = useTranslations("adminInventory");
  return (
    <div className="px-3 py-4 text-center text-xs text-muted-foreground">
      {t("authorization.cleanup.empty")}
    </div>
  );
}

function LoadingState() {
  const t = useTranslations("adminInventory");
  return (
    <div className="space-y-4" aria-label={t("authorization.loading")}>
      <div className="h-32 animate-pulse rounded-md bg-muted" />
      <div className="grid grid-cols-4 gap-2">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="h-20 animate-pulse bg-muted" />
        ))}
      </div>
      <div className="h-64 animate-pulse bg-muted" />
    </div>
  );
}

// 아래 넷은 컴포넌트가 아니라 순수 함수라 훅을 못 써요 — 호출부의 `t` 를 받아요.
// ⚠️ `미관측`(관측 실패)과 `항목 없음`(관측했고 0건)은 다른 상태예요. 번역 뒤에도 둘을
// 한 문구로 합치지 않아요.
function countLabel(t: Translate, value: ObservationCount) {
  return value === "unknown"
    ? t("authorization.observation.unknown")
    : value.toLocaleString();
}

function distributionText(t: Translate, value: Record<string, number>) {
  const entries = Object.entries(value);
  return entries.length
    ? entries.map(([state, count]) => `${state} ${count}`).join(" · ")
    : t("authorization.observation.noEntries");
}

function cedarStatusText(t: Translate, agent: AgentAuthorizationInventoryItem) {
  if (agent.cedar_observation === "unknown") {
    return t("authorization.agents.cedar.unknown");
  }
  const states = [
    agent.cedar_in_sync.length
      ? t("authorization.agents.cedar.inSync", { count: agent.cedar_in_sync.length })
      : "",
    agent.cedar_stale.length
      ? t("authorization.agents.cedar.stale", { count: agent.cedar_stale.length })
      : "",
    agent.cedar_drift.length
      ? t("authorization.agents.cedar.drift", { count: agent.cedar_drift.length })
      : "",
    agent.cedar_missing.length
      ? t("authorization.agents.cedar.missing", { count: agent.cedar_missing.length })
      : "",
  ].filter(Boolean);
  return states.length
    ? t("authorization.agents.cedar.summary", { states: states.join(" · ") })
    : t("authorization.agents.cedar.empty");
}

function formatTimestamp(value: string, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : date.toLocaleString(locale, { hour12: false });
}

function StatusText({ value }: { value: string }) {
  const t = useTranslations("adminInventory");
  return (
    <span className="font-medium">
      {value || t("authorization.observation.unknown")}
    </span>
  );
}

function BooleanObservation({
  value,
}: {
  value: boolean | "unknown";
}) {
  const t = useTranslations("adminInventory");
  if (value === "unknown") {
    return <span className="text-amber-700">{t("authorization.observation.unknown")}</span>;
  }
  return (
    <span className={value ? "text-blue-700" : "text-red-700"}>
      {value
        ? t("authorization.agents.exists")
        : t("authorization.agents.absent")}
    </span>
  );
}

function catalogLabel(t: Translate, value: string) {
  if (value === "unknown") return t("authorization.observation.unknown");
  if (value === "absent") return t("authorization.agents.catalogAbsent");
  // `present(<record_id>)` 의 괄호를 벗겨 record_id 만 남겨요 — 이건 데이터예요.
  return value.replace("present(", "").replace(/\)$/, "");
}

function claimLabel(t: Translate, value: string) {
  if (value === "present") return t("authorization.agents.claimPresent");
  if (value === "absent") return t("authorization.agents.claimAbsent");
  // 서버가 준 미등록 값은 원문 그대로 노출해요(관측값을 세탁하지 않아요).
  return value;
}

function Verdict({
  verdict,
}: {
  verdict: AgentAuthorizationInventoryItem["authorization_verdict"];
}) {
  const t = useTranslations("adminInventory");
  // 첫 칸은 «메시지 키» 예요 — `not_applicable`(대상 아님)과 `unknown`(관측 못 함)이 번역
  // 뒤에도 서로 다른 판정으로 남아야 해요.
  const presentation = {
    coherent: ["authorization.agents.verdict.coherent", "bg-blue-50 text-blue-800"],
    diverged: ["authorization.agents.verdict.diverged", "bg-red-100 text-red-800"],
    not_applicable: [
      "authorization.agents.verdict.notApplicable",
      "bg-slate-100 text-slate-700",
    ],
    unknown: ["authorization.agents.verdict.unknown", "bg-amber-100 text-amber-800"],
  } as const;
  const [labelKey, className] = presentation[verdict];
  return (
    <span className={cn("rounded px-2 py-0.5 text-xs font-medium", className)}>
      {t(labelKey)}
    </span>
  );
}
