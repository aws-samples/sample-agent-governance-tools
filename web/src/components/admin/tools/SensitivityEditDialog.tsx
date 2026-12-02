"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import {
  approveMcpToolSensitivity,
  previewMcpToolSensitivity,
  retryMcpToolSensitivity,
  SENSITIVITY_TAGS,
  setMcpToolSensitivity,
  type AssetToolDrift,
  type SensitivityChangePlan,
  type SensitivityChangeRequest,
  type SensitivityTag,
  type ToolDriftEntry,
} from "@/lib/api";
import {
  approvalBlockedReason,
  groupsPhrase,
  impactText,
  SENSITIVITY_SOURCE_LABEL_KEY,
  SENSITIVITY_SOURCE_MEANING_KEY,
  saveBlockedReason,
  sensitivityChangeFromError,
  sensitivityChangeStatusText,
} from "@/lib/mcpToolDrift";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/input";
import { cn } from "@/lib/ui";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

/**
 * 민감도 태그 확정 대화상자 (티켓 A).
 *
 * 설계 의도가 하나예요 — 관리자가 **숫자를 고르는 게 아니라 결과를 보고 판단**하게
 * 하는 거요. 그래서 값을 고르면 저장하기 전에 서버에서 계획서를 받아 "어느 등급이 이
 * 도구를 얻고 잃는지"를 먼저 보여줘요. 위험도를 낮추는 변경에는 사유를 받아요 —
 * 등록자는 자기 도구를 낮게 태깅할 동기가 있으니까요(설계 §15 A4).
 */
