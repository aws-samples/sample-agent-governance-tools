import type {
  AgentToolBinding,
  AgentToolCandidateAsset,
  AgentToolCandidateOperation,
  AgentToolCandidates,
  AgentToolProposal,
} from "./api/identity";

/**
 * 번역 함수의 최소 계약 — `useTranslations("authorization")` 의 반환값을 그대로 받아요.
 *
 * 순수 모듈이라 훅도 `getTranslations` 도 쓸 수 없어요(`src/i18n/AGENTS.md` §3).
 */
export type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

/** 후보를 지금 허용할 수 없는 이유의 «메시지 키». 허용 가능하면 `""` 예요. */
export function candidateUnavailableReasonKey(
  asset: AgentToolCandidateAsset,
): string {
  if (!asset.found) return "agentTools.candidate.assetNotFound";
  if (!asset.approved) return "agentTools.candidate.assetNotApproved";
  if (!asset.gatewayConnected) return "agentTools.candidate.gatewayNotConnected";
  return "";
}

/** 위 키를 문구로. 허용 가능하면 `""` — 「이유 없음」을 문장으로 지어내지 않아요. */
export function candidateUnavailableReason(
  t: Translate,
  asset: AgentToolCandidateAsset,
): string {
  const key = candidateUnavailableReasonKey(asset);
  return key ? t(key) : "";
}

export function candidateOperationListPresentation(
  t: Translate,
  asset: AgentToolCandidateAsset,
): {
  state: "missing" | "unknown" | "empty" | "operations";
  message: string;
} {
  if (!asset.found) {
    return {
      state: "missing",
      message: t("agentTools.candidate.listMissing"),
    };
  }
  if (asset.sensitivityStatus === "unknown") {
    // 사유는 서버가 관측한 값이에요 — 없을 때만 화면 문구로 「미확인」이라고 말해요.
    const reason =
      asset.sensitivityReason?.trim() ||
      t("agentTools.candidate.listUnknownReasonFallback");
    return {
      state: "unknown",
      message: t("agentTools.candidate.listUnknown", { reason }),
    };
  }
  if (asset.operations.length === 0) {
    return {
      state: "empty",
      message: t("agentTools.candidate.listEmpty"),
    };
  }
  return { state: "operations", message: "" };
}

export function readyToolProposals(
  candidates: AgentToolCandidates,
  requestJustifications: Record<string, string> = {},
): AgentToolProposal[] {
  return candidates.mcpAssets.flatMap((asset) =>
    asset.operations
      .filter((operation) => operation.ready)
      .map((operation) => ({
        asset_id: asset.assetId,
        asset_version: asset.version,
        operation_id: operation.operationId,
        request_justification:
          requestJustifications[
            `${asset.assetId}:${asset.version}:${operation.operationId}`
          ] ?? "",
      })),
  );
}

export function requestJustificationLabel(
  t: Translate,
  value: string | undefined,
): string {
  return value?.trim() || t("agentTools.justification.none");
}

export function findToolCandidateBinding(
  asset: AgentToolCandidateAsset,
  operation: AgentToolCandidateOperation,
  bindings: AgentToolBinding[],
): AgentToolBinding | undefined {
  const matchingOperation = bindings.filter(
    (binding) =>
      binding.asset_id === asset.assetId &&
      binding.operation_id === operation.operationId,
  );

  return (
    matchingOperation.find(
      (binding) => binding.asset_version === asset.version,
    ) ??
    (matchingOperation.length === 1 &&
    (!matchingOperation[0].asset_version || !asset.version)
      ? matchingOperation[0]
      : undefined)
  );
}
