import type {
  AuditEvent,
  AuditTimelineFilters,
  AuditTimelinePage,
  AuditToolCall,
  AuditToolUsage,
} from "./api/audit.ts";
import type { CognitoUser } from "./api/users.ts";

export type {
  AuditEvent,
  AuditTimelineFilters,
  AuditTimelinePage,
  AuditToolCall,
  AuditToolUsage,
} from "./api/audit.ts";

export const AUDIT_EXPORT_MAX_ROWS = 5_000;
export const AUDIT_EXPORT_MAX_PAGES = 100;

/**
 * 화면 문구를 푸는 함수예요 — 호출부(컴포넌트)의 `useTranslations("adminAudit")` 를 그대로
 * 넘겨받아요.
 *
 * 왜 인자로 받나: 이 파일은 순수 모듈이라 훅도 async 도 못 써요. 판정(무엇을 보여줄지)은
 * 여기 남기고 문구만 카탈로그에서 풀어요 — 판정을 컴포넌트로 옮기면 완결성 비주장 계약
 * (ADR-0037 §4)을 지키는 계약 테스트가 무력해져요.
 */
export type AuditTranslate = (key: string, values?: Record<string, string | number>) => string;
const KST_OFFSET_MS = 9 * 60 * 60 * 1_000;

/**
 * `datetime-local` 입력(KST)을 UTC ISO 로 옮겨요.
 *
 * ⚠️ 아래 두 `throw` 의 문구는 **개발자용** 이에요 — 화면에 그대로 그리지 않아요.
 * 호출부(`AuditCallsClient.applyFilters`)가 실패를 잡아 카탈로그 문구
 * (`adminAudit.calls.filter.badDateTime`)로 그려요. 예외 메시지를 화면에 흘리면 문구가 두 벌이
 * 되고, 문구로 실패 «종류» 를 판정하는 유혹이 생겨요.
 */
export function kstInputToUtc(value: string): string {
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (!match) throw new Error("KST 일시 형식이 올바르지 않아요.");
  const [, year, month, day, hour, minute, second = "00"] = match;
  const instant = new Date(
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    ) - KST_OFFSET_MS,
  );
  if (Number.isNaN(instant.getTime())) {
    throw new Error("KST 일시 형식이 올바르지 않아요.");
  }
  return instant.toISOString();
}

export function utcToKstInput(value: Date | string): string {
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return "";
  return new Date(instant.getTime() + KST_OFFSET_MS)
    .toISOString()
    .slice(0, 19);
}

export function defaultAuditRange(now = new Date()): { from: string; to: string } {
  return {
    from: utcToKstInput(new Date(now.getTime() - 24 * 60 * 60 * 1_000)),
    to: utcToKstInput(now),
  };
}

export function formatKst(value: string, locale = "en"): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value || "-";
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

export function principalDisplay(
  t: AuditTranslate,
  principalId: string,
  users: ReadonlyMap<string, CognitoUser>,
): { primary: string; secondary: string; resolved: boolean } {
  const user = users.get(principalId);
  if (!user) {
    return {
      primary: principalId || "-",
      secondary: t("row.nameUnresolved"),
      // `resolved` 는 «표시 문구가 아닌» 판정이에요. 문구로 미해결을 알아내려 하면
      // 로케일이 바뀌는 순간 조용히 틀려요.
      resolved: false,
    };
  }
  return {
    primary: user.name || user.email || principalId,
    secondary: user.team || t("row.teamUnregistered"),
    resolved: true,
  };
}

/**
 * `workload_id` 로 agent 종류를 판정해요.
 *
 * ⚠️ 빈 값은 「관리형」이 아니라 「미기록」이에요. `record_agent_invoke_audit` 이
 * `workload_id=""` 로 쓰기 때문에(`access_router.py` `record_agent_invoke_audit`) 예전 판정은
 * **모든 호출 행을 근거 없이 「관리형」으로** 그렸어요. 값이 없으면 추측하지 않아요.
 *
 * ⚠️ 반환값은 «판정 슬러그» 예요 — 표시 문구가 아니에요. 옛 판은 「관리형」·「외부」·「미기록」
 * 한국어를 그대로 돌려주고 화면이 그 문자열로 `===` 비교를 했어요. 그러면 문구를 로케일에
 * 따라 바꾸는 순간 배지 색과 CSV 값이 조용히 어긋나요. 문구는 카탈로그
 * `adminAudit.agentKind.<슬러그>` 에 있어요.
 */
