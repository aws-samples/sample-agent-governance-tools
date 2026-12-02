import type { PublishRequestItem } from "./api/requests.ts";

const CATALOG_PENDING = new Set(["CREATING", "DRAFT", "PENDING_APPROVAL"]);
const CATALOG_APPROVED = new Set(["APPROVED"]);
const CATALOG_REJECTED = new Set(["REJECTED", "DEPRECATED"]);
const CATALOG_DELETED = new Set(["DELETED"]);
const VERDICT_APPROVED = new Set(["approved", "approved-override"]);
const VERDICT_REJECTED = new Set(["rejected", "auto-reject", "deprecated"]);

function catalogStatus(request: PublishRequestItem): string {
  return (request.catalog_status ?? "").toUpperCase();
}

function deploymentInProgress(request: PublishRequestItem): boolean {
  return request.status === "pending" || request.status === "running";
}

/**
 * 게시 상태 배지의 «메시지 키» 와 색을 돌려줘요.
 *
 * 순수 모듈이라 `t()` 를 부를 수 없어요(훅도 async 도 불가). 그래서 문구 대신 `requests`
 * namespace 의 키를 돌려주고, 렌더 지점에서 `t(labelKey)` 로 풀어요
 * (`src/i18n/AGENTS.md` §3).
 */
export function publishMeta(
  request: PublishRequestItem,
): { labelKey: string; cls: string } {
  if (request.phase === "BUILD_READBACK_REQUIRED") {
    return { labelKey: "status.buildReadbackRequired", cls: "bg-amber-50 text-amber-700" };
  }
  const status = catalogStatus(request);
  const verdict = request.governance?.verdict ?? "";

  if (CATALOG_DELETED.has(status)) {
    return { labelKey: "publishStatus.deleted", cls: "bg-slate-100 text-slate-600" };
  }
  if (CATALOG_APPROVED.has(status) || VERDICT_APPROVED.has(verdict)) {
    return { labelKey: "publishStatus.published", cls: "bg-emerald-50 text-emerald-700" };
  }
  if (CATALOG_REJECTED.has(status) || VERDICT_REJECTED.has(verdict)) {
    return { labelKey: "publishStatus.needsReview", cls: "bg-amber-50 text-amber-700" };
  }
  if (request.status === "failed") {
    return { labelKey: "publishStatus.publishFailed", cls: "bg-red-50 text-red-700" };
  }
  return { labelKey: "publishStatus.pendingApproval", cls: "bg-blue-50 text-blue-700" };
}

export function isRequestActive(request: PublishRequestItem): boolean {
  if (request.phase === "BUILD_READBACK_REQUIRED") return false;
  const status = catalogStatus(request);
  if (
    CATALOG_APPROVED.has(status) ||
    CATALOG_REJECTED.has(status) ||
    CATALOG_DELETED.has(status)
  ) {
    return false;
  }
  if (CATALOG_PENDING.has(status)) {
    return true;
  }
  if (
    request.governance?.scan_state === "scanning" ||
    request.governance?.overlap_state === "reviewing"
  ) {
    return true;
  }
  const verdict = request.governance?.verdict ?? "";
  if (VERDICT_APPROVED.has(verdict) || VERDICT_REJECTED.has(verdict)) {
    return false;
  }
  return deploymentInProgress(request);
}

/**
 * 실패한 요청을 사람이 읽을 한 줄로. 없으면 null.
 *
 * 두 모양을 받아요 — 배포 job 실패는 `{phase, message}`, 동기 등록 실패는
 * `{reason, remediation}`(CA-34) 예요. 하나만 알면 다른 쪽이 `[undefined] undefined` 로
 * 보여요. "실패했어요"만 남기지 않고 원인과 다음 행동을 함께 실어요.
 *
 * ⚠️ `phase`·`message`·`reason`·`remediation` 은 **API 가 만든 문자열**이라 이 함수가
 * 번역하지 않아요(그대로 통과). 이 함수가 소유한 문구는 «사유가 비었을 때» 한 줄뿐이고,
 * 그건 `t` 로 풀어요 — 순수 모듈이라 훅을 쓸 수 없어서 호출부의 `t` 를 받아요
 * (`src/i18n/AGENTS.md` §3).
 */
export function requestErrorText(
  request: PublishRequestItem,
  t: (key: string) => string,
): string | null {
  if (request.phase === "BUILD_READBACK_REQUIRED") {
    return t("buildReadbackRequiredError");
  }
  const error = request.error;
  if (!error) return null;
  const head = error.phase ? `[${error.phase}] ` : "";
  const body = error.message ?? error.reason ?? "";
  const tail = error.remediation ? ` — ${error.remediation}` : "";
  const text = `${head}${body}${tail}`.trim();
  return text || t("error.noReason");
}

export function shouldPokeRequest(request: PublishRequestItem): boolean {
  if (request.phase === "BUILD_READBACK_REQUIRED") return false;
  return (
    !!request.job_id &&
    !request.record_id &&
    deploymentInProgress(request) &&
    (request.kind === "deploy-mcp" || request.kind === "deploy-agent")
  );
}
