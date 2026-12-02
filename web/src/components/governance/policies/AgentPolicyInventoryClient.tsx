"use client";

import { Fragment, useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";

import { Icon } from "@/components/ui/icon";
import {
  buildAgentPolicyInventoryView,
  callVerificationQualified,
  describeNegativeControlKind,
  getAgentPolicyInventory,
  negativeCallVerificationQualified,
  positiveCallVerificationQualified,
  type AgentPolicyInventoryReport,
  type AgentPolicyInventoryTone,
  type GatewayCallVerification,
  type GatewayPolicyCutover,
  type GatewayPolicyCutoverPhase,
  type PolicyInventoryItem,
  type SharedPolicySetFinding,
} from "@/lib/api/agentPolicyInventory";
import { cn } from "@/lib/ui";

const ACTIVE_POLL_INTERVAL_MS = 5_000;

/** 카탈로그에 문구가 있는 phase 만이에요. 모르는 값은 «원값 그대로» 보여요 —
 * `t()` 에 없는 키를 넘기면 키 이름이 화면에 찍혀서 서버가 새 phase 를 추가한 사실이
 * 「번역 누락」처럼 읽혀요. 값 자체는 서버가 기록하는 식별자라 번역 대상이 아니에요. */
const TRANSLATED_PHASES = new Set<string>([
  "CREATING",
  "AWAITING_ACTIVE",
  "DELETING_LEGACY",
  "VERIFYING_CALL",
  "COMPLETED",
  "FAILED",
  "UNKNOWN",
]);

const TONE_CLASS: Record<AgentPolicyInventoryTone, string> = {
  pass: "border-emerald-300 bg-emerald-50 text-emerald-800",
  progress: "border-blue-300 bg-blue-50 text-blue-800",
  warning: "border-red-300 bg-red-50 text-red-800",
  unknown: "border-amber-300 bg-amber-50 text-amber-900",
};

const LIVE_REASON_CLASS: Record<
  "in_sync" | "drift" | "missing" | "unknown",
  string
> = {
  in_sync: "border-emerald-300 bg-emerald-50 text-emerald-800",
  drift: "border-red-300 bg-red-50 text-red-800",
  missing: "border-red-300 bg-red-50 text-red-800",
  unknown: "border-amber-300 bg-amber-50 text-amber-900",
};

export function AgentPolicyInventoryClient() {
  const { data, error, isLoading, isValidating, mutate } =
    useSWR<AgentPolicyInventoryReport>(
      "identity/agent-policy-inventory",
      getAgentPolicyInventory,
      {
        revalidateOnFocus: true,
        refreshInterval: (latest) =>
          latest && buildAgentPolicyInventoryView(latest).shouldPoll
            ? ACTIVE_POLL_INTERVAL_MS
            : 0,
      },
    );
  const view = useMemo(
    () => (data ? buildAgentPolicyInventoryView(data) : null),
    [data],
  );

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <PageHeader
        refreshing={isValidating}
        polling={view?.shouldPoll ?? false}
        onRefresh={() => void mutate()}
      />

      {isLoading ? (
        <LoadingState />
      ) : error || !data || !view ? (
        <ErrorState onRetry={() => void mutate()} />
      ) : (
        <InventoryContent report={data} view={view} />
      )}
    </div>
  );
}