export type AgentKind = "managed" | "external" | "unrecorded";

export function agentKind(workloadId: string): AgentKind {
  const normalized = (workloadId ?? "").trim();
  if (!normalized) return "unrecorded";
  return normalized.startsWith("agora-external-") ? "external" : "managed";
}

/** 판정 슬러그 → 카탈로그 키. 화면과 CSV 가 같은 표를 써요. */
export function agentKindKey(kind: AgentKind): string {
  return `agentKind.${kind}`;
}

/**
 * 감사 이벤트 종류를 관리자용 사람 말 라벨로 옮겨요.
 *
 * 모르는 값이 오면 조용히 「호출」로 떨어지지 않아요 — 원문을 그대로 드러내요.
 * 판정 함수라 컴포넌트 밖(순수 함수)에 두고 계약 테스트로 묶어요.
 */
export function auditEventTypeDisplay(
  t: AuditTranslate,
  eventType: string,
): {
  label: string;
  kind: "invoke" | "decision" | "admin" | "security" | "unknown";
} {
  switch (eventType) {
    case "AGENT_INVOKE":
      return { label: t("eventType.AGENT_INVOKE"), kind: "invoke" };
    case "AUTHORIZATION_DECISION":
      return { label: t("eventType.AUTHORIZATION_DECISION"), kind: "decision" };
    case "SECURITY_REJECTION":
      return { label: t("eventType.SECURITY_REJECTION"), kind: "security" };
    case "AGENT_POLICY_DEPLOYMENT":
      return { label: t("eventType.AGENT_POLICY_DEPLOYMENT"), kind: "admin" };
    case "AGENT_TOOL_BINDING_REQUESTED":
      return { label: t("eventType.AGENT_TOOL_BINDING_REQUESTED"), kind: "admin" };
    case "AGENT_TOOL_BINDING_APPROVED":
      return { label: t("eventType.AGENT_TOOL_BINDING_APPROVED"), kind: "admin" };
    case "AGENT_TOOL_BINDING_REJECTED":
      return { label: t("eventType.AGENT_TOOL_BINDING_REJECTED"), kind: "admin" };
    case "AGENT_TOOL_BINDING_REVOKED":
      return { label: t("eventType.AGENT_TOOL_BINDING_REVOKED"), kind: "admin" };
    case "WORKLOAD_IDENTITY_REVOKED":
      return { label: t("eventType.WORKLOAD_IDENTITY_REVOKED"), kind: "admin" };
    case "FAIL_CLOSED_AUTHORIZATION_GATE_APPROVED":
      return {
        label: t("eventType.FAIL_CLOSED_AUTHORIZATION_GATE_APPROVED"),
        kind: "admin",
      };
    case "ASSET_CAPABILITY_ASSET_PURGE_DELETED":
      return {
        label: t("eventType.ASSET_CAPABILITY_ASSET_PURGE_DELETED"),
        kind: "admin",
      };
    case "ASSET_CAPABILITY_REREGISTRATION_DELETED":
      return {
        label: t("eventType.ASSET_CAPABILITY_REREGISTRATION_DELETED"),
        kind: "admin",
      };
    case "ASSET_CAPABILITY_ASSET_PURGE_CLEANUP_UNKNOWN":
      return {
        label: t("eventType.ASSET_CAPABILITY_ASSET_PURGE_CLEANUP_UNKNOWN"),
        kind: "unknown",
      };
    case "ASSET_CAPABILITY_REREGISTRATION_CLEANUP_UNKNOWN":
      return {
        label: t("eventType.ASSET_CAPABILITY_REREGISTRATION_CLEANUP_UNKNOWN"),
        kind: "unknown",
      };
    default:
      return {
        label: eventType
          ? t("eventType.unknown", { eventType })
          : t("eventType.unrecorded"),
        kind: "unknown",
      };
  }
}

