"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import {
  approveAgentToolBinding,
  getCatalog,
  listAgentToolBindings,
  rejectAgentToolBinding,
  type AgentPolicyDeployResult,
  type AgentToolBinding,
  type AssetCard,
} from "@/lib/api";
import { requestJustificationLabel } from "@/lib/agentToolCandidates";
import { policyDeploymentPresentation } from "@/lib/agentPolicyDeployment";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { SensitivityDisclosure } from "@/components/admin/SensitivityDisclosure";
import {
  EmptyState,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
  StatusBadge,
} from "@/components/admin/access/shared";
import { AgentBindingScopeNotice } from "./AgentBindingScopeNotice";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

type PendingBinding = { agent: AssetCard; binding: AgentToolBinding };
const AGENT_LIMIT = 100;

export function AgentToolApprovalQueue() {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("authorization");
  const agents = useSWR("catalog/agents-for-tool-approval", () =>
    getCatalog("Agent", 0, AGENT_LIMIT),
  );
  const [actionError, setActionError] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [policyDeployment, setPolicyDeployment] =
    useState<AgentPolicyDeployResult>();
  const { confirm, dialog } = useConfirm();
  const agentItems = agents.data?.items ?? [];
  const pending = useSWR<PendingBinding[]>(
    agentItems.length > 0 ? `agent-tool-approval-queue/${agentItems.map((agent) => agent.record_id).join(",")}` : null,
    async () => {
      const all = await Promise.all(
        agentItems.map(async (agent) => ({
          agent,
          bindings: await listAgentToolBindings(agent.record_id),
        })),
      );
      return all.flatMap(({ agent, bindings }) =>
        bindings
          .filter((binding) => binding.approval_state === "REQUESTED")
          .map((binding) => ({ agent, binding })),
      );
    },
  );

  const queue = useMemo(() => pending.data ?? [], [pending.data]);

  async function act(item: PendingBinding, action: "approve" | "reject") {
    if (
      action === "approve" &&
      !(await confirm({
        title: t("agentTools.confirm.approveTitle"),
        description: t("agentTools.confirm.approveDescription", {
          justification: requestJustificationLabel(t, item.binding.request_justification),
        }),
        confirmLabel: t("agentTools.confirm.approveLabel"),
      }))
    ) {
      return;
    }
    const key = `${item.agent.record_id}:${item.binding.asset_id}:${item.binding.operation_id}`;
    setBusyKey(key);
    setActionError("");
    setPolicyDeployment(undefined);
    try {
      if (action === "approve") {
        const approved = await approveAgentToolBinding(item.binding);
        setPolicyDeployment(approved.policy_deployment);
      } else {
        await rejectAgentToolBinding(item.binding);
      }
      await pending.mutate();
    } catch (caught) {
      setActionError(apiMessage(caught, t("agentTools.queue.actionFailed")));
    } finally {
      setBusyKey("");
    }
  }

  const policyPresentation = policyDeployment
    ? policyDeploymentPresentation(policyDeployment)
    : undefined;

  return (
    <div className="min-w-0">
      <PageHeading
        title={t("agentTools.queue.title")}
        description={t("agentTools.queue.description")}
      />
      <AgentBindingScopeNotice />
      {actionError && <div className="mb-4"><InlineError message={actionError} /></div>}
      {policyPresentation && (
        <div
          role={policyPresentation.successful ? "status" : "alert"}
          className={
            policyPresentation.successful
              ? "mb-4 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
              : "mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          }
        >
          <p>
            {policyPresentation.successful
              ? t("agentTools.queue.policyOk")
              : t("agentTools.queue.policyCheck")}
          </p>
          {policyPresentation.findings.length > 0 && (
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {policyPresentation.findings.map((finding, index) => (
                <li key={`${index}:${finding}`} className="break-words">
                  {finding}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {agents.isLoading || (agentItems.length > 0 && pending.isLoading) ? (
        <LoadingRows label={t("agentTools.queue.loading")} />
      ) : agents.error || pending.error ? (
        <LoadError message={t("agentTools.queue.loadError")} />
      ) : agentItems.length === 0 || queue.length === 0 ? (
        <EmptyState
          title={t("agentTools.queue.emptyTitle")}
          description={t("agentTools.queue.emptyDescription")}
        />
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border">
          {queue.map((item) => {
            const key = `${item.agent.record_id}:${item.binding.asset_id}:${item.binding.operation_id}`;
            const busy = busyKey === key;
            return (
              <div key={key} className="grid min-w-0 gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{item.agent.name}</span>
                    <StatusBadge status={item.binding.approval_state} />
                    <StatusBadge status={item.binding.effective_state} />
                  </div>
                  <p className="mt-1 break-all text-xs text-muted-foreground">
                    {item.binding.asset_id} · v{item.binding.asset_version} · {item.binding.operation_id}
                  </p>
                  <p className="mt-1 break-all text-xs text-muted-foreground">
                    {t("agentTools.queue.requesterPrefix", {
                      who: item.binding.created_by,
                    })}{" "}
                    · {item.binding.gateway_action}
                  </p>
                  <SensitivityDisclosure
                    className="mt-2"
                    sensitivity={item.binding.current_sensitivity}
                    source={item.binding.sensitivity_source}
                    status={item.binding.sensitivity_status}
                  />
                  <p className="mt-2 break-words text-sm">
                    <span className="font-medium">
                      {t("agentTools.queue.justificationLabel")}
                    </span>{" "}
                    {requestJustificationLabel(t, item.binding.request_justification)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 md:justify-end">
                  <Button size="sm" onClick={() => act(item, "approve")} disabled={busy}>
                    {busy
                      ? t("agentTools.action.processing")
                      : t("agentTools.action.approve")}
                  </Button>
                  <Button variant="outline" size="sm" className="text-red-600" onClick={() => act(item, "reject")} disabled={busy}>
                    {t("agentTools.action.reject")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {agents.data && agents.data.total > agentItems.length && (
        <p className="mt-4 text-xs text-muted-foreground">
          {t("agentTools.queue.limitNote", { limit: AGENT_LIMIT })}
        </p>
      )}
      {dialog}
    </div>
  );
}