function PageHeader({
  refreshing,
  polling,
  onRefresh,
}: {
  refreshing: boolean;
  polling: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations("governance");
  return (
    <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold">{t("policyInventory.header.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("policyInventory.header.subtitle")}
        </p>
      </div>
      <div className="flex items-center gap-3">
        {polling && (
          <span className="text-xs text-blue-700" role="status">
            {t("policyInventory.header.polling")}
          </span>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={t("policyInventory.header.refresh")}
          className="group relative inline-flex h-9 w-9 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:bg-muted disabled:cursor-wait disabled:opacity-60"
        >
          <Icon
            name="refresh"
            size={17}
            className={cn(refreshing && "animate-spin")}
          />
          <span
            role="tooltip"
            className="pointer-events-none absolute right-0 top-11 z-20 hidden w-max rounded bg-slate-900 px-2 py-1 text-[11px] text-white shadow-sm group-hover:block group-focus-visible:block"
          >
            {t("policyInventory.header.refresh")}
          </span>
        </button>
      </div>
    </header>
  );
}

function InventoryContent({
  report,
  view,
}: {
  report: AgentPolicyInventoryReport;
  view: ReturnType<typeof buildAgentPolicyInventoryView>;
}) {
  const t = useTranslations("governance");

  if (view.empty) {
    return (
      <section className="border-y border-border bg-muted/30 px-5 py-12 text-center">
        <h2 className="text-sm font-semibold">
          {t("policyInventory.empty.title")}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("policyInventory.empty.body")}
        </p>
      </section>
    );
  }

  const cutover = view.latestCutover;
  if (!cutover) {
    return (
      <section className="border-y border-amber-200 bg-amber-50 px-5 py-8">
        <h2 className="text-sm font-semibold text-amber-950">
          {t("policyInventory.unobserved.title")}
        </h2>
        <p className="mt-2 break-all text-sm text-amber-900">
          {report.reason || t("policyInventory.unobserved.body")}
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <CutoverSummary report={report} cutover={cutover} tone={view.tone} />
      <CallVerification verification={cutover.call_verification} />
      {(report.reason ||
        cutover.findings.length > 0 ||
        view.policySetFindings.length > 0) && (
        <Findings
          reportReason={report.reason}
          policySetFindings={view.policySetFindings}
          serverFindings={cutover.findings}
        />
      )}
      <PolicyTable policies={view.policies} />
      {view.additionalPolicies.length > 0 && (
        <AdditionalPolicyTable policies={view.additionalPolicies} />
      )}
      <CutoverHistory cutovers={report.shared_cutovers} />
    </div>
  );
}

function CutoverSummary({
  report,
  cutover,
  tone,
}: {
  report: AgentPolicyInventoryReport;
  cutover: GatewayPolicyCutover;
  tone: AgentPolicyInventoryTone;
}) {
  const t = useTranslations("governance");
  const locale = useLocale();
  const observed = report.status === "observed";
  return (
    <section className="border-y border-border bg-muted/20">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">
            {t("policyInventory.summary.heading")}
          </h2>
          <span
            className={cn(
              "inline-flex border px-2 py-0.5 text-xs font-semibold",
              TONE_CLASS[tone],
            )}
          >
            {t(`policyInventory.tone.${tone}`)}
          </span>
          <PhaseBadge phase={cutover.phase} />
        </div>
        <span className="text-xs text-muted-foreground">
          revision {cutover.revision} ·{" "}
          {formatTimestamp(cutover.updated_at, t, locale)}
        </span>
      </div>
      <dl className="grid gap-px bg-border sm:grid-cols-2 xl:grid-cols-4">
        <SummaryItem
          label={t("policyInventory.summary.gateway")}
          value={cutover.gateway_arn}
          mono
        />
        {/* 기대 형태는 굵은 문 한 장이에요 (ADR-0099 결정 8). danger 백스톱을 세지 않아요. */}
        <SummaryItem
          label={t("policyInventory.summary.sharedPolicies")}
          value={t("policyInventory.summary.sharedPolicyCount", {
            count: cutover.policies.length,
          })}
          alert={cutover.policies.length !== 1}
        />
        <SummaryItem
          label={t("policyInventory.summary.liveMissing")}
          value={
            observed
              ? t("policyInventory.summary.count", {
                  count: report.shared_missing.length,
                })
              : t("policyInventory.summary.unobservable")
          }
          alert={!observed || report.shared_missing.length > 0}
        />
        <SummaryItem
          label={t("policyInventory.summary.unmanaged")}
          value={
            observed
              ? t("policyInventory.summary.count", {
                  count: report.unmanaged.length,
                })
              : t("policyInventory.summary.unobservable")
          }
          alert={!observed || report.unmanaged.length > 0}
        />
      </dl>
    </section>
  );
}

function SummaryItem({
  label,
  value,
  mono = false,
  alert = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
  alert?: boolean;
}) {
  return (
    <div className="min-w-0 bg-background px-4 py-3">
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-1 break-all text-sm font-semibold",
          mono && "font-mono text-xs font-normal",
          alert && "text-red-700",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function CallVerification({
  verification,
}: {
  verification: GatewayCallVerification;
}) {
  const t = useTranslations("governance");
  const qualified = callVerificationQualified(verification);
  const positiveObserved =
    positiveCallVerificationQualified(verification);
  const negativeObserved =
    negativeCallVerificationQualified(verification);
  const negativeKind = describeNegativeControlKind(
    verification.negative_control_kind,
  );
  return (
    <section
      className={cn(
        "border-y px-4 py-3",
        qualified
          ? "border-emerald-200 bg-emerald-50/60"
          : "border-amber-200 bg-amber-50/70",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">
            {t("policyInventory.callVerification.heading")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("policyInventory.callVerification.body")}
          </p>
        </div>
        <div className="flex flex-wrap gap-4 text-xs">
          <Observation
            label={t("policyInventory.callVerification.positive")}
            observed={positiveObserved}
          />
          <Observation
            label={t("policyInventory.callVerification.negative")}
            observed={negativeObserved}
          />
          <span>
            {t("policyInventory.callVerification.evidenceSource")}{" "}
            <strong>
              {verification.evidence_source ||
                t("policyInventory.summary.unobservable")}
            </strong>
          </span>
        </div>
      </div>
      {verification.detail && (
        <p className="mt-2 text-xs text-muted-foreground">
          {verification.detail}
        </p>
      )}
      <dl className="mt-3 grid gap-x-6 gap-y-2 border-t border-current/10 pt-3 text-xs sm:grid-cols-2 xl:grid-cols-3">
        <EvidenceItem
          label={t("policyInventory.evidence.positiveCallId")}
          value={verification.positive_call_id}
        />
        <EvidenceItem
          label={t("policyInventory.evidence.negativeCallId")}
          value={verification.negative_call_id}
        />
        <EvidenceItem
          label={t("policyInventory.evidence.positiveTargetEvent")}
          value={verification.positive_target_event_id}
        />
        <EvidenceItem
          label={t("policyInventory.evidence.negativeDecisionEvent")}
          value={verification.negative_decision_event_id}
        />
        <EvidenceItem
          label={t("policyInventory.evidence.observationWindow")}
          value={verification.observation_window_id}
        />
        <EvidenceItem
          label={t("policyInventory.evidence.negativeControlKind")}
          value={verification.negative_control_kind}
          note={t(negativeKind.labelKey, negativeKind.labelValues)}
          noteAlert={!negativeKind.supported}
        />
      </dl>
    </section>
  );
}

function EvidenceItem({
  label,
  value,
  note,
  noteAlert = false,
}: {
  label: string;
  value: string;
  note?: string;
  noteAlert?: boolean;
}) {
  const t = useTranslations("governance");
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-all font-mono">
        {value || t("policyInventory.evidence.unobserved")}
      </dd>
      {note && (
        <p
          className={cn(
            "mt-0.5 break-words text-[11px]",
            noteAlert
              ? "font-semibold text-amber-900"
              : "text-muted-foreground",
          )}
        >
          {note}
        </p>
      )}
    </div>
  );
}

function Observation({
  label,
  observed,
}: {
  label: string;
  observed: boolean;
}) {
  const t = useTranslations("governance");
  return (
    <span className={observed ? "text-emerald-800" : "text-amber-900"}>
      {label}:{" "}
      <strong>
        {observed
          ? t("policyInventory.callVerification.observed")
          : t("policyInventory.callVerification.notObserved")}
      </strong>
    </span>
  );
}

function Findings({
  reportReason,
  policySetFindings,
  serverFindings,
}: {
  reportReason: string;
  /** 화면이 판정한 형태 사유 — 메시지 키라 여기서 풀어요. */
  policySetFindings: SharedPolicySetFinding[];
  /** 서버(`GatewayPolicyCutover.findings`)가 내려준 문장 — 그대로 그려요. */
  serverFindings: string[];
}) {
  const t = useTranslations("governance");
  const items = [
    ...policySetFindings.map((finding) =>
      t(finding.key, {
        ...finding.values,
        // 정책이 하나도 없으면 인자가 빈 문자열이에요. 「없음」을 문구로 채워요.
        ...(finding.values && finding.values.keys === ""
          ? { keys: t("policyInventory.findings.noPolicies") }
          : {}),
      }),
    ),
    reportReason,
    ...serverFindings,
  ].filter(Boolean);
  return (
    <section className="border-y border-red-200 bg-red-50/70 px-4 py-3">
      <h2 className="text-sm font-semibold text-red-900">
        {t("policyInventory.findings.heading")}
      </h2>
      <ul className="mt-2 space-y-1 text-sm text-red-800">
        {items.map((finding, index) => (
          <li key={`${finding}-${index}`}>{finding}</li>
        ))}
      </ul>
    </section>
  );
}

function PolicyTable({
  policies,
}: {
  policies: ReturnType<typeof buildAgentPolicyInventoryView>["policies"];
}) {
  const t = useTranslations("governance");
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">
            {t("policyInventory.policyTable.heading")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("policyInventory.policyTable.subtitle")}
          </p>
        </div>
        <span className="text-xs text-muted-foreground">
          {t("policyInventory.policyTable.count", { count: policies.length })}
        </span>
      </div>
      <div className="overflow-x-auto border-y border-border">
        <table className="w-full min-w-[1020px] table-fixed text-left text-sm">
          <thead className="bg-muted/50 text-[11px] text-muted-foreground">
            <tr>
              <th className="w-[18%] px-3 py-2 font-semibold">
                {t("policyInventory.policyTable.columnPolicy")}
              </th>
              <th className="w-[34%] px-3 py-2 font-semibold">
                {t("policyInventory.policyTable.columnLedger")}
              </th>
              <th className="w-[28%] px-3 py-2 font-semibold">
                {t("policyInventory.policyTable.columnLive")}
              </th>
              <th className="w-[20%] px-3 py-2 font-semibold">
                {t("policyInventory.policyTable.columnSize")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {policies.map((policy) => (
              <Fragment key={`${policy.key}-${policy.policyId}`}>
                <tr className="align-top">
                  <td className="px-3 py-3">
                    <div className="font-semibold">{policy.key}</div>
                    <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                      {policy.name}
                    </div>
                    <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                      {policy.policyId ||
                        t("policyInventory.policyTable.policyIdMissing")}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-2 text-xs">
                      <span className="border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-blue-800">
                        {t("policyInventory.policyTable.ledgerStatus", {
                          status: policy.ledger.checkpointStatus,
                        })}
                      </span>
                      <PhaseBadge phase={policy.ledger.phase} />
                    </div>
                    <HashLine
                      label={t("policyInventory.policyTable.expectedHash")}
                      value={policy.ledger.policyHash}
                    />
                    <HashLine
                      label={t("policyInventory.policyTable.deployedHash")}
                      value={
                        policy.ledger.deployedPolicyHash ||
                        t("policyInventory.policyTable.notRecorded")
                      }
                    />
                  </td>
                  <td className="px-3 py-3">
                    <LiveObservation
                      remoteStatus={policy.live.remoteStatus}
                      reason={policy.live.reason}
                      detail={policy.live.detail}
                    />
                  </td>
                  <td className="px-3 py-3 text-xs">
                    <div>{formatBytes(policy.ledger.sizeBytes)}</div>
                    {/* 굵은 문은 Target 을 갖지 않아요. 「위험 Target 0개」를 상시 보여 주면
                        없어진 danger 백스톱이 여전히 있는 것처럼 읽혀요 (ADR-0099 결정 8).
                        0 이 아니면 옛 형태이니 조용히 넘기지 않고 표시해요. */}
                    {policy.ledger.targetCount > 0 && (
                      <div className="mt-1 font-semibold text-red-700">
                        {t("policyInventory.policyTable.targetsOnCoarseGate", {
                          count: policy.ledger.targetCount,
                        })}
                      </div>
                    )}
                  </td>
                </tr>
                <tr className="bg-muted/15">
                  <td colSpan={4} className="px-3 py-2">
                    <details>
                      <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                        {t("policyInventory.policyTable.cedarToggle")}
                      </summary>
                      <pre className="mt-2 max-h-72 overflow-auto border-l-2 border-slate-300 bg-slate-950 p-3 text-[11px] leading-5 text-slate-100">
                        <code>{policy.ledger.cedarPolicy}</code>
                      </pre>
                    </details>
                  </td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function HashLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-2 grid grid-cols-[76px_minmax(0,1fr)] gap-2 text-[11px]">
      <span className="text-muted-foreground">{label}</span>
      <code className="break-all">{value}</code>
    </div>
  );
}

function LiveObservation({
  remoteStatus,
  reason,
  detail,
}: {
  remoteStatus: string;
  reason: "in_sync" | "drift" | "missing" | "unknown";
  detail: string;
}) {
  const t = useTranslations("governance");
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            "inline-flex border px-1.5 py-0.5 font-semibold",
            LIVE_REASON_CLASS[reason],
          )}
        >
          {t(`policyInventory.live.${reason}`)}
        </span>
        <span>
          remote_status: <strong>{remoteStatus}</strong>
        </span>
      </div>
      <div className="mt-2 break-all text-[11px] text-muted-foreground">
        reason: {reason}
      </div>
      {detail && detail !== "shared_missing" && (
        <div className="mt-1 break-all text-[11px] text-muted-foreground">
          {detail}
        </div>
      )}
    </div>
  );
}

function AdditionalPolicyTable({
  policies,
}: {
  policies: Array<
    PolicyInventoryItem & {
      classification: "managed" | "orphan" | "unmanaged";
      preserved: boolean;
    }
  >;
}) {
  const t = useTranslations("governance");
  return (
    <section>
      <h2 className="text-base font-semibold">
        {t("policyInventory.additional.heading")}
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("policyInventory.additional.subtitle")}
      </p>
      <div className="mt-2 overflow-x-auto border-y border-border">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="bg-muted/50 text-[11px] text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.additional.columnPolicyId")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.additional.columnClassification")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.additional.columnLiveStatus")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.additional.columnLedgerRevision")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.additional.columnReason")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {policies.map((policy) => (
              <tr key={policy.policy_id}>
                <td className="break-all px-3 py-2 font-mono text-xs">
                  {policy.policy_id}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={cn(
                      "inline-flex border px-1.5 py-0.5 text-xs font-semibold",
                      policy.preserved
                        ? "border-slate-300 bg-slate-50 text-slate-700"
                        : "border-red-300 bg-red-50 text-red-800",
                    )}
                  >
                    {policy.preserved
                      ? t("policyInventory.additional.preserved")
                      : policy.classification}
                  </span>
                </td>
                <td className="px-3 py-2">{policy.remote_status}</td>
                <td className="px-3 py-2">
                  {policy.ledger_revision ??
                    t("policyInventory.additional.notRecorded")}
                </td>
                <td className="break-all px-3 py-2 text-xs text-muted-foreground">
                  {policy.reason}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CutoverHistory({ cutovers }: { cutovers: GatewayPolicyCutover[] }) {
  const t = useTranslations("governance");
  const locale = useLocale();
  const ordered = [...cutovers].sort((a, b) => b.revision - a.revision);
  return (
    <section>
      <h2 className="text-base font-semibold">
        {t("policyInventory.history.heading")}
      </h2>
      <div className="mt-2 overflow-x-auto border-y border-border">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-muted/50 text-[11px] text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.history.columnRevision")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.history.columnPhase")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.history.columnPolicyCount")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.history.columnDeleteConfirmed")}
              </th>
              <th className="px-3 py-2 font-semibold">
                {t("policyInventory.history.columnUpdatedAt")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ordered.map((cutover) => (
              <tr key={`${cutover.gateway_arn}-${cutover.revision}`}>
                <td className="px-3 py-2 font-mono">{cutover.revision}</td>
                <td className="px-3 py-2">
                  <PhaseBadge phase={cutover.phase} />
                </td>
                <td className="px-3 py-2">{cutover.policies.length}</td>
                <td className="px-3 py-2">
                  {cutover.deleted_policy_ids.length}/
                  {cutover.delete_requested_policy_ids.length}
                </td>
                <td className="px-3 py-2 text-xs text-muted-foreground">
                  {formatTimestamp(cutover.updated_at, t, locale)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PhaseBadge({ phase }: { phase: GatewayPolicyCutoverPhase }) {
  const t = useTranslations("governance");
  const dangerous = phase === "FAILED" || phase === "UNKNOWN";
  const completed = phase === "COMPLETED";
  return (
    <span
      className={cn(
        "inline-flex border px-1.5 py-0.5 text-xs font-semibold",
        completed && "border-slate-300 bg-slate-50 text-slate-700",
        dangerous && "border-red-300 bg-red-50 text-red-800",
        !completed &&
          !dangerous &&
          "border-blue-300 bg-blue-50 text-blue-800",
      )}
    >
      {TRANSLATED_PHASES.has(phase)
        ? t(`policyInventory.phase.${phase}`)
        : phase}
    </span>
  );
}

function LoadingState() {
  const t = useTranslations("governance");
  return (
    <div aria-label={t("policyInventory.loading")} className="space-y-5">
      <div className="h-24 animate-pulse border-y border-border bg-muted/50" />
      <div className="space-y-px border-y border-border bg-border">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-20 animate-pulse bg-background"
          />
        ))}
      </div>
    </div>
  );
}

function ErrorState({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("governance");
  return (
    <section className="border-y border-red-200 bg-red-50 px-5 py-8">
      <h2 className="text-sm font-semibold text-red-900">
        {t("policyInventory.error.title")}
      </h2>
      <p className="mt-2 text-sm text-red-800">
        {t("policyInventory.error.body")}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex h-9 items-center gap-2 border border-red-300 bg-background px-3 text-sm font-medium text-red-800 hover:bg-red-100"
      >
        <Icon name="refresh" size={15} />
        {t("policyInventory.error.retry")}
      </button>
    </section>
  );
}

// 로케일별 날짜 형식을 쓰려면 `t` 와 `locale` 이 필요해요. 컴포넌트가 아니라 순수 함수라
// 훅을 부를 수 없으니 호출부에서 넘겨받아요 (`i18n/AGENTS.md` 규칙 3).
function formatTimestamp(
  value: string,
  t: (key: string) => string,
  locale: string,
): string {
  if (!value) return t("policyInventory.timestampMissing");
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  return `${(value / 1024).toFixed(1)} KB`;
}