/** `decision=ALLOW` 와 별개인 Runtime 실행 결과 (ADR-0065). */
export function invocationOutcomeDisplay(
  t: AuditTranslate,
  item: Pick<AuditEvent, "event_type" | "invocation_outcome">,
): { label: string; tone: "success" | "failure" | "unknown" } | null {
  if (item.event_type !== "AGENT_INVOKE") return null;
  switch (item.invocation_outcome) {
    case "SUCCESS":
      return { label: t("outcome.success"), tone: "success" };
    case "FAILED":
      return { label: t("outcome.failure"), tone: "failure" };
    default:
      // 빈 문자열은 필드가 없던 옛 레코드예요. 성공으로 간주하지 않아요.
      return { label: t("outcome.unrecorded"), tone: "unknown" };
  }
}

export type AuditToolCallDisplay = {
  /** `${target}___${tool}` 전체 이름 — 툴팁·CSV 용이에요. */
  fullName: string;
  /** Gateway Target 이름 (`___` 앞쪽). */
  targetName: string;
  /** 표에 그리는 짧은 도구 이름 (`___` 뒤쪽). */
  toolName: string;
  callCount: number;
  successCount: number;
  errorCount: number;
};

/** `${target}___${tool}` 를 쪼개요. 구분자가 없으면 통째로 도구 이름으로 둬요. */
export function splitGatewayToolName(name: string): {
  targetName: string;
  toolName: string;
} {
  const index = (name ?? "").indexOf("___");
  if (index < 0) return { targetName: "", toolName: name ?? "" };
  return {
    targetName: name.slice(0, index),
    toolName: name.slice(index + 3),
  };
}

export function toolCallDisplay(tool: AuditToolCall): AuditToolCallDisplay {
  const { targetName, toolName } = splitGatewayToolName(tool.name);
  return {
    fullName: tool.name,
    targetName,
    toolName,
    callCount: tool.call_count ?? 0,
    successCount: tool.success_count ?? 0,
    errorCount: tool.error_count ?? 0,
  };
}

/**
 * ⚠️ 이 표의 기대값 소유자는 **백엔드 writer** 예요 — 이 파일이 아니에요.
 *
 * 첫 판이 `invocation_failed` 를 빠뜨렸어요. 그건 «호출이 실패한 턴» 이 쓰는 이유
 * (`playground/router.py` `_unknown_invocation_usage("invocation_failed")`) 이고, 관리자가
 * 감사 로그에서 **가장 먼저 열어 볼 행**이라 하필 그 자리에서 날 문자열이 보였어요. 표를 눈으로
 * 채웠기 때문에 생긴 누락이라, `api/tests/test_audit_tool_usage.py` 가 api 소스에서 이유
 * 리터럴을 긁어 이 표와 대조해요 — 새 이유를 백엔드에 추가하면 그 테스트가 빨개져요.
 */
const TOOL_USAGE_REASON_MESSAGES: Record<string, string> = {
  invalid_or_excess_tool_names:
    "이름 형식·개수 제한을 넘은 도구 이름을 버렸어요.",
  invocation_failed:
    "이 호출이 실패해서 어떤 도구를 불렀는지 기록되지 않았어요.",
  tool_names_not_declared:
    "Registry 에 선언되지 않은 도구 이름을 버렸어요.",
  agent_usage_not_reported:
    "agent 가 사용량을 보고하지 않았어요 (구 scaffold 재배포가 필요해요).",
  agent_usage_invalid: "agent 가 보고한 사용량 형식이 올바르지 않았어요.",
  usage_recording_failed: "사용량 기록이 실패했어요.",
  tool_usage_throttled: "사용량 원장 조회가 제한돼 확인하지 못했어요.",
  tool_usage_access_denied:
    "사용량 원장을 읽을 권한이 없어 확인하지 못했어요.",
  tool_usage_unavailable: "사용량 원장을 읽지 못했어요.",
  tool_usage_incomplete: "사용량 원장 일부를 읽지 못했어요.",
  invocation_id_missing: "감사 행에 invocation_id 가 없어 짝을 찾지 못했어요.",
};