export function SensitivityEditDialog({
  open,
  recordId,
  assetName,
  targetMode,
  tool,
  onClose,
  onSaved,
  onRefresh,
}: {
  open: boolean;
  recordId: string;
  assetName: string;
  targetMode: AssetToolDrift["target_mode"];
  tool: ToolDriftEntry;
  onClose: () => void;
  onSaved: (asset: AssetToolDrift) => void;
  onRefresh: () => Promise<unknown> | unknown;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminTools");
  // 초기값은 props 에서 와요. 부모가 도구마다 `key` 를 주니 다른 도구를 열면 이
  // 컴포넌트가 새로 마운트되고, 직전 입력이 남지 않아요.
  const [choice, setChoice] = useState<SensitivityTag | "">(
    (tool.pending_change?.after ?? tool.sensitivity ?? "") as SensitivityTag | "",
  );
  const [reason, setReason] = useState(tool.pending_change?.reason ?? "");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [change, setChange] = useState<SensitivityChangeRequest | null>(
    tool.pending_change,
  );
  const [previewRevision, setPreviewRevision] = useState(0);
  // 계획서는 **어느 값에 대한 계산인지**를 함께 들고 있어요. 고른 값과 어긋나면 아직
  // 계산 중이라는 뜻이에요 — effect 안에서 상태를 지우지 않고도 로딩을 표현할 수 있어요.
  const [planState, setPlanState] = useState<{
    choice: SensitivityTag | "";
    plan: SensitivityChangePlan | null;
    error: string;
  } | null>(null);

  // 고른 값마다 서버에서 계획서를 받아요. 등급 매핑을 화면에서 다시 구현하면
  // 백엔드와 어긋나는 순간 관리자가 틀린 결과를 보고 판단하게 돼요.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    previewMcpToolSensitivity(recordId, tool.tool_name, choice || null)
      .then((next) => {
        if (alive) setPlanState({ choice, plan: next, error: "" });
      })
      .catch((e: unknown) => {
        if (alive) {
          setPlanState({
            choice,
            plan: null,
            error: apiMessage(e, t("dialog.previewFailed")),
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [open, recordId, tool.tool_name, choice, previewRevision, t, apiMessage]);

  const fresh = planState?.choice === choice ? planState : null;
  const plan = fresh?.plan ?? null;
  const planError = fresh?.error ?? "";
  const blocked = saveBlockedReason(t, plan, reason);
  const approvalBlocked = approvalBlockedReason(t, plan);

  async function reobserveAfterFailure() {
    setPlanState(null);
    setPreviewRevision((current) => current + 1);
    await onRefresh();
  }

  async function save() {
    setSaving(true);
    setSaveError("");
    try {
      const result = await setMcpToolSensitivity(
        recordId,
        tool.tool_name,
        choice || null,
        reason,
      );
      onSaved(result.asset);
      setChange(result.change);
      if (result.change.status === "APPLIED") onClose();
    } catch (e) {
      const failedChange = sensitivityChangeFromError(e);
      if (failedChange) setChange(failedChange);
      setSaveError(apiMessage(e, t("dialog.saveFailed")));
      await reobserveAfterFailure();
    } finally {
      setSaving(false);
    }
  }

  async function continueChange(action: "approve" | "retry") {
    if (!change) return;
    setSaving(true);
    setSaveError("");
    try {
      const result = action === "approve"
        ? await approveMcpToolSensitivity(
            recordId,
            tool.tool_name,
            change.request_id,
          )
        : await retryMcpToolSensitivity(
            recordId,
            tool.tool_name,
            change.request_id,
          );
      onSaved(result.asset);
      setChange(result.change);
      if (result.change.status !== "APPROVED_PENDING_PROPAGATION") {
        onClose();
      }
    } catch (e) {
      const failedChange = sensitivityChangeFromError(e);
      if (failedChange) setChange(failedChange);
      setSaveError(apiMessage(e, t("dialog.moveFailed")));
      await reobserveAfterFailure();
    } finally {
      setSaving(false);
    }
  }

  const actionBlocked = change?.status === "PENDING_APPROVAL"
    ? approvalBlocked
    : change?.status === "APPROVED_PENDING_PROPAGATION"
      // `movement.reason` 은 백엔드가 만든 문장이라 여기서 번역할 수 없어요.
      ? change.movement.reason || t("dialog.blocked.awaitPropagationPath")
    : change?.status === "APPLYING"
      ? change.retryable ? approvalBlocked : t("dialog.blocked.awaitMove")
    : change?.status === "FAILED"
      ? change.retryable ? approvalBlocked : t("dialog.blocked.notRetryable")
      : blocked;
  const actionLabel = saving
    ? t("dialog.action.busy")
    : change?.status === "PENDING_APPROVAL"
      ? t("dialog.action.approveThenWait")
      : change?.status === "APPROVED_PENDING_PROPAGATION"
        ? t("dialog.action.approvedPendingPropagation")
      : change?.status === "APPLYING"
        ? t("dialog.action.retryStalledMove")
      : change?.status === "FAILED"
        ? t("dialog.action.retryMove")
        : plan?.reason_required
          ? t("dialog.action.requestDowngrade")
          : t("dialog.action.requestChange");

  const sourceKey = tool.sensitivity_source ?? "unknown";

  return (
    <Modal
      open={open}
      title={t("dialog.title")}
      description={
        <span>
          {t.rich("dialog.description", {
            tool: tool.tool_name,
            asset: assetName,
            mono: (chunks) => <span className="font-mono">{chunks}</span>,
          })}
        </span>
      }
      busy={saving}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {actionBlocked ? (
            <span className="mr-auto text-xs text-amber-700">{actionBlocked}</span>
          ) : null}
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t("dialog.cancel")}
          </Button>
          <Button
            onClick={() => {
              if (change?.status === "PENDING_APPROVAL") {
                void continueChange("approve");
              } else if (
                change?.status === "FAILED"
                || (change?.status === "APPLYING" && change.retryable)
              ) {
                void continueChange("retry");
              } else {
                void save();
              }
            }}
            disabled={saving || Boolean(actionBlocked)}
          >
            {actionLabel}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t("dialog.sensitivityLabel")}
            </span>
            <Select
              aria-label={t("dialog.sensitivityLabel")}
              value={choice}
              onChange={(e) => setChoice(e.target.value as SensitivityTag | "")}
              disabled={Boolean(change)}
            >
              <option value="">{t("dialog.untagged")}</option>
              {SENSITIVITY_TAGS.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </Select>
          </label>
          <span className="text-xs text-muted-foreground">
            {t.rich("dialog.currentSource", {
              sourceLabel: tool.sensitivity
                ? t(SENSITIVITY_SOURCE_LABEL_KEY[sourceKey])
                : t("drift.source.none"),
              src: (chunks) => (
                <span
                  title={
                    tool.sensitivity
                      ? t(SENSITIVITY_SOURCE_MEANING_KEY[sourceKey])
                      : undefined
                  }
                >
                  {chunks}
                </span>
              ),
              b: (chunks) => <b>{chunks}</b>,
            })}
          </span>
        </div>

        {planError ? (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {t("dialog.planError", { error: planError })}
          </p>
        ) : null}

        {plan ? <PlanPanel plan={plan} targetMode={targetMode} /> : null}

        {change ? <ChangeState change={change} /> : null}

        {plan?.reason_required ? (
          <div>
            <label
              className="mb-1 block text-xs font-semibold text-amber-800"
              htmlFor="sensitivity-reason"
            >
              {t("dialog.reasonLabel")}
            </label>
            <textarea
              id="sensitivity-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={Boolean(change)}
              placeholder={t("dialog.reasonPlaceholder")}
              className={cn(
                "w-full rounded-lg border border-input bg-card px-3 py-2 text-sm",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
            />
          </div>
        ) : null}

        {saveError ? (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {t("dialog.saveFailedInline", { error: saveError })}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function ChangeState({ change }: { change: SensitivityChangeRequest }) {
  const t = useTranslations("adminTools");
  const status = sensitivityChangeStatusText(t, change);
  // ⚠️ `item.label` 은 백엔드(`drift_service.py`)가 만든 한국어 문장이에요. 접미사 판별은
  // «데이터» 판정이라 번역 대상이 아니에요.
  const agents = change.impact.find((item) => item.label.endsWith("agent"));
  const untagged = t("dialog.changeState.untagged");
  const targetNone = t("dialog.changeState.targetNone");
  return (
    <div className="border-y border-border py-3 text-xs">
      <p className="font-semibold">
        {t.rich("dialog.changeState.requestId", {
          id: change.request_id.slice(0, 8),
          status,
          mono: (chunks) => <span className="font-mono">{chunks}</span>,
        })}
      </p>
      <p className="mt-1 text-muted-foreground">
        {t("dialog.changeState.sensitivity", {
          before: change.before ?? untagged,
          after: change.after ?? untagged,
        })}
      </p>
      <p className="mt-1 text-muted-foreground">
        {t("dialog.changeState.target", {
          before: change.target_before ?? targetNone,
          after: change.target_after ?? targetNone,
        })}
      </p>
      {agents ? (
        <p className="mt-1 text-muted-foreground">
          {t("dialog.changeState.agents", {
            value: agents.known
              ? agents.names.length
                ? agents.names.join(" · ")
                : t("dialog.changeState.agentCount", { count: agents.count ?? 0 })
              // `agents.reason` 은 백엔드가 만든 문장이에요.
              : t("dialog.changeState.agentsUnknown", { reason: agents.reason }),
          })}
        </p>
      ) : null}
      {change.movement.reason ? (
        <p className="mt-2 text-amber-800">{change.movement.reason}</p>
      ) : null}
      {change.error ? (
        <p className="mt-1 text-red-700">
          {change.error}
          {change.retryable ? t("dialog.changeState.retryHint") : ""}
        </p>
      ) : null}
    </div>
  );
}

function PlanPanel({
  plan,
  targetMode,
}: {
  plan: SensitivityChangePlan;
  targetMode: AssetToolDrift["target_mode"];
}) {
  const t = useTranslations("adminTools");
  const bold = (chunks: React.ReactNode) => <b>{chunks}</b>;
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border px-3 py-3",
        plan.downgrade
          ? "border-amber-300 bg-amber-50 text-amber-900"
          : "border-border bg-muted/40",
      )}
    >
      <p className="text-xs font-semibold">{t("dialog.plan.title")}</p>
      <p className="text-xs">
        {t.rich("dialog.plan.callableTiers", {
          before: groupsPhrase(t, plan.groups_before),
          after: groupsPhrase(t, plan.groups_after),
          b: bold,
        })}
      </p>
      {plan.groups_gained.length > 0 ? (
        <p className="text-xs">
          {t.rich("dialog.plan.groupsGained", {
            groups: plan.groups_gained.join(" · "),
            b: bold,
          })}
        </p>
      ) : null}
      {plan.groups_lost.length > 0 ? (
        <p className="text-xs">
          {t.rich("dialog.plan.groupsLost", {
            groups: plan.groups_lost.join(" · "),
            b: bold,
          })}
        </p>
      ) : null}
      <p className="text-xs">
        {t.rich("dialog.plan.state", {
          before: plan.state_before,
          after: plan.state_after,
          b: bold,
        })}
      </p>
      <ul className="space-y-0.5">
        {plan.impact.map((item) => (
          <li key={item.label} className="text-xs">
            {/* `item.label` 은 백엔드가 만든 한국어 문장이라 그대로 보여줘요. */}
            {item.label}:{" "}
            {item.known ? (
              <b>{impactText(t, item)}</b>
            ) : (
              <span className="text-muted-foreground">{impactText(t, item)}</span>
            )}
          </li>
        ))}
      </ul>
      {plan.after === null ? (
        <p className="text-xs font-semibold">
          {t.rich("dialog.plan.untaggedConsequence", {
            consequence:
              targetMode === "connected"
                ? t("dialog.plan.consequenceConnected")
                : t("dialog.plan.consequenceDeployed"),
            badge: (chunks) => <Badge variant="type">{chunks}</Badge>,
          })}
        </p>
      ) : null}
    </div>
  );
}
