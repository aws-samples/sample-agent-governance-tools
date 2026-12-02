"use client";

import { useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import {
  ALL_USERS_SWR_KEY,
  approveAgentToolBinding,
  deployAgentPolicy,
  getAgentInvokeAuthorization,
  getAgentIdentity,
  getAgentPolicyReconciliation,
  getAgentToolCandidates,
  getCatalog,
  listAllCognitoUsers,
  listAgentToolBindings,
  listCognitoUsers,
  putAgentInvokeAuthorization,
  putAgentToolBinding,
  rejectAgentToolBinding,
  setAgentPermissionGroup,
  type AgentInvokeAuthorization,
  type AgentIdentity,
  type AgentPolicyDeployResult,
  type AgentPolicyReconciliation,
  type AgentToolBinding,
  type AgentToolCandidateAsset,
  type AgentToolCandidateOperation,
  type AssetCard,
  type CognitoUser,
  ApiError,
} from "@/lib/api";
import {
  candidateOperationListPresentation,
  candidateUnavailableReason,
  findToolCandidateBinding,
  requestJustificationLabel,
} from "@/lib/agentToolCandidates";
import { agentToolBindingErrorMessage } from "@/lib/agentToolBindingError";
import {
  PER_AGENT_POLICY_DEPRECATED_STATUS,
  deployOutcomeMessage,
  policyDeploymentFindings,
  policyDeploymentIsSuccessful,
} from "@/lib/agentPolicyDeployment";
import {
  cognitoUserLabel,
  filterCognitoUsers,
} from "@/lib/cognitoUsers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input, Select } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { SensitivityDisclosure } from "@/components/admin/SensitivityDisclosure";
import {
  EmptyState,
  Field,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
  StatusBadge,
  textAreaClass,
} from "@/components/admin/access/shared";
import { AgentBindingScopeNotice } from "./AgentBindingScopeNotice";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

const AGENT_LIMIT = 100;

export function AgentToolMatrix() {
  const t = useTranslations("authorization");
  const { data, error, isLoading } = useSWR(
    "catalog/agents-for-tool-bindings",
    () => getCatalog("Agent", 0, AGENT_LIMIT),
  );
  const [selectedId, setSelectedId] = useState("");
  const agents = data?.items ?? [];
  const selected = agents.find((agent) => agent.record_id === selectedId) ?? agents[0];

  return (
    <div className="min-w-0">
      <PageHeading
        title={t("agentTools.matrix.title")}
        description={t("agentTools.matrix.description")}
      />
      <AgentBindingScopeNotice />

      {isLoading ? (
        <LoadingRows label={t("agentTools.matrix.agentsLoading")} />
      ) : error ? (
        <LoadError message={t("agentTools.matrix.agentsLoadError")} />
      ) : agents.length === 0 ? (
        <EmptyState
          title={t("agentTools.matrix.noAgentsTitle")}
          description={t("agentTools.matrix.noAgentsDescription")}
        />
      ) : (
        <>
          <div className="mb-5">
            <Field label={t("agentTools.matrix.agentFieldLabel")} htmlFor="agent-tool-agent">
              <Select
                id="agent-tool-agent"
                value={selected?.record_id ?? ""}
                onChange={(event) => setSelectedId(event.target.value)}
                className="w-full sm:w-96"
              >
                {agents.map((agent) => (
                  <option key={agent.record_id} value={agent.record_id}>
                    {t("agentTools.matrix.agentOption", {
                      name: agent.name,
                      version: agent.version,
                    })}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {selected && <AgentPolicyPanel key={selected.record_id} agent={selected} />}
          {data && data.total > agents.length && (
            <p className="mt-4 text-xs text-muted-foreground">
              {t("agentTools.matrix.limitNote", { limit: AGENT_LIMIT })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function AgentPolicyPanel({ agent }: { agent: AssetCard }) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("authorization");
  const bindingKey = `assets/${agent.record_id}/tool-bindings`;
  const bindings = useSWR<AgentToolBinding[]>(bindingKey, () =>
    listAgentToolBindings(agent.record_id),
  );
  const candidates = useSWR(
    `assets/${agent.record_id}/tool-candidates`,
    () => getAgentToolCandidates(agent.record_id),
  );
  const reconciliation = useSWR<AgentPolicyReconciliation>(
    `assets/${agent.record_id}/policy-reconciliation`,
    () => getAgentPolicyReconciliation(agent.record_id),
  );
  const invokeAuthorization = useSWR<AgentInvokeAuthorization>(
    `assets/${agent.record_id}/invoke-authorization`,
    () => getAgentInvokeAuthorization(agent.record_id),
  );
  const identity = useSWR<AgentIdentity>(
    `assets/${agent.record_id}/agent-identity`,
    () => getAgentIdentity(agent.record_id),
    { shouldRetryOnError: false },
  );
  const [deploying, setDeploying] = useState(false);
  const [deployResult, setDeployResult] = useState<AgentPolicyDeployResult>();
  const [deployError, setDeployError] = useState("");

  async function refreshAll(result?: AgentPolicyDeployResult) {
    if (result) setDeployResult(result);
    await Promise.all([
      bindings.mutate(),
      candidates.mutate(),
      reconciliation.mutate(),
      invokeAuthorization.mutate(),
    ]);
  }

  async function deployPolicy() {
    setDeploying(true);
    setDeployError("");
    try {
      const result = await deployAgentPolicy(agent.record_id);
      setDeployResult(result);
      await reconciliation.mutate();
    } catch (caught) {
      setDeployError(apiMessage(caught, t("agentTools.matrix.deployFailed")));
    } finally {
      setDeploying(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-border">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{agent.name}</h2>
            <p className="mt-1 break-all text-xs text-muted-foreground">{agent.record_id}</p>
          </div>
          <StatusBadge status={agent.status} />
        </header>
        <div className="space-y-5 p-4">
          <ReconciliationStatus
            reconciliation={reconciliation.data}
            loading={reconciliation.isLoading}
            error={Boolean(reconciliation.error)}
          />
          <PolicyDeploymentDetails
            reconciliation={reconciliation.data}
            deploying={deploying}
            deployResult={deployResult}
            deployError={deployError}
            onDeploy={deployPolicy}
          />
        </div>
      </section>

      <AgentIdentitySection
        identity={identity.data}
        loading={identity.isLoading}
        error={identity.error}
      />

      <section id="tool-bindings" className="scroll-mt-6">
        <div className="mb-3">
          <h2 className="text-base font-semibold">
            {t("agentTools.bindingSection.title")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("agentTools.bindingSection.description")}
          </p>
        </div>
        {invokeAuthorization.data && (
          <div className="mb-4">
            <PermissionGroupSelector
              key={invokeAuthorization.data.updated_at}
              agentId={agent.record_id}
              authorization={invokeAuthorization.data}
              onSaved={async (result) => {
                setDeployResult(result);
                await Promise.all([
                  invokeAuthorization.mutate(),
                  reconciliation.mutate(),
                ]);
              }}
            />
          </div>
        )}
        <div>
          {candidates.data?.dependencyWarning && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              {candidates.data.dependencyWarning}
            </div>
          )}
          {bindings.isLoading || candidates.isLoading ? (
            <LoadingRows label={t("agentTools.bindingSection.loading")} count={2} />
          ) : bindings.error || candidates.error ? (
            <LoadError message={t("agentTools.bindingSection.loadError")} />
          ) : candidates.data?.mcpAssets.length === 0 ? (
            <EmptyState
              title={t("agentTools.bindingSection.emptyTitle")}
              description={t("agentTools.bindingSection.emptyDescription")}
            />
          ) : (
            <div className="space-y-3">
              {candidates.data?.mcpAssets.map((asset) => (
                <ToolCandidateGroup
                  key={asset.assetId}
                  agentId={agent.record_id}
                  asset={asset}
                  bindings={bindings.data ?? []}
                  onSaved={refreshAll}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-border p-4 sm:p-5">
        <h2 className="text-base font-semibold">{t("agentTools.invoke.title")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("agentTools.invoke.description")}
        </p>
        {invokeAuthorization.isLoading ? (
          <div className="mt-4">
            <LoadingRows label={t("agentTools.invoke.loading")} count={2} />
          </div>
        ) : invokeAuthorization.error || !invokeAuthorization.data ? (
          <div className="mt-4">
            <LoadError message={t("agentTools.invoke.loadError")} />
          </div>
        ) : (
          <InvokeAuthorizationForm
            key={invokeAuthorization.data.updated_at}
            authorization={invokeAuthorization.data}
            onSaved={async () => {
              await invokeAuthorization.mutate();
            }}
          />
        )}
      </section>
    </div>
  );
}

function AgentIdentitySection({
  identity,
  loading,
  error,
}: {
  identity?: AgentIdentity;
  loading: boolean;
  error: unknown;
}) {
  const t = useTranslations("authorization");
  const notIssued = error instanceof ApiError && error.status === 404;
  const unset = t("agentTools.identity.unset");

  return (
    <section className="rounded-lg border border-border p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("agentTools.identity.title")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("agentTools.identity.description")}
          </p>
        </div>
        {identity && <StatusBadge status={identity.status} />}
      </div>

      {loading ? (
        <LoadingRows label={t("agentTools.identity.loading")} count={2} />
      ) : notIssued ? (
        <EmptyState
          title={t("agentTools.identity.notIssuedTitle")}
          description={t("agentTools.identity.notIssuedDescription")}
        />
      ) : error || !identity ? (
        <LoadError message={t("agentTools.identity.loadError")} />
      ) : (
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <IdentityValue
            label={t("agentTools.identity.typeLabel")}
            value={
              identity.identityType === "MANAGED_RUNTIME_ROLE"
                ? t("agentTools.identity.typeManaged")
                : t("agentTools.identity.typeExternal")
            }
            unset={unset}
          />
          <IdentityValue
            label={t("agentTools.identity.workloadIdentity")}
            value={identity.workloadIdentityName}
            unset={unset}
          />
          <IdentityValue
            label={t("agentTools.identity.runtimeRoleArn")}
            value={identity.runtimeRoleArn}
            unset={unset}
          />
          <IdentityValue
            label={t("agentTools.identity.externalSourceRoleArn")}
            value={identity.externalSourceRoleArn}
            unset={unset}
          />
          <IdentityValue
            label={t("agentTools.identity.gatewayRoleArn")}
            value={identity.gatewayRoleArn}
            unset={unset}
          />
          <IdentityValue
            label={t("agentTools.identity.cedarPrincipal")}
            value={identity.policyPrincipalId}
            unset={unset}
          />
          <IdentityValue
            label={t("agentTools.identity.verifiedAt")}
            value={identity.verifiedAt}
            unset={unset}
          />
        </dl>
      )}
    </section>
  );
}

function IdentityValue({
  label,
  value,
  unset,
}: {
  label: string;
  value: string | null;
  unset: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-all font-mono text-xs text-foreground">
        {value || unset}
      </dd>
    </div>
  );
}

// per-agent Cedar 층 폐기 배너 (ADR-0093 · ADR-0112). 「미배포」·「drift」 배지로 그리면
// 배선이 덜 된 것처럼 읽혀서 관리자가 «동기화» 를 누르는데, 그 버튼은 설계상 아무것도 만들지
// 않아요. 그래서 상태값을 그대로 말해 줘요 — 빈 상태가 아니라 폐기 배너예요.
function PerAgentPolicyDeprecatedNotice({ reason }: { reason?: string }) {
  const t = useTranslations("authorization");
  return (
    <div
      role="alert"
      className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900"
    >
      <b className="block text-[13px]">{t("agentTools.perAgentDeprecated.title")}</b>
      {/* `reason` 은 서버가 보낸 문장이에요 — 번역하지 않고 그대로 실어요. */}
      <p className="mt-1 leading-relaxed">
        {reason || t("agentTools.perAgentDeprecated.defaultReason")}
      </p>
      <p className="mt-1 leading-relaxed">
        {t.rich("agentTools.perAgentDeprecated.body", {
          b: (chunks) => <b>{chunks}</b>,
        })}
      </p>
    </div>
  );
}

function isPerAgentPolicyDeprecated(
  reconciliation?: AgentPolicyReconciliation,
): boolean {
  return reconciliation?.status === PER_AGENT_POLICY_DEPRECATED_STATUS;
}

function ReconciliationStatus({
  reconciliation,
  loading,
  error,
}: {
  reconciliation?: AgentPolicyReconciliation;
  loading: boolean;
  error: boolean;
}) {
  const t = useTranslations("authorization");
  if (loading) {
    return <LoadingRows label={t("agentTools.reconciliation.loading")} count={1} />;
  }
  if (error || !reconciliation) {
    return <InlineError message={t("agentTools.reconciliation.loadError")} />;
  }
  if (isPerAgentPolicyDeprecated(reconciliation)) {
    return <PerAgentPolicyDeprecatedNotice reason={reconciliation.reason} />;
  }

  const deployment = reconciliation.latest_deployment;
  const deploymentHasFindings =
    policyDeploymentFindings(deployment).length > 0;
  const reconciliationBadge = !deployment
    ? {
        label: t("agentTools.reconciliation.notDeployed"),
        className: "bg-slate-100 text-slate-700",
      }
    : deploymentHasFindings
      ? {
          label: t("agentTools.reconciliation.needsCheck"),
          className: "bg-amber-100 text-amber-800",
        }
      : reconciliation.in_sync
        ? {
            label: t("agentTools.reconciliation.inSync"),
            className: "bg-emerald-100 text-emerald-700",
          }
        : {
            label: t("agentTools.reconciliation.drift"),
            className: "bg-amber-100 text-amber-800",
          };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant="type"
          className={reconciliationBadge.className}
        >
          {reconciliationBadge.label}
        </Badge>
        {deployment && (
          deploymentHasFindings
            ? (
                <Badge
                  variant="type"
                  className="bg-amber-100 text-amber-800"
                >
                  finding
                </Badge>
              )
            : <StatusBadge status={deployment.status} />
        )}
        {deployment && (
          <Badge variant="outline">
            {t("agentTools.reconciliation.revision", { revision: deployment.revision })}
          </Badge>
        )}
        <Badge variant="outline">
          {t("agentTools.reconciliation.revisionLag", {
            lag: reconciliation.revision_lag,
          })}
        </Badge>
        {reconciliation.no_tool_access && (
          <Badge variant="type" className="bg-slate-100 text-slate-700">
            {t("agentTools.reconciliation.noToolAccess")}
          </Badge>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {deployment
          ? deployment.deployed_at
            ? t("agentTools.reconciliation.deployedAt", { when: deployment.deployed_at })
            : t("agentTools.reconciliation.notActiveYet")
          : t("agentTools.reconciliation.noRevision")}
      </p>
    </div>
  );
}

function PolicyDeploymentDetails({
  reconciliation,
  deploying,
  deployResult,
  deployError,
  onDeploy,
}: {
  reconciliation?: AgentPolicyReconciliation;
  deploying: boolean;
  deployResult?: AgentPolicyDeployResult;
  deployError: string;
  onDeploy: () => Promise<void>;
}) {
  const t = useTranslations("authorization");
  const deployment = reconciliation?.latest_deployment;
  const deprecated = isPerAgentPolicyDeprecated(reconciliation);
  const findings = Array.from(new Set([
    ...policyDeploymentFindings(deployment),
    ...policyDeploymentFindings(deployResult?.deployment),
  ]));

  return (
    <div className="space-y-4 border-t border-border pt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {deprecated
              ? t("agentTools.cedar.headingDeprecated")
              : t("agentTools.cedar.heading")}
          </h3>
          {/* 문장 안에 링크가 들어가요 — 세 조각으로 쪼개면 영어 어순이 깨져요. */}
          <p className="mt-1 text-xs text-muted-foreground">
            {t.rich(
              deprecated
                ? "agentTools.cedar.deprecatedNote"
                : "agentTools.cedar.activeNote",
              {
                b: (chunks) => <b>{chunks}</b>,
                link: (chunks) => (
                  <a
                    className="font-medium text-primary hover:underline"
                    href="#tool-bindings"
                  >
                    {chunks}
                  </a>
                ),
              },
            )}
          </p>
        </div>
        {/* ⚠️ 버튼을 지우거나 disabled 로 바꾸지 않았어요. 이 화면(`/admin/agents`)은 09-07 시연
            경로라 «동작» 변경이 금지예요. 이 라우트는 죽은 층에 **쓰지 않아요**(폐기 게이트가
            `SKIPPED_PER_AGENT_DEPRECATED` 만 돌려줘요) — ⑤ 처럼 「죽은 층에 성공적으로 쓰는」
            액션이 아니라서 IH-162 의 액션 삭제 범위 밖이에요. 잔여는 ADR-0112 Open risks. */}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onDeploy}
          disabled={deploying}
        >
          {deploying
            ? t("agentTools.cedar.deploying")
            : reconciliation?.in_sync
              ? t("agentTools.cedar.redeploy")
              : t("agentTools.cedar.sync")}
        </Button>
      </div>

      {deployResult && (
        <p
          className={
            policyDeploymentIsSuccessful(deployResult)
              ? "text-sm text-emerald-700"
              : "text-sm text-amber-800"
          }
        >
          {deployOutcomeMessage(t, deployResult.outcome)}
        </p>
      )}
      {deployError && <InlineError message={deployError} />}

      {deployment?.cedar_policy ? (
        <pre className="max-h-96 max-w-full overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-5 text-zinc-100">
          <code>{deployment.cedar_policy}</code>
        </pre>
      ) : (
        // 폐기된 층에서 「아직 배포된 정책 없음」은 «아직» 이 거짓이에요 — 앞으로도 안 생겨요.
        <p className="rounded-lg bg-muted/50 px-3 py-4 text-sm text-muted-foreground">
          {deprecated
            ? t("agentTools.cedar.noPolicyDeprecated")
            : t("agentTools.cedar.noPolicy")}
        </p>
      )}

      {findings.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-red-700">
            {t("agentTools.cedar.findings")}
          </h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-red-700">
            {findings.map((finding, index) => (
              <li key={`${index}:${finding}`} className="break-words">
                {finding}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const PERMISSION_GROUPS = [
  "ReadOnly",
  "ReadCreate",
  "ReadWrite",
  "FullAccess",
] as const;

// 값(`ReadOnly` 등)은 서버로 보내는 데이터라 그대로 두고, 옆에 붙는 사람 말만 옮겨요.
const PERMISSION_GROUP_LABEL_KEYS: Record<
  (typeof PERMISSION_GROUPS)[number],
  string
> = {
  ReadOnly: "agentTools.permissionGroup.labels.ReadOnly",
  ReadCreate: "agentTools.permissionGroup.labels.ReadCreate",
  ReadWrite: "agentTools.permissionGroup.labels.ReadWrite",
  FullAccess: "agentTools.permissionGroup.labels.FullAccess",
};

// ReadWrite·FullAccess는 최소 권한 원칙을 넘어서니 사유가 필수예요(서버도 422로 막아요).
function permissionGroupNeedsJustification(group: string): boolean {
  return group === "ReadWrite" || group === "FullAccess";
}

function PermissionGroupSelector({
  agentId,
  authorization,
  onSaved,
}: {
  agentId: string;
  authorization: AgentInvokeAuthorization;
  onSaved: (result: AgentPolicyDeployResult) => Promise<void>;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("authorization");
  const currentGroup = authorization.permission_group || "ReadOnly";
  const currentJustification = authorization.permission_group_justification ?? "";
  const [group, setGroup] = useState<string>(currentGroup);
  const [justification, setJustification] = useState(currentJustification);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [savedResult, setSavedResult] = useState<AgentPolicyDeployResult>();

  const needsJustification = permissionGroupNeedsJustification(group);
  const dirty = group !== currentGroup || justification !== currentJustification;
  const canSave =
    !busy && dirty && (!needsJustification || justification.trim().length > 0);
  const savedFindings = policyDeploymentFindings(savedResult?.deployment);
  const savedPolicySucceeded = savedResult
    ? policyDeploymentIsSuccessful(savedResult)
    : false;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSaved(false);
    setSavedResult(undefined);
    try {
      const response = await setAgentPermissionGroup(agentId, {
        permission_group: group,
        justification: justification.trim(),
      });
      setSavedResult(response.policy_deployment);
      setSaved(true);
      await onSaved(response.policy_deployment);
    } catch (caught) {
      setError(apiMessage(caught, t("agentTools.permissionGroup.saveFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="rounded-lg border border-border bg-muted/20 p-4"
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field
          label={t("agentTools.permissionGroup.fieldLabel")}
          htmlFor={`perm-group-${agentId}`}
          hint={t("agentTools.permissionGroup.fieldHint")}
        >
          <Select
            id={`perm-group-${agentId}`}
            value={group}
            onChange={(event) => setGroup(event.target.value)}
            className="w-full sm:w-64"
          >
            {PERMISSION_GROUPS.map((value) => (
              <option key={value} value={value}>
                {t(PERMISSION_GROUP_LABEL_KEYS[value])}
              </option>
            ))}
          </Select>
        </Field>
        <Badge variant="outline">
          {t("agentTools.permissionGroup.current", { group: currentGroup })}
        </Badge>
      </div>
      {needsJustification && (
        <div className="mt-3">
          <Field
            label={t("agentTools.permissionGroup.justificationLabel")}
            htmlFor={`perm-justify-${agentId}`}
            required
            hint={t("agentTools.permissionGroup.justificationHint")}
          >
            <textarea
              id={`perm-justify-${agentId}`}
              value={justification}
              onChange={(event) => setJustification(event.target.value)}
              rows={2}
              className={textAreaClass}
              placeholder={t("agentTools.permissionGroup.justificationPlaceholder")}
            />
          </Field>
        </div>
      )}
      {/* 옛 문구는 「Cedar가 그룹 범위 안의 tool만 남기고 나머지는 걸러내요」였고, 그건 **거짓**
          이에요. 2026-09-05 실측: `permission_group` 을 읽는 자리는 `agent_policy_compiler.py`
          에 세 곳뿐이고(import · `build_policy_spec` 인자 · 그 안의 `group_allows`) 전부
          **폐기된 per-agent 컴파일러** 안이에요. 살아 있는 공유 컴파일러
          (`compile_shared_gateway_policies` / `SharedGatewayPolicySpec`)에는 그 필드가 없고,
          `gateway_interceptor.py` 에는 `permission_group`·`allowed_tags` 가 **0회** 나와요. */}
      <p className="mt-3 text-xs text-muted-foreground">
        {t.rich("agentTools.permissionGroup.note", {
          b: (chunks) => <b>{chunks}</b>,
        })}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={!canSave}>
          {busy
            ? t("agentTools.permissionGroup.saving")
            : t("agentTools.permissionGroup.save")}
        </Button>
        {saved && !error && savedResult && (
          <div className="min-w-0">
            <p
              className={
                savedPolicySucceeded
                  ? "text-sm text-emerald-700"
                  : "text-sm text-amber-800"
              }
            >
              {savedPolicySucceeded
                ? t("agentTools.permissionGroup.savedOk")
                : t("agentTools.permissionGroup.savedWithOutcome", {
                    outcome: deployOutcomeMessage(t, savedResult.outcome),
                  })}
            </p>
            {savedFindings.length > 0 && (
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-amber-800">
                {savedFindings.map((finding, index) => (
                  <li key={`${index}:${finding}`} className="break-words">
                    {finding}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {error && <InlineError message={error} />}
      </div>
    </form>
  );
}

function ToolCandidateGroup({
  agentId,
  asset,
  bindings,
  onSaved,
}: {
  agentId: string;
  asset: AgentToolCandidateAsset;
  bindings: AgentToolBinding[];
  onSaved: (result?: AgentPolicyDeployResult) => Promise<void>;
}) {
  const t = useTranslations("authorization");
  const unavailable = candidateUnavailableReason(t, asset);
  const operationList = candidateOperationListPresentation(t, asset);

  return (
    <section className="overflow-hidden rounded-lg border border-border">
      <header className="flex flex-wrap items-start justify-between gap-2 bg-muted/30 px-4 py-3">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold">{asset.assetName}</h3>
          <p className="mt-0.5 break-all text-xs text-muted-foreground">
            {asset.assetId}{asset.version ? ` · v${asset.version}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {/* `APPROVED`·`CONNECTED` 는 서버 상태 코드라 번역하지 않아요 — 부재 쪽만 사람 말이에요. */}
          <StatusBadge
            status={
              asset.approved ? "APPROVED" : t("agentTools.candidate.notApproved")
            }
          />
          <StatusBadge
            status={
              asset.gatewayConnected
                ? "CONNECTED"
                : t("agentTools.candidate.notConnected")
            }
          />
        </div>
      </header>
      {unavailable && (
        <p className="border-t border-border bg-amber-50 px-4 py-2 text-xs text-amber-800">
          {unavailable}
        </p>
      )}
      {operationList.state !== "operations" ? (
        <p
          role={operationList.state === "unknown" ? "alert" : undefined}
          className={
            operationList.state === "unknown"
              ? "border-t border-amber-300 bg-amber-50 px-4 py-5 text-sm text-amber-900"
              : "border-t border-border px-4 py-5 text-sm text-muted-foreground"
          }
        >
          {operationList.message}
        </p>
      ) : (
        <div className="divide-y divide-border border-t border-border">
          {asset.operations.map((operation) => (
            <ToolCandidateRow
              key={operation.operationId}
              agentId={agentId}
              asset={asset}
              operation={operation}
              binding={findToolCandidateBinding(asset, operation, bindings)}
              onSaved={onSaved}
            />
          ))}
        </div>
      )}
    </section>
  );
}

const BINDING_LABEL_KEYS: Record<
  AgentToolCandidateOperation["bindingState"],
  string
> = {
  NONE: "agentTools.bindingState.NONE",
  REQUESTED: "agentTools.bindingState.REQUESTED",
  APPROVED: "agentTools.bindingState.APPROVED",
  REJECTED: "agentTools.bindingState.REJECTED",
};

function ToolCandidateRow({
  agentId,
  asset,
  operation,
  binding,
  onSaved,
}: {
  agentId: string;
  asset: AgentToolCandidateAsset;
  operation: AgentToolCandidateOperation;
  binding?: AgentToolBinding;
  onSaved: (result?: AgentPolicyDeployResult) => Promise<void>;
}) {
  const t = useTranslations("authorization");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requestJustification, setRequestJustification] = useState("");
  const { confirm, dialog } = useConfirm();

  async function act(action: "allow" | "approve" | "reject" | "revoke") {
    if (
      action === "approve" &&
      binding &&
      !(await confirm({
        title: t("agentTools.confirm.approveTitle"),
        description: t("agentTools.confirm.approveDescription", {
          justification: requestJustificationLabel(t, binding.request_justification),
        }),
        confirmLabel: t("agentTools.confirm.approveLabel"),
      }))
    ) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      let policyResult: AgentPolicyDeployResult | undefined;
      if (action === "approve" && binding) {
        const approved = await approveAgentToolBinding(binding);
        policyResult = approved.policy_deployment;
      } else if (action === "reject" && binding) {
        await rejectAgentToolBinding(binding);
      } else if (action === "revoke") {
        await putAgentToolBinding(
          agentId,
          asset.assetId,
          asset.version,
          operation.operationId,
          "REVOKED",
          binding?.request_justification ?? "",
        );
      } else if (action === "allow") {
        const requested = await putAgentToolBinding(
          agentId,
          asset.assetId,
          asset.version,
          operation.operationId,
          "ALLOWED",
          requestJustification,
        );
        const approved = await approveAgentToolBinding(requested);
        policyResult = approved.policy_deployment;
        setRequestJustification("");
      }
      await onSaved(policyResult);
    } catch (caught) {
      setError(agentToolBindingErrorMessage(t, caught));
      await onSaved().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  const requested = operation.bindingState === "REQUESTED";
  const active =
    operation.bindingState === "APPROVED" &&
    operation.desiredState === "ALLOWED";
  const needsRequestJustification = operation.sensitivity !== "READ";
  const canAllow =
    operation.ready &&
    (!needsRequestJustification || Boolean(requestJustification.trim()));

  return (
    <>
      <div className={requested ? "grid min-w-0 gap-3 bg-amber-50/60 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center" : "grid min-w-0 gap-3 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-all font-mono text-sm font-semibold">
            {operation.operationId}
          </span>
          <Badge
            variant="type"
            className={
              requested
                ? "bg-amber-100 text-amber-800"
                : active
                  ? "bg-emerald-100 text-emerald-700"
                  : operation.bindingState === "REJECTED"
                    ? "bg-red-100 text-red-700"
                    : "bg-slate-100 text-slate-600"
            }
          >
            {t(BINDING_LABEL_KEYS[operation.bindingState])}
          </Badge>
          {operation.desiredState === "REVOKED" && (
            <Badge variant="outline">{t("agentTools.row.revokeRequested")}</Badge>
          )}
        </div>
        <SensitivityDisclosure
          className="mt-1.5"
          sensitivity={operation.sensitivity}
          source={operation.sensitivitySource}
          status={asset.sensitivityStatus}
        />
        {requested && (
          <>
            <p className="mt-1 text-xs font-medium text-amber-800">
              {t("agentTools.row.proposedByRequester")}
            </p>
            <p className="mt-1 break-words text-sm">
              <span className="font-medium">{t("agentTools.row.justificationLabel")}</span>{" "}
              {requestJustificationLabel(t, binding?.request_justification)}
            </p>
          </>
        )}
        {!operation.ready && (
          <p className="mt-1 text-xs text-muted-foreground">
            {candidateUnavailableReason(t, asset)}
          </p>
        )}
        {!requested && !active && needsRequestJustification && (
          <div className="mt-3 max-w-xl">
            <Field
              label={t("agentTools.row.justificationFieldLabel")}
              htmlFor={`tool-justify-${asset.assetId}-${operation.operationId}`}
              required
            >
              <textarea
                id={`tool-justify-${asset.assetId}-${operation.operationId}`}
                value={requestJustification}
                onChange={(event) => setRequestJustification(event.target.value)}
                rows={2}
                maxLength={2000}
                className={textAreaClass}
                placeholder={t("agentTools.row.justificationPlaceholder")}
              />
            </Field>
          </div>
        )}
        {error && <div className="mt-2"><InlineError message={error} /></div>}
      </div>
      <div className="flex flex-wrap gap-2 md:justify-end">
        {requested ? (
          <>
            <Button
              size="sm"
              onClick={() => act("approve")}
              disabled={busy || !binding || !operation.ready}
              title={
                !operation.ready ? candidateUnavailableReason(t, asset) : undefined
              }
            >
              {busy
                ? t("agentTools.action.processing")
                : t("agentTools.action.approve")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="text-red-600"
              onClick={() => act("reject")}
              disabled={busy || !binding}
            >
              {t("agentTools.action.reject")}
            </Button>
          </>
        ) : active ? (
          <Button
            variant="outline"
            size="sm"
            className="text-red-600"
            onClick={() => act("revoke")}
            disabled={busy}
          >
            {busy ? t("agentTools.action.processing") : t("agentTools.action.revoke")}
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => act("allow")}
            disabled={busy || !canAllow}
            title={
              !operation.ready ? candidateUnavailableReason(t, asset) : undefined
            }
          >
            {busy ? t("agentTools.action.processing") : t("agentTools.action.allow")}
          </Button>
        )}
      </div>
      </div>
      {dialog}
    </>
  );
}

function InvokeAuthorizationForm({
  authorization,
  onSaved,
}: {
  authorization: AgentInvokeAuthorization;
  onSaved: () => Promise<void>;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("authorization");
  const [principals, setPrincipals] = useState(
    authorization.allowed_principals.map((sub) => ({ sub, groups: [] as string[] })),
  );
  const [groups, setGroups] = useState(authorization.allowed_groups);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CognitoUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const directory = useSWR(
    ALL_USERS_SWR_KEY,
    listAllCognitoUsers,
  );

  async function searchUsers(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = query.trim();
    if (!value) {
      setSearchError(t("agentTools.invoke.searchEmpty"));
      return;
    }
    setSearching(true);
    setSearchError("");
    try {
      const page = await listCognitoUsers({ query: value });
      let matches = filterCognitoUsers(page.items, value);
      if (matches.length === 0) {
        const allUsers = directory.data ?? await listAllCognitoUsers();
        matches = filterCognitoUsers(allUsers, value);
      }
      setResults(matches);
      if (matches.length === 0) setSearchError(t("agentTools.invoke.searchNoResults"));
    } catch (caught) {
      setSearchError(apiMessage(caught, t("agentTools.invoke.searchFailed")));
    } finally {
      setSearching(false);
    }
  }

  function addPrincipal(user: CognitoUser) {
    setPrincipals((current) =>
      current.some((item) => item.sub === user.sub)
        ? current
        : [...current, {
            sub: user.sub,
            groups: user.groups,
          }],
    );
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await putAgentInvokeAuthorization(authorization.agent_id, {
        allowed_principals: principals.map((item) => item.sub),
        allowed_groups: groups,
      });
      await onSaved();
    } catch (caught) {
      setError(apiMessage(caught, t("agentTools.invoke.saveFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <form onSubmit={searchUsers}>
            <Field
              label={t("agentTools.invoke.userFieldLabel")}
              htmlFor="invoke-user-search"
              hint={t("agentTools.invoke.userFieldHint")}
            >
              <div className="flex gap-2">
                <Input
                  id="invoke-user-search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="user@example.com"
                />
                <Button
                  type="submit"
                  variant="outline"
                  disabled={searching}
                  className="shrink-0 whitespace-nowrap [writing-mode:horizontal-tb]"
                >
                  <Icon name="search" size={15} />
                  {searching
                    ? t("agentTools.invoke.searching")
                    : t("agentTools.invoke.search")}
                </Button>
              </div>
            </Field>
          </form>
          {searchError && <div className="mt-2"><InlineError message={searchError} /></div>}
          {results.length > 0 && (
            <div className="mt-2 max-h-44 divide-y divide-border overflow-auto rounded-lg border border-border">
              {results.map((user) => (
                <button
                  key={user.sub}
                  type="button"
                  onClick={() => addPrincipal(user)}
                  disabled={principals.some((item) => item.sub === user.sub)}
                  className="flex w-full min-w-0 items-center justify-between gap-3 px-3 py-2 text-left hover:bg-accent disabled:opacity-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{user.name || user.email}</span>
                    <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
                  </span>
                  <span className="shrink-0 text-xs text-primary">
                    {t("agentTools.invoke.add")}
                  </span>
                </button>
              ))}
            </div>
          )}
          <ChipList
            items={principals.map((item) => {
              const user = [...results, ...(directory.data ?? [])].find(
                (candidate) => candidate.sub === item.sub,
              );
              return {
                key: item.sub,
                label: user
                  ? cognitoUserLabel(user, t("user.unnamed"))
                  : directory.isLoading
                    ? t("agentTools.invoke.userLoading")
                    : t("agentTools.invoke.userUnknown"),
              };
            })}
            empty={t("agentTools.invoke.emptyPrincipals")}
            onRemove={(sub) => setPrincipals((current) => current.filter((item) => item.sub !== sub))}
          />
        </div>
        <div>
          <span className="mb-1.5 block text-xs font-medium">
            {t("agentTools.invoke.groupsLabel")}
          </span>
          <div className="flex flex-wrap gap-2 rounded-lg border border-border p-3">
            {Array.from(new Set([
              "admin",
              "user",
              ...groups,
              ...results.flatMap((user) => user.groups),
              ...principals.flatMap((item) => item.groups),
            ])).sort().map((group) => {
              const selected = groups.includes(group);
              return (
                <Button
                  key={group}
                  type="button"
                  size="sm"
                  variant={selected ? "primary" : "outline"}
                  onClick={() =>
                    setGroups((current) =>
                      selected
                        ? current.filter((item) => item !== group)
                        : [...current, group],
                    )
                  }
                >
                  {group}
                </Button>
              );
            })}
          </div>
          <ChipList
            items={groups.map((group) => ({ key: group, label: group }))}
            empty={t("agentTools.invoke.emptyGroups")}
            onRemove={(group) => setGroups((current) => current.filter((item) => item !== group))}
          />
        </div>
      </div>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? t("agentTools.invoke.saving") : t("agentTools.invoke.save")}
        </Button>
        <Badge variant="outline">
          {t("agentTools.invoke.defaultEffect", {
            effect: authorization.default_effect,
          })}
        </Badge>
        {error && <InlineError message={error} />}
      </form>
    </div>
  );
}

function ChipList({
  items,
  empty,
  onRemove,
}: {
  items: { key: string; label: string }[];
  empty: string;
  onRemove: (key: string) => void;
}) {
  const t = useTranslations("authorization");
  return items.length === 0 ? (
    <p className="mt-2 text-xs text-muted-foreground">{empty}</p>
  ) : (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span
          key={item.key}
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-card py-1 pl-2.5 pr-1 text-xs"
        >
          <span className="max-w-64 truncate">{item.label}</span>
          <button
            type="button"
            onClick={() => onRemove(item.key)}
            className="rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={t("agentTools.invoke.removeChip", { label: item.label })}
            title={t("agentTools.invoke.remove")}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}