/**
 * ⚠️ 이 함수는 **아직 i18n 으로 안 넘어간 호출부용** 이에요.
 *
 * `lib/playground/selfReportedTools.ts` 가 같은 표를 재사용하는데 그 화면은 이 작업의 범위
 * (namespace `adminAudit`)가 아니에요. 시그니처와 반환값을 그대로 두는 이유가 그거예요 —
 * 여기서 키를 돌려주면 playground 화면이 조용히 `toolUsageReason.…` 를 인쇄해요.
 * 그 화면이 넘어오면 이 함수와 위 표의 한국어 값을 지우고 `toolUsageReasonKey` 만 남겨요.
 */
export function toolUsageReasonMessage(reason: string): string {
  if (!reason) return "이유가 기록되지 않았어요.";
  return TOOL_USAGE_REASON_MESSAGES[reason] ?? `확인되지 않은 이유 (${reason})`;
}

/**
 * 같은 표의 슬러그를 카탈로그 키로 옮겨요. 모르는 슬러그는 `null` — 호출부가 원문을 괄호로
 * 드러내요(문장을 지어내지 않는 규칙).
 *
 * ⚠️ 아는 슬러그의 집합은 `TOOL_USAGE_REASON_MESSAGES` 하나예요. `api/tests/
 * test_audit_tool_usage.py` 가 백엔드 writer 소스에서 이유 리터럴을 긁어 그 표와 대조하니,
 * 표를 두 벌로 만들면 그 게이트가 한쪽만 지켜요.
 */
export function toolUsageReasonKey(reason: string): string | null {
  if (!reason) return null;
  return reason in TOOL_USAGE_REASON_MESSAGES
    ? `toolUsageReason.${reason}`
    : null;
}

/** 슬러그를 화면 문구로. 모르는 슬러그는 원문을 괄호로 드러내요. */
export function toolUsageReasonText(
  t: AuditTranslate,
  reason: string,
): string {
  if (!reason) return t("toolUsageReason.unrecorded");
  const key = toolUsageReasonKey(reason);
  return key ? t(key) : t("toolUsageReason.unknown", { reason });
}

export type AuditToolUsageCell = {
  /**
   * 다섯 상태를 서로 접지 않아요.
   *
   * - `not_applicable` — 호출 행이 아니라 도구 개념이 없어요.
   * - `tools` — 보고된 도구 목록이 있어요.
   * - `no_tools` — 도구를 안 썼다고 보고했어요.
   * - `unknown` — 관측 실패예요. 「도구 없음」이 아니에요.
   * - `not_recorded` — 사용량 항목 자체가 없는 옛 레코드예요.
   */
  kind: "not_applicable" | "tools" | "no_tools" | "unknown" | "not_recorded";
  label: string;
  detail: string;
  tools: AuditToolCallDisplay[];
  source: string;
};

/**
 * 감사 행 하나에 그릴 도구 셀을 정해요.
 *
 * `serverReported=false` 는 응답에 `tool_usage` 키 자체가 없다는 뜻이에요(옛 백엔드).
 * 그건 「기록 없음」이 아니라 미관측이라 `unknown` 으로 그려요.
 */
export function auditToolUsageCell(
  t: AuditTranslate,
  item: Pick<AuditEvent, "event_type">,
  usage: AuditToolUsage | undefined,
  serverReported = true,
): AuditToolUsageCell {
  const empty = { tools: [] as AuditToolCallDisplay[], source: "" };
  if (item.event_type !== "AGENT_INVOKE") {
    return {
      kind: "not_applicable",
      label: t("toolCell.notApplicable"),
      detail: "",
      ...empty,
    };
  }
  if (!usage) {
    if (!serverReported) {
      return {
        kind: "unknown",
        label: t("toolCell.unobserved"),
        detail: t("toolCell.detail.noSummaryInResponse"),
        ...empty,
      };
    }
    return {
      kind: "not_recorded",
      label: t("toolCell.notRecorded"),
      detail: t("toolCell.detail.noUsageRecord"),
      ...empty,
    };
  }
  const tools = (usage.tools ?? []).map(toolCallDisplay);
  if (usage.status === "unknown") {
    const reason = toolUsageReasonText(t, usage.reason);
    const detail =
      usage.discarded_count > 0
        ? `${reason} ${t("toolCell.detail.discarded", { count: usage.discarded_count })}`
        : reason;
    return {
      kind: "unknown",
      label: t("toolCell.unobserved"),
      detail,
      tools,
      source: usage.source,
    };
  }
  if (usage.status === "not_recorded") {
    return {
      kind: "not_recorded",
      label: t("toolCell.notRecorded"),
      detail: t("toolCell.detail.noUsageRecord"),
      ...empty,
    };
  }
  if (tools.length === 0) {
    const reported = t("toolCell.detail.noMcpToolsReported");
    return {
      kind: "no_tools",
      label: t("toolCell.noTools"),
      detail: reported,
      tools,
      source: usage.source,
    };
  }
  return {
    kind: "tools",
    // 도구 목록이 있으면 라벨 자리에 아무것도 안 그려요 — 번역 대상 문구가 아니라
    // 「라벨 없음」이라는 구조값이에요.
    label: "",
    detail: "",
    tools,
    source: usage.source,
  };
}

/** 여러 페이지의 `tool_usage` 를 `event_id` → 항목 맵으로 합쳐요. */
export function auditToolUsageIndex(
  pages: readonly Pick<AuditTimelinePage, "tool_usage">[],
): { byEventId: Map<string, AuditToolUsage>; serverReported: boolean } {
  const byEventId = new Map<string, AuditToolUsage>();
  let serverReported = pages.length === 0;
  for (const page of pages) {
    if (!Array.isArray(page.tool_usage)) continue;
    serverReported = true;
    for (const row of page.tool_usage) byEventId.set(row.event_id, row);
  }
  return { byEventId, serverReported };
}

/** 도구 셀을 한 줄 텍스트로 (CSV·툴팁 용). 전체 이름을 써요. */
export function toolUsageSummaryText(cell: AuditToolUsageCell): string {
  if (cell.kind === "tools") {
    return cell.tools
      .map((tool) => `${tool.fullName} ×${tool.callCount}`)
      .join(" | ");
  }
  return cell.detail ? `${cell.label} — ${cell.detail}` : cell.label;
}

/**
 * ⚠️ 이름을 못 찾았다는 사실은 `resolved` 로 알려요 — 표시 문구로 알아내지 않아요.
 *
 * 옛 판은 CSV 가 `agent.secondary === "이름 미확인"` 으로 미해결을 판정했어요. 그 문구가
 * 로케일에 따라 바뀌면 비교가 «조용히» 항상 거짓이 돼서, 이름이 없는 행에도 agent ID 가
 * 이름 칸에 들어갔을 거예요.
 */
export function agentDisplay(
  t: AuditTranslate,
  agentId: string,
  agents: ReadonlyMap<string, string>,
): { primary: string; secondary: string; resolved: boolean } {
  const name = agents.get(agentId)?.trim();
  if (!name) {
    return {
      primary: agentId || "-",
      secondary: t("row.nameUnresolved"),
      resolved: false,
    };
  }
  return {
    primary: name,
    secondary: agentId,
    resolved: true,
  };
}

export function auditOperationDisplay(
  t: AuditTranslate,
  operationId: string,
): {
  label: string;
  kind: "agent" | "admin" | "other";
} {
  switch (operationId) {
    case "agent-invoke":
      return { label: t("operation.agentInvoke"), kind: "agent" };
    case "policy-deploy":
      return { label: t("operation.policyDeploy"), kind: "admin" };
    default:
      // 모르는 동작 ID 는 원문을 그대로 드러내요 — 지어내지 않아요.
      return { label: operationId || t("operation.unknown"), kind: "other" };
  }
}

export function auditFindingLines(
  item: Pick<AuditEvent, "validation_findings">,
): string[] {
  if (!Array.isArray(item.validation_findings)) return [];
  return item.validation_findings.flatMap((finding) => {
    if (typeof finding !== "string") return [];
    const normalized = finding.trim();
    return normalized ? [normalized] : [];
  });
}

export function timelineListState(
  page: AuditTimelinePage,
): "unknown" | "data" | "continuation" | "empty" {
  if (page.coverage.status === "unknown") return "unknown";
  if (page.items.length > 0) return "data";
  if (page.next_cursor) return "continuation";
  return "empty";
}

export function coverageReasonMessage(
  t: AuditTranslate,
  reason: AuditTimelinePage["coverage"]["reason"],
): string {
  switch (reason) {
    case "index_backfilling":
    case "index_missing":
    case "index_disappeared":
    case "backfill_not_run":
    case "backfill_in_progress":
    case "backfill_failed":
    case "range_before_backfill":
    case "range_partially_backfilled":
    case "coverage_access_denied":
    case "coverage_throttled":
    case "coverage_unavailable":
    case "query_access_denied":
    case "query_throttled":
      // 사유별 문구는 서로 접지 않아요 — 카탈로그 키가 사유 슬러그와 1:1 이에요.
      return t(`coverage.${reason}`);
    default:
      // 모르는 사유엔 문장을 지어내지 않아요. 화면은 슬러그 원문을 함께 그려요.
      return "";
  }
}

/**
 * 관측 범위가 미확인이면 CSV 를 만들지 않아요 — 「미관측」을 완전한 목록처럼 내보내지 않으려고요.
 *
 * ⚠️ `message` 는 개발자용이에요. 화면 문구는 호출부가 `instanceof` 로 갈라
 * `adminAudit.calls.export.coverageUnknown` 을 그려요.
 */
export class AuditCoverageUnknownError extends Error {
  readonly reason: AuditTimelinePage["coverage"]["reason"];

  constructor(reason: AuditTimelinePage["coverage"]["reason"]) {
    super("감사 범위를 확인할 수 없어 CSV를 만들지 않았어요.");
    this.name = "AuditCoverageUnknownError";
    this.reason = reason;
  }
}

export async function collectAuditExport(
  filters: Omit<AuditTimelineFilters, "cursor" | "limit">,
  fetchPage: (filters: AuditTimelineFilters) => Promise<AuditTimelinePage>,
  options: {
    maxRows?: number;
    maxPages?: number;
    onProgress?: (rows: number, pages: number) => void;
  } = {},
): Promise<{
  items: AuditEvent[];
  pages: number;
  truncated: boolean;
  toolUsage: Map<string, AuditToolUsage>;
  toolUsageReported: boolean;
}> {
  const maxRows = options.maxRows ?? AUDIT_EXPORT_MAX_ROWS;
  const maxPages = options.maxPages ?? AUDIT_EXPORT_MAX_PAGES;
  const items: AuditEvent[] = [];
  const collectedPages: Pick<AuditTimelinePage, "tool_usage">[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;

  const finish = (truncated: boolean) => {
    const { byEventId, serverReported } = auditToolUsageIndex(collectedPages);
    return {
      items,
      pages,
      truncated,
      toolUsage: byEventId,
      toolUsageReported: serverReported,
    };
  };

  while (items.length < maxRows && pages < maxPages) {
    const page = await fetchPage({ ...filters, cursor, limit: 200 });
    pages += 1;
    if (page.coverage.status === "unknown") {
      throw new AuditCoverageUnknownError(page.coverage.reason);
    }
    const remaining = maxRows - items.length;
    const pageWasCut = page.items.length > remaining;
    items.push(...page.items.slice(0, remaining));
    collectedPages.push({ tool_usage: page.tool_usage });
    options.onProgress?.(items.length, pages);
    if (!page.next_cursor) return finish(pageWasCut);
    if (seen.has(page.next_cursor)) return finish(true);
    seen.add(page.next_cursor);
    cursor = page.next_cursor;
  }

  return finish(Boolean(cursor));
}

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text.trimStart())) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/**
 * 감사 이벤트를 CSV 로 내보내요. 관리자가 «내려받아 보관하는» 파일이에요.
 *
 * ⚠️ **머리글 20 칸은 한국어로 고정이에요 — 로케일을 따르지 않아요.**
 * 내보낸 파일은 앱 밖에 남고, 기존 스프레드시트·스크립트가 그 열 이름으로 칸을 찾아요.
 * 화면 언어를 바꿨다고 내보내기 «형식» 이 바뀌면 그 도구가 조용히 깨져요. 그래서 머리글은
 * 카탈로그로 옮기지 않고 여기 리터럴로 못박아 뒀어요.
 *
 * 값 칸은 화면과 같은 판정 함수를 거치므로 화면 언어를 따라가요. 기본 로케일이 `ko` 라
 * 지금까지 내려받던 파일과 바이트가 같아요.
 */
export function auditEventsCsv(
  t: AuditTranslate,
  items: AuditEvent[],
  users: ReadonlyMap<string, CognitoUser>,
  agents: ReadonlyMap<string, string>,
  toolUsage: ReadonlyMap<string, AuditToolUsage> = new Map(),
  toolUsageReported = true,
): string {
  // 고정 머리글 — 위 주석의 이유로 번역 대상이 아니에요.
  const headers = [
    "일시(KST)",
    "principal_id",
    "사용자 이름",
    "부서",
    "Agent 이름",
    "Agent ID",
    "Agent 종류",
    "이벤트 종류",
    "이벤트 종류 ID",
    "동작",
    "동작 ID",
    "실행 결과",
    // 도구 이름과 카운터만이에요. 인자·결과는 담지 않아요(ADR-0065).
    "도구 관측 상태",
    "도구 호출 (agent 자기보고)",
    "도구 관측 사유",
    "asset_id",
    "결과",
    "사유",
    "validation findings",
    "invocation_id",
  ];
  const rows = items.map((item) => {
    const user = users.get(item.principal_id);
    const agent = agentDisplay(t, item.agent_id, agents);
    const operation = auditOperationDisplay(t, item.operation_id);
    const eventType = auditEventTypeDisplay(t, item.event_type);
    const outcome = invocationOutcomeDisplay(t, item);
    const cell = auditToolUsageCell(
      t,
      item,
      toolUsage.get(item.event_id),
      toolUsageReported,
    );
    return [
      // ⚠️ 시각은 항상 KST 예요 (`formatKst`). 로케일에 맡기지 않아요 — 저장소 전체가
      // KST 기준이고, 내보낸 파일의 시각이 보는 사람에 따라 달라지면 안 돼요.
      formatKst(item.timestamp),
      item.principal_id,
      user?.name || t("row.nameUnresolved"),
      user?.team || "",
      // 이름 해결 여부는 문구 비교가 아니라 `resolved` 판정으로 봐요.
      agent.resolved ? agent.primary : t("row.nameUnresolved"),
      item.agent_id,
      t(agentKindKey(agentKind(item.workload_id))),
      eventType.label,
      item.event_type,
      operation.label,
      item.operation_id,
      outcome?.label ?? t("toolCell.notApplicable"),
      cell.kind === "tools" ? t("csv.observed") : cell.label,
      cell.tools
        .map((tool) => `${tool.fullName} ×${tool.callCount}`)
        .join("\n"),
      cell.detail,
      item.asset_id,
      item.decision,
      item.reason,
      auditFindingLines(item).join("\n"),
      item.invocation_id,
    ];
  });
  return [headers, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}
