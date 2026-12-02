// 도구별 «호출 주체» 관리 화면(/admin/tool-access)의 판정·문구·일괄 제출 조정.
//
// 화면 컴포넌트에 두지 않는 이유: web 테스트 러너는 `node --experimental-strip-types` 라
// JSX 를 변환하지 못해요(`web/package.json` 의 test 목록에 `.tsx` 가 0개예요). 판정을 여기
// 두면 테스트가 돌고, 컴포넌트는 그리기만 해요.
//
// **이 화면의 축은 도구예요** — ADR-0099 결정 7. `/admin/tool-authorization` 은 ④층(agent 가
// 신청한 도구)을 승인하는 화면이고, 이 화면은 ⑦층(이 도구를 부를 자격이 있는 사람·그룹)을
// CRUD 해요. 두 축은 서로 무관해요: ⑦은 「그 사람이 어떤 agent 로 부르든 같다」예요. 그래서
// 두 화면을 합치지 않아요.

import type {
  ToolGrant,
  ToolGrantObservation,
  ToolGrantSubjectKind,
  ToolGrantInput,
  ToolGrantMutation,
} from "./api/toolAccess";
import type { AssetToolDrift, ToolDriftEntry } from "./api/mcpToolDrift";
import type {
  AgentToolBinding, AgentToolBindingApproval, AgentToolBindingMutation,
  AgentToolCandidates, SharedPolicyProvisioning,
} from "./api/identity";
import { policyDeploymentIsSuccessful } from "./agentPolicyDeployment.ts";
import { ApiError } from "./api/client.ts";
import type { ToolAgentBinding, ToolAgentBindingPage } from "./api/toolAccessBindings";
import type { CognitoUser } from "./api/users";
import {
  blastRadiusMessage,
  type BlastRadiusSubject,
  type Translate,
} from "./authorizationChain.ts";

/** Decode access_router.list_tool_agent_bindings's camel-case wire contract. */
export function decodeToolAgentBindingPage(
  value: unknown, assetId: string, operationId: string,
): ToolAgentBindingPage {
  function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid binding response");
    return value as Record<string, unknown>;
  }
  function text(row: Record<string, unknown>, key: string): string {
    if (typeof row[key] !== "string") throw new Error(`Invalid binding field: ${key}`);
    return row[key];
  }
  function integer(row: Record<string, unknown>, key: string, minimum: number): number {
    const value = row[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) throw new Error(`Invalid pagination field: ${key}`);
    return value;
  }
  const wire = object(value);
  const pagination = object(wire.pagination);
  if (!Array.isArray(wire.bindings)) throw new Error("Invalid bindings list");
  const bindings = wire.bindings.map((item): ToolAgentBinding => {
    const row = object(item);
    const agentId = text(row, "agentId");
    const version = text(row, "assetVersion");
    if (!agentId || !version || text(row, "assetId") !== assetId || text(row, "operationId") !== operationId) {
      throw new Error("Mismatched binding coordinates");
    }
    return {
      agent_record_id: agentId, asset_id: assetId, asset_version: version, operation_id: operationId,
      gateway_action: text(row, "gatewayAction"),
      approval_state: text(row, "approvalState") as ToolAgentBinding["approval_state"],
      desired_state: text(row, "desiredState") as ToolAgentBinding["desired_state"],
      effective_state: text(row, "effectiveState") as ToolAgentBinding["effective_state"],
      approved_by: text(row, "approvedBy"), approved_at: text(row, "approvedAt"),
      request_justification: text(row, "requestJustification"),
      agentName: text(row, "agentName"), agentVersion: text(row, "agentVersion"),
      agentNameEn: typeof row.agentNameEn === "string" ? row.agentNameEn : undefined,
      ownerName: typeof row.ownerName === "string" ? row.ownerName : undefined,
      ownerNameEn: typeof row.ownerNameEn === "string" ? row.ownerNameEn : undefined,
      ownerEmail: typeof row.ownerEmail === "string" ? row.ownerEmail : undefined,
      ownerLabelReason: typeof row.ownerLabelReason === "string" ? row.ownerLabelReason
        : row.ownerLabelReason === null ? null : undefined,
    };
  });
  return {
    assetId, operationId, bindings, page: integer(pagination, "page", 1),
    pageSize: integer(pagination, "page_size", 1), total: integer(pagination, "total_items", 0),
    observed: wire.registryObserved === true,
  };
}

/** Search pages can overlap; identity is the stable sub, never a name or email. */
export function uniqueToolGrantUsers(users: readonly CognitoUser[]): CognitoUser[] {
  return [...new Map(users.map((user) => [user.sub, user])).values()];
}

export type UserToolGrantResult = {
  user: CognitoUser;
  status: "succeeded" | "failed" | "unknown" | "not_sent";
  error?: unknown;
};

export function toolGrantRetryUsers(results: readonly UserToolGrantResult[]): CognitoUser[] {
  return results.filter((row) => row.status !== "succeeded").map((row) => row.user);
}

/**
 * Explicit selections only; sequential PUTs bound load and preserve per-user outcomes.
 * Snapshot before awaiting so edits cannot retarget queued requests. Unmounting stops
 * unsent requests; an in-flight mutation can still finish on the original tool.
 */
export async function submitUserToolGrants(
  selection: {
    assetId: string;
    operationId: string;
    users: readonly CognitoUser[];
    expiresAt: number | null;
  },
  put: (assetId: string, operationId: string, body: ToolGrantInput) => Promise<ToolGrantMutation>,
  isCurrent: () => boolean = () => true,
): Promise<UserToolGrantResult[]> {
  const { assetId, operationId, expiresAt } = selection;
  const users = uniqueToolGrantUsers(selection.users).map((user) => ({ ...user }));
  const results: UserToolGrantResult[] = [];
  for (const user of users) {
    if (!isCurrent()) {
      results.push({ user, status: "not_sent" });
      continue;
    }
    try {
      const result = await put(assetId, operationId, {
        subject_kind: "principal",
        subject_id: user.sub,
        expires_at: expiresAt,
      });
      const observed =
        (result?.outcome === "created" || result?.outcome === "reactivated")
        && result.grant?.subjectKind === "principal"
        && result.grant.subjectId === user.sub
        && result.grant.status === "ACTIVE";
      results.push({ user, status: observed ? "succeeded" : "unknown" });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
      // Timeouts, transport errors and 5xx may follow a committed write.
      const rejected = typeof status === "number" && status >= 400 && status < 500 && status !== 408;
      results.push({ user, status: rejected ? "failed" : "unknown", error });
    }
  }
  return results;
}

export type GroupToolGrantResult = {
  group: string;
  status: UserToolGrantResult["status"];
};

/** Snapshot each selected server-allowed group and preserve partial/unknown outcomes. */
export async function submitGroupToolGrants(
  selection: { assetId: string; operationId: string; groups: readonly string[]; allowedGroups: readonly string[] },
  put: (assetId: string, operationId: string, body: ToolGrantInput) => Promise<ToolGrantMutation>,
  isCurrent: () => boolean = () => true,
): Promise<GroupToolGrantResult[]> {
  const { assetId, operationId } = selection;
  const results: GroupToolGrantResult[] = [];
  for (const group of [...new Set(selection.groups)]) {
    if (!isToolGrantGroup(group, selection.allowedGroups) || !isCurrent()) {
      results.push({ group, status: "not_sent" });
      continue;
    }
    try {
      const result = await put(assetId, operationId, {
        subject_kind: "group", subject_id: group, expires_at: null,
      });
      const observed =
        (result?.outcome === "created" || result?.outcome === "reactivated") &&
        result.grant?.subjectKind === "group" &&
        result.grant.subjectId === group && result.grant.status === "ACTIVE";
      results.push({ group, status: observed ? "succeeded" : "unknown" });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
      const rejected = typeof status === "number" && status >= 400 && status < 500 && status !== 408;
      results.push({ group, status: rejected ? "failed" : "unknown" });
    }
  }
  return results;
}

// ── 그룹 ───────────────────────────────────────────────────────────────────

/** Current platform group labels. New recipients must also appear in the server allowlist. */
export const TOOL_GRANT_GROUPS = [
  { id: "user", label: "전 회원", labelKey: "toolAccess.group.user" },
  { id: "admin", label: "관리자만", labelKey: "toolAccess.group.admin" },
] as const;

export type ToolGrantGroup = (typeof TOOL_GRANT_GROUPS)[number]["id"];

export function isToolGrantGroup(value: string, allowedGroups: readonly string[] = TOOL_GRANT_GROUPS.map((g) => g.id)): boolean {
  return TOOL_GRANT_GROUPS.some((group) => group.id === value) && allowedGroups.includes(value);
}

/**
 * 그룹 id 를 사람 말로. 모르는 그룹은 id 를 그대로 보여줘요 — 침묵하지 않아요.
 *
 * ⚠️ **이 함수는 «한국어 고정» 이에요.** i18n 이 들어온 뒤에도 남겨 둔 이유가 둘이에요.
 *   ⑴ `adminGrants.filterAccessGrants` 의 검색 haystack 이 이 값을 써요 — 옮기면 지금
 *      한국어로 검색하던 관리자의 결과가 조용히 바뀌어요.
 *   ⑵ `components/admin/users/UserGrantsPanel.tsx` 가 `grantSubjectPresentation` 을 통해
 *      이 값을 그대로 그려요. 그 파일은 아직 i18n 이 안 된 화면이라, 여기서 키를 돌려주면
 *      그 화면에 키 이름(`toolAccess.group.user`)이 그려져요.
 * 화면에 «번역된» 이름이 필요하면 `toolGrantGroupLabelKey` 로 키를 받아 `t()` 로 풀어요.
 */
export function toolGrantGroupLabel(groupId: string): string {
  return TOOL_GRANT_GROUPS.find((group) => group.id === groupId)?.label ?? groupId;
}

/** 그룹 id → 메시지 키. 모르는 그룹은 `""` — 그때는 id 를 그대로 보여줘요. */
export function toolGrantGroupLabelKey(groupId: string): string {
  return TOOL_GRANT_GROUPS.find((group) => group.id === groupId)?.labelKey ?? "";
}

/** 번역된 그룹 이름. 모르는 그룹은 id 그대로예요(침묵하지 않아요). */
export function translateToolGrantGroup(t: Translate, groupId: string): string {
  const key = toolGrantGroupLabelKey(groupId);
  return key ? t(key) : groupId;
}

// ── 도구 라벨 ──────────────────────────────────────────────────────────────

/**
 * 도구를 사람이 알아볼 이름으로. `asset_id` 는 `fAUPJWslfkyZ` 같은 값이라 그것만 보여주면
 * 관리자가 무엇을 여는지 알 수 없어요. 자산 이름을 못 읽었으면 id 를 쓰되 그렇게 말해요.
 */
export function toolLabel(assetName: string, operationId: string): string {
  if (!operationId) return "";
  return assetName ? `${assetName} · ${operationId}` : operationId;
}

// ── 경로 조립 ──────────────────────────────────────────────────────────────
//
// api 모듈(`api/toolAccess.ts`)이 이 함수들을 불러요. 경로를 그쪽에 두면 테스트가 못 봐요 —
// api 모듈은 확장자 없는 상대 import 때문에 strip-types 러너가 해석하지 못해요
// (`api/requests.test.ts` 가 같은 이유로 소스를 문자열로 읽어요).
//
// **회수는 하드 삭제가 아니에요.** `DELETE` 는 행을 지우지 않고 `REVOKED` 로 기록해요
// (ADR-0099 §6.1) — 하드 삭제면 회수 이력이 사라지고, 자동 부여 경로가 남아 있는 동안에는
// 다음 실행이 행을 되살려서 회수가 무효가 돼요.

export function toolGrantsPath(assetId: string, operationId: string): string {
  return (
    `/api/admin/tools/${encodeURIComponent(assetId)}` +
    `/${encodeURIComponent(operationId)}/grants`
  );
}

export type ToolGrantRequestSpec = { method: "GET" | "PUT" | "DELETE"; path: string };

export function toolGrantListRequest(
  assetId: string,
  operationId: string,
): ToolGrantRequestSpec {
  return { method: "GET", path: toolGrantsPath(assetId, operationId) };
}

export function toolGrantPutRequest(
  assetId: string,
  operationId: string,
): ToolGrantRequestSpec {
  return { method: "PUT", path: toolGrantsPath(assetId, operationId) };
}

/**
 * 회수 요청 — `DELETE .../grants/{subjectKind}/{subjectId}`.
 *
 * 메서드가 `DELETE` 인데 결과가 `REVOKED` 기록이에요. 화면 문구는 「삭제」가 아니라
 * 「회수」여야 해요 — 행이 사라지는 게 아니니까요.
 */
export function toolGrantRevokeRequest(
  assetId: string,
  operationId: string,
  subjectKind: ToolGrantSubjectKind,
  subjectId: string,
): ToolGrantRequestSpec {
  return {
    method: "DELETE",
    path:
      `${toolGrantsPath(assetId, operationId)}` +
      `/${encodeURIComponent(subjectKind)}/${encodeURIComponent(subjectId)}`,
  };
}

// ── 상태 표현 ──────────────────────────────────────────────────────────────

export type GrantTone = "ok" | "revoked" | "expired" | "unknown";

export type GrantStatusPresentation = {
  tone: GrantTone;
  /**
   * 배지 글자의 메시지 키. **`""` 는 「서버가 준 상태 코드를 그대로 보여줘라」예요** —
   * 해석하지 못한 상태의 코드(`FOO`)를 번역하지 않고 원문으로 남기려는 자리라서요.
   */
  labelKey: string;
  /** 이 상태가 호출에 어떤 뜻인지. `""` 면 덧붙일 말이 없다는 뜻이에요. */
  noteKey: string;
};

/**
 * grant 상태를 배지 색과 문구 키로.
 *
 * `REVOKED` 는 **행이 남아 있는 상태**예요 — 「없음」이 아니라 「회수됨」이라고 말해야 관리자가
 * 목록에 남은 행을 오해하지 않아요. 모르는 상태는 초록으로 그리지 않아요(ADR-0037 §4).
 */
export function grantStatusPresentation(status: string): GrantStatusPresentation {
  switch (status.toUpperCase()) {
    case "ACTIVE":
      return { tone: "ok", labelKey: "toolAccess.status.active.label", noteKey: "" };
    case "REVOKED":
      return {
        tone: "revoked",
        labelKey: "toolAccess.status.revoked.label",
        noteKey: "toolAccess.status.revoked.note",
      };
    case "EXPIRED":
      return {
        tone: "expired",
        labelKey: "toolAccess.status.expired.label",
        noteKey: "toolAccess.status.expired.note",
      };
    default:
      return {
        tone: "unknown",
        // 상태 코드가 있으면 그 코드를 그대로 — 없을 때만 「확인 필요」로 말해요.
        labelKey: status ? "" : "toolAccess.status.unknown.label",
        noteKey: "toolAccess.status.unknown.note",
      };
  }
}

/** 배지 글자. `labelKey` 가 비면 서버가 준 상태 코드를 그대로 그려요. */
export function grantStatusLabel(
  t: Translate,
  presentation: GrantStatusPresentation,
  status: string,
): string {
  return presentation.labelKey ? t(presentation.labelKey) : status;
}

/** 이 grant 로 지금 부를 수 있는지. 모르는 상태는 `false` 예요 (fail-closed). */
export function isGrantActive(grant: ToolGrant): boolean {
  return grantStatusPresentation(grant.status).tone === "ok";
}

// ── 회수 문구 ──────────────────────────────────────────────────────────────

/**
 * 버튼 글자의 키. 「삭제」가 아니에요 — 행은 `REVOKED` 로 남아요.
 *
 * 상수로 남겨 두는 이유는 같아요: 버튼·확인 대화상자·표 배지가 «같은» 낱말을 써야 하고,
 * 세 자리에 키를 따로 적으면 한쪽만 바뀌어요.
 */
export const REVOKE_LABEL_KEY = "toolAccess.revoke";

export function subjectLabel(t: Translate, grant: ToolGrant): string {
  if (grant.subjectKind === "group") {
    return t("toolAccess.subjectLabelGroup", {
      label: translateToolGrantGroup(t, grant.subjectId),
      id: grant.subjectId,
    });
  }
  return grant.subjectName || grant.subjectEmail || grant.subjectId;
}

/**
 * 정렬용 주체 키 — **번역된 라벨을 쓰지 않아요.**
 *
 * 옛 `sortToolGrants` 는 `subjectLabel(...)` 을 `localeCompare(…, "ko")` 로 비교했어요.
 * 그 라벨이 로케일마다 달라지면 «같은 데이터가 화면 언어에 따라 다른 순서» 로 보여요. 그래서
 * 정렬은 로케일과 무관한 값으로 해요 — 그룹은 id(`admin`·`user`), 사람은 이름·이메일·sub.
 * 현재 두 그룹에서는 옛 한국어 정렬과 결과가 같아요(관리자만 → 전 회원 = admin → user).
 */
export function subjectSortKey(grant: ToolGrant): string {
  if (grant.subjectKind === "group") return grant.subjectId;
  return grant.subjectName || grant.subjectEmail || grant.subjectId;
}

/**
 * 회수 확인 문구. 무엇이 남고 언제 막히는지 둘 다 말해요.
 *
 * 그룹은 delegation TTL 때문에 최대 900초 늦게 막히고, 사람은 다음 호출부터 막혀요
 * (interceptor 가 매 호출 `ConsistentRead`). 「즉시」로 뭉치면 그룹 회수 뒤 900초 동안
 * 호출이 되는 걸 관리자가 버그로 읽어요.
 */
export function revokeConfirmMessage(
  t: Translate,
  grant: ToolGrant,
  tool: string,
): string {
  return t("toolAccess.revokeConfirm.body", {
    subject: subjectLabel(t, grant),
    tool,
    when:
      grant.subjectKind === "group"
        ? t("toolAccess.revokeConfirm.whenGroup")
        : t("toolAccess.revokeConfirm.whenPrincipal"),
  });
}

// ── 부여 전 고지 ───────────────────────────────────────────────────────────

/**
 * 부여 버튼 옆에 붙일 폭발 반경 문구. `authorizationChain.ts` 의 구현을 그대로 써요 —
 * 두 화면이 같은 문장을 말해야 하고, 문구가 갈라지면 한쪽이 조용히 낡아요.
 */
export function toolGrantBlastRadius(
  t: Translate,
  tool: string,
  subject: BlastRadiusSubject,
): string {
  return blastRadiusMessage(t, tool, subject);
}

/**
 * 개인(사용자) 단위 부여를 고를 때 붙이는 주의 문구.
 *
 * ⚠️ **배포 주의(코드 주석으로 남기는 이유가 이거예요).** 개인 grant 는 `PRINCIPAL#` 파티션에
 * 쓰여요. 그 파티션을 Cognito `PRE_TOKEN_GENERATION` Lambda `agora-perms-claim-dev` 가
 * Query 하는데, 새 필드를 만나면 `IdentitySchemaTooNew` 로 **fail-closed** 로 멈춰요
 * (`store.py:114-128`). 즉 이 Lambda 가 새 스키마로 재배포되기 전에 개인 grant 를 만들면
 * **그 사용자의 로그인이 깨져요.** `cdk deploy AgoraIdentity-dev` 가 선행 조건이에요
 * (ADR-0099 §6.1). 그룹 grant 는 `GROUP#` 파티션이라 이 경로를 타지 않아요.
 */
export const PRINCIPAL_GRANT_NOTE_KEY = "toolAccess.principalGrantNote";

// ── 정렬 ───────────────────────────────────────────────────────────────────

const TONE_RANK: Record<GrantTone, number> = {
  ok: 0,
  unknown: 1,
  expired: 2,
  revoked: 3,
};

/**
 * 지금 유효한 것 먼저, 그다음 판정하지 못한 것, 만료, 회수 순서예요.
 *
 * 회수된 행을 위에 두면 목록의 첫 줄이 「이 도구는 열려 있다」로 잘못 읽혀요. 같은 등급
 * 안에서는 그룹을 먼저 두고(반경이 넓어 먼저 봐야 해요) 이름으로 정렬해요.
 */
export function sortToolGrants(grants: ToolGrant[]): ToolGrant[] {
  return [...grants].sort((left, right) => {
    const byTone =
      TONE_RANK[grantStatusPresentation(left.status).tone] -
      TONE_RANK[grantStatusPresentation(right.status).tone];
    if (byTone !== 0) return byTone;
    if (left.subjectKind !== right.subjectKind) {
      return left.subjectKind === "group" ? -1 : 1;
    }
    // ⚠️ 번역된 라벨로 정렬하지 않아요 — `subjectSortKey` 의 주석을 보세요.
    return subjectSortKey(left).localeCompare(subjectSortKey(right), "ko");
  });
}

/** 이 도구를 지금 부를 수 있는 주체가 하나도 없는지. 회수된 행이 있어도 「없음」이에요. */
export function nobodyCanCall(grants: ToolGrant[]): boolean {
  return grants.every((grant) => !isGrantActive(grant));
}

export type ToolGrantListNoticeState = "unknown" | "nobody" | "none";

/**
 * 목록 관측과 목록 내용은 별개예요. scan 을 못 했으면 빈 배열이어도 「아무도 없음」으로
 * 확정하지 않고 세 번째 상태를 그려요.
 */
export function toolGrantListNoticeState(
  grants: ToolGrant[],
  observation: ToolGrantObservation,
): ToolGrantListNoticeState {
  if (observation !== "observed") return "unknown";
  return nobodyCanCall(grants) ? "nobody" : "none";
}

export const GRANT_LIST_UNKNOWN_MESSAGE_KEY = "toolAccess.listUnknown";

/**
 * An observed list without active grants does not establish intent or cause:
 * registration may be incomplete, or a personal grant may be revoked/expired.
 */
export const NOBODY_CAN_CALL_MESSAGE_KEY = "toolAccess.nobodyCanCall";

// Permission history table. Keep identities independent of labels and sort positions.
export type ToolGrantSortKey = "selected" | "subject" | "status" | "approver" | "approvedAt" | "revokedAt";
export type ToolGrantSort = { key: ToolGrantSortKey; direction: "asc" | "desc" };

export function toolGrantIdentity(grant: ToolGrant): string {
  return JSON.stringify([grant.subjectKind, grant.subjectId, grant.grantId]);
}

export function toolGrantName(grant: ToolGrant, locale: string, unnamed = ""): string {
  return (locale.startsWith("en") ? grant.subjectNameEn || grant.subjectName : grant.subjectName || grant.subjectNameEn)
    || grant.subjectEmail || unnamed;
}

export function toolGrantApprover(grant: ToolGrant, locale: string): string {
  if (!grant.approvedBy) return "";
  return (locale.startsWith("en")
    ? grant.approvedByNameEn || grant.approvedByName
    : grant.approvedByName || grant.approvedByNameEn)
    || grant.approvedByEmail || grant.approvedBy;
}

/** Require a timestamp with an explicit timezone; never interpret local or display dates. */
export function toolGrantTimestamp(value: unknown): number | null {
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Number.isFinite(time) && month >= 1 && month <= 12 && day >= 1 && day <= lastDay
    ? time : null;
}

/** Expiry changes the display only; unknown expiry cannot establish callability. */
export function toolGrantTableStatus(grant: ToolGrant, now = Date.now()): string {
  if (grant.status.toUpperCase() !== "ACTIVE" || grant.expiresAt === null) return grant.status;
  if (typeof grant.expiresAt !== "number" || !Number.isFinite(grant.expiresAt)) return "UNKNOWN";
  return grant.expiresAt * 1000 <= now ? "EXPIRED" : grant.status;
}

export function isToolGrantRevocable(grant: ToolGrant): boolean {
  const status = toolGrantTableStatus(grant).toUpperCase();
  return (status === "ACTIVE" || status === "EXPIRED")
    && (grant.subjectKind === "principal" || grant.subjectKind === "group")
    && Boolean(grant.subjectId && grant.grantId);
}

export function filterToolGrantRows(
  grants: readonly ToolGrant[],
  kind: ToolGrantSubjectKind,
  query: string,
  groupLabel: (id: string) => string,
): ToolGrant[] {
  const needle = query.trim().toLocaleLowerCase();
  return grants.filter((grant) => grant.subjectKind === kind && [
    grant.subjectName, grant.subjectNameEn, grant.subjectEmail, grant.subjectId,
    kind === "group" ? groupLabel(grant.subjectId) : "",
  ].some((value) => value?.toLocaleLowerCase().includes(needle)));
}

export function sortToolGrantRows(
  grants: readonly ToolGrant[],
  sort: ToolGrantSort,
  locale: string,
  selected: ReadonlySet<string> = new Set(),
  groupLabel: (id: string) => string = (id) => id,
  now = Date.now(),
): ToolGrant[] {
  const compare = new Intl.Collator(locale, { numeric: true, sensitivity: "base" }).compare;
  const direction = sort.direction === "asc" ? 1 : -1;
  const name = (grant: ToolGrant) => grant.subjectKind === "group"
    ? groupLabel(grant.subjectId) : toolGrantName(grant, locale);
  return [...grants].sort((left, right) => {
    let delta = 0;
    switch (sort.key) {
      case "selected":
        delta = Number(selected.has(toolGrantIdentity(left))) - Number(selected.has(toolGrantIdentity(right)));
        break;
      case "subject":
        delta = compare(name(left), name(right)) || compare(left.subjectEmail, right.subjectEmail);
        break;
      case "status":
        delta = TONE_RANK[grantStatusPresentation(toolGrantTableStatus(left, now)).tone]
          - TONE_RANK[grantStatusPresentation(toolGrantTableStatus(right, now)).tone];
        break;
      case "approver":
        delta = compare(toolGrantApprover(left, locale), toolGrantApprover(right, locale))
          || compare(left.approvedByEmail || "", right.approvedByEmail || "");
        break;
      case "approvedAt":
      case "revokedAt": {
        const a = toolGrantTimestamp(left[sort.key]);
        const b = toolGrantTimestamp(right[sort.key]);
        // Missing values stay last in either direction.
        if (a === null && b !== null) return 1;
        if (b === null && a !== null) return -1;
        delta = a === null || b === null ? 0 : a - b;
        break;
      }
    }
    if (delta) return delta * direction;
    const a = toolGrantIdentity(left);
    const b = toolGrantIdentity(right);
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function toolGrantSelection(rows: readonly ToolGrant[], selected: ReadonlySet<string>) {
  const eligible = rows.filter(isToolGrantRevocable);
  const picked = eligible.filter((row) => selected.has(toolGrantIdentity(row)));
  return {
    eligible,
    picked,
    all: eligible.length > 0 && picked.length === eligible.length,
    some: picked.length > 0 && picked.length < eligible.length,
  };
}

export type ToolGrantRevokeTarget = {
  assetId: string;
  operationId: string;
  grant: ToolGrant;
};
export type ToolGrantRevokeResult = {
  target: ToolGrantRevokeTarget;
  status: "revoked" | "already_revoked" | "rejected" | "unknown" | "not_sent";
  error?: unknown;
};

export function snapshotToolGrantRevocations(
  assetId: string, operationId: string, rows: readonly ToolGrant[], selected: ReadonlySet<string>,
): ToolGrantRevokeTarget[] {
  return toolGrantSelection(rows, selected).picked.map((grant) => ({
    assetId, operationId, grant: { ...grant },
  }));
}

export function toolGrantRevokeRetryTargets(results: readonly ToolGrantRevokeResult[]): ToolGrantRevokeTarget[] {
  return results.filter((row) => row.status !== "revoked" && row.status !== "already_revoked")
    .map((row) => row.target);
}

/** Each response must prove the exact grant was revoked. A 2xx alone is insufficient. */
export async function submitToolGrantRevocations(
  targets: readonly ToolGrantRevokeTarget[],
  revoke: (
    assetId: string, operationId: string, kind: ToolGrantSubjectKind, subjectId: string,
  ) => Promise<ToolGrantMutation>,
  isCurrent: () => boolean = () => true,
): Promise<ToolGrantRevokeResult[]> {
  const snapshot = [...new Map(targets.map((target) => [
    JSON.stringify([target.assetId, target.operationId, toolGrantIdentity(target.grant)]),
    { ...target, grant: { ...target.grant } },
  ])).values()];
  const results: ToolGrantRevokeResult[] = [];
  let cancelled = false;
  for (const target of snapshot) {
    cancelled ||= !isCurrent();
    if (cancelled || !isToolGrantRevocable(target.grant)) {
      results.push({ target, status: "not_sent" });
      continue;
    }
    try {
      const result = await revoke(target.assetId, target.operationId, target.grant.subjectKind, target.grant.subjectId);
      const observed = (result?.outcome === "revoked" || result?.outcome === "already_revoked")
        && result.grant?.subjectKind === target.grant.subjectKind
        && result.grant.subjectId === target.grant.subjectId
        && result.grant.grantId === target.grant.grantId
        && result.grant.status === "REVOKED";
      results.push({
        target,
        status: observed ? result.outcome === "already_revoked" ? "already_revoked" : "revoked" : "unknown",
      });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
      const rejected = typeof status === "number" && status >= 400 && status < 500 && status !== 408;
      results.push({ target, status: rejected ? "rejected" : "unknown", error });
    }
  }
  return results;
}

// ═══════════════════════════════════════════════════════════════════════════
// IA-113 — MCP·도구 검색, 3탭(그룹/사용자/Agent) 공통 목록, 8행 페이지네이션.
//
// 화면은 여전히 그리기만 해요. 아래는 전부 순수 함수라 `node --test` 로 단정할 수 있어요.
// ═══════════════════════════════════════════════════════════════════════════

/** 3탭의 축. `group`·`principal` 은 ⑦ grant, `agent` 는 ④ binding 이에요. */
export type ToolAccessTab = "group" | "principal" | "agent";

export const TOOL_ACCESS_TABS: readonly ToolAccessTab[] = ["group", "principal", "agent"];

/** 하단 목록은 페이지당 8행 (handoff §4). */
export const TOOL_ACCESS_PAGE_SIZE = 8;

// ── MCP·도구 검색과 초기 선택 ────────────────────────────────────────────────

/** Both lists use the same normalized query; an MCP match includes all its tools. */
function toolAccessSearch(query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return {
    matchesAsset: (asset: Pick<AssetToolDrift, "asset_name" | "record_id">) =>
      [asset.asset_name, asset.record_id].some((value) =>
        value.toLocaleLowerCase().includes(needle),
      ),
    matchesTool: (tool: ToolDriftEntry) =>
      tool.tool_name.toLocaleLowerCase().includes(needle),
  };
}

/** Match MCP name/id or any child tool name; blank queries keep every MCP. */
export function filterDriftAssets(
  assets: readonly AssetToolDrift[],
  query: string,
): AssetToolDrift[] {
  const { matchesAsset, matchesTool } = toolAccessSearch(query);
  return assets.filter((asset) =>
    matchesAsset(asset) || asset.tools.some(matchesTool),
  );
}

/** An MCP name/id match keeps all its tools; otherwise match tool names only. */
export function filterToolEntries(
  tools: readonly ToolDriftEntry[],
  query: string,
  asset?: Pick<AssetToolDrift, "asset_name" | "record_id">,
): ToolDriftEntry[] {
  const { matchesAsset, matchesTool } = toolAccessSearch(query);
  if (asset && matchesAsset(asset)) return [...tools];
  return tools.filter(matchesTool);
}

/** 등록일을 실제 관측했는지. 없으면(`null`·미관측) 등록 순서를 추정하지 않아요. */
export function hasObservedRegisteredAt(asset: AssetToolDrift): boolean {
  return typeof asset.registered_at === "string" && asset.registered_at.trim() !== "";
}

/** 자산 목록 중 등록일을 하나라도 관측했는지 — 「가장 최근 등록」을 말할 수 있는지의 근거. */
export function anyRegisteredAtObserved(assets: readonly AssetToolDrift[]): boolean {
  return assets.some(hasObservedRegisteredAt);
}

/**
 * 첫 진입에서 고를 MCP 자산의 `record_id`.
 *
 * 규칙(handoff §4):
 *  1. 등록일을 관측한 자산이 있으면 **가장 최근 등록**을 골라요. 동률이면 `record_id`
 *     오름차순으로 결정적으로 갈라요.
 *  2. 아무 자산도 등록일을 관측하지 못했으면 순서를 «추정하지 않고», `record_id` 오름차순
 *     첫 자산을 결정적 임시 선택으로 둬요. (화면은 그때 중립 표시를 띄워요.)
 *
 * ⚠️ `updated_at`·`last_checked_at` 을 쓰지 않아요 — 그 값으로 정렬하면 등록 순서가 아니에요.
 * 빈 목록이면 `""` 예요.
 */
export function initialDriftAssetId(assets: readonly AssetToolDrift[]): string {
  if (assets.length === 0) return "";
  const observed = assets.filter(hasObservedRegisteredAt);
  const pool = observed.length > 0 ? observed : [...assets];
  const sorted = [...pool].sort((left, right) => {
    if (observed.length > 0) {
      // 최신 등록 먼저 — 내림차순. 파싱 불가·동시각은 0 으로 두고 id 로 결정.
      const byTime =
        Date.parse(right.registered_at ?? "") - Date.parse(left.registered_at ?? "");
      if (Number.isFinite(byTime) && byTime !== 0) return byTime;
    }
    return left.record_id.localeCompare(right.record_id);
  });
  return sorted[0]?.record_id ?? "";
}

/**
 * 실제로 선택할 MCP 자산의 `record_id` — **딥링크가 최우선**.
 *
 * 딥링크(`?asset=`)가 가리킨 자산이 목록에 있으면 그걸, 없으면 초기 선택 규칙을 따라요.
 * 두 번째 반환값 `linkedMissing` 은 「링크가 가리킨 자산을 목록에서 못 찾음」이에요 —
 * 화면이 조용히 다른 자산을 고른 걸 사용자에게 알리는 근거예요.
 */
export function resolveSelectedAssetId(
  assets: readonly AssetToolDrift[],
  linkedAssetId: string,
): { assetId: string; linkedMissing: boolean } {
  if (linkedAssetId) {
    const found = assets.some((asset) => asset.record_id === linkedAssetId);
    if (found) return { assetId: linkedAssetId, linkedMissing: false };
    return { assetId: initialDriftAssetId(assets), linkedMissing: assets.length > 0 };
  }
  return { assetId: initialDriftAssetId(assets), linkedMissing: false };
}

/** 자산 안에서 실제로 고를 도구 이름 — 딥링크(`?tool=`) 우선, 없으면 없음(`""`). */
export function resolveSelectedToolName(
  tools: readonly ToolDriftEntry[],
  linkedToolName: string,
): string {
  if (linkedToolName && tools.some((tool) => tool.tool_name === linkedToolName)) {
    return linkedToolName;
  }
  return "";
}

// ── 공통 페이지네이션 ────────────────────────────────────────────────────────

export type ToolAccessPage<T> = {
  rows: T[];
  /** 필터 적용 후 총 건수 — 「총 n건」에 써요. */
  total: number;
  /** 0-기반 현재 페이지. 범위를 벗어나면 마지막 페이지로 당겨요. */
  page: number;
  pageCount: number;
};

/**
 * 클라이언트 페이지네이션 — 그룹·사용자 탭처럼 목록을 이미 다 들고 있을 때 써요.
 * (Agent 탭은 서버 페이지네이션이라 이걸 쓰지 않아요.)
 */
export function paginateRows<T>(
  rows: readonly T[],
  page: number,
  pageSize: number = TOOL_ACCESS_PAGE_SIZE,
): ToolAccessPage<T> {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const clamped = Math.min(Math.max(0, page), pageCount - 1);
  const start = clamped * pageSize;
  return { rows: rows.slice(start, start + pageSize), total, page: clamped, pageCount };
}

/** 서버 페이지네이션 응답을 화면 페이지 모델로 — 서버가 준 total/page 를 그대로 신뢰해요. */
export function serverPage<T>(
  rows: readonly T[],
  total: number,
  page1Based: number,
  pageSize: number = TOOL_ACCESS_PAGE_SIZE,
): ToolAccessPage<T> {
  const pageCount = Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
  const clamped = Math.min(Math.max(1, page1Based), pageCount) - 1;
  return { rows: [...rows], total, page: clamped, pageCount };
}

/** Server-allowed platform groups only; unknown groups are never new recipients. */
export function selectableToolGrantGroups(allowedGroups: readonly string[] = []): string[] {
  return allowedGroups.filter((id) => isToolGrantGroup(id, allowedGroups));
}

// ── Agent 탭 (④ binding 축) ─────────────────────────────────────────────────
//
// Agent 탭은 기존 AgentToolBinding 상태/승인/회수 경로만 써요 — grant 주체에 Agent 를 «신설
// 하지 않아요**(ADR-0099 결정 7·handoff §5). 선언하지 않은 도구를 Agent 에 임의 부여하는 것도
// 금지: 후보는 `getAgentToolCandidates` 가 «선언된» operation 만 돌려줘요. exact version 과
// 승인·정책 결과는 그 경로가 이미 보존해요.

/** Agent binding 이 지금 «활성»(회수 대상)인지. APPROVED + ALLOWED 만 활성이에요. */
export function isToolAgentBindingActive(binding: ToolAgentBinding | AgentToolBinding): boolean {
  return binding.approval_state === "APPROVED" && binding.desired_state === "ALLOWED";
}

export function sharedPolicyIsObserved(report: SharedPolicyProvisioning | undefined): boolean {
  return report?.ok === true &&
    (report.verdict === "provisioned" || report.verdict === "unchanged") &&
    Array.isArray(report.warnings) && report.warnings.length === 0;
}

export type DeclaredAgentToolApproval =
  | { kind: "blocked"; reason: "not_declared" | "justification_required" }
  | { kind: "pending_policy" }
  | { kind: "already_approved"; binding: AgentToolBinding }
  | { kind: "submitted"; result: AgentToolBindingApproval };

/** Read the exact binding before deciding whether an approval request is needed. */
export async function approveDeclaredAgentTool(
  target: { agentId: string; assetId: string; operationId: string; justification: string },
  api: {
    candidates: (agentId: string) => Promise<AgentToolCandidates>;
    bindings: (agentId: string) => Promise<AgentToolBinding[]>;
    request: (agentId: string, assetId: string, version: string, operationId: string,
      desired: "ALLOWED", justification: string) => Promise<AgentToolBinding>;
    approve: (binding: AgentToolBinding) => Promise<AgentToolBindingApproval>;
    reconcile?: (binding: AgentToolBinding) => Promise<AgentToolBindingApproval>;
  },
): Promise<DeclaredAgentToolApproval> {
  async function confirmPolicy(action: () => Promise<AgentToolBindingApproval>): Promise<DeclaredAgentToolApproval> {
    try {
      return { kind: "submitted", result: await action() };
    } catch (error) {
      if (error instanceof ApiError && error.status === 502 &&
        error.detail?.ledger_committed === true &&
        error.detail.reason === "shared_policy_provisioning_in_progress" &&
        ["agent_tool_binding_approved", "agent_tool_binding_reconciled"].includes(String(error.detail.change))) {
        return { kind: "pending_policy" };
      }
      throw error;
    }
  }
  const candidates = await api.candidates(target.agentId);
  const asset = candidates.mcpAssets.find((item) => item.assetId === target.assetId);
  const operation = asset?.operations.find((item) => item.operationId === target.operationId);
  if (!asset || !operation) return { kind: "blocked", reason: "not_declared" };
  const bindings = await api.bindings(target.agentId);
  const existing = bindings.find((binding) =>
    binding.agent_record_id === target.agentId && binding.asset_id === target.assetId &&
    binding.asset_version === asset.version && binding.operation_id === target.operationId);
  if (existing && isToolAgentBindingActive(existing)) {
    if (api.reconcile) return confirmPolicy(() => api.reconcile!(existing));
    // Approval is a ledger fact, not proof of runtime access or policy activation.
    // POST /approve only accepts REQUESTED; never rewrite an existing approval.
    return { kind: "already_approved", binding: existing };
  }
  if (existing?.desired_state === "ALLOWED" && existing.approval_state === "REQUESTED") {
    return confirmPolicy(() => api.approve(existing));
  }
  const reason = target.justification.trim();
  if (operation.sensitivity !== "READ" && !reason) {
    return { kind: "blocked", reason: "justification_required" };
  }
  let requested: AgentToolBinding;
  try {
    requested = await api.request(
      target.agentId, target.assetId, asset.version, target.operationId, "ALLOWED", reason,
    );
  } catch (error) {
    // These exact admission checks run before persistence. Do not apply this
    // classification to approval failures, where a request already exists.
    if (error instanceof ApiError && error.status === 422 &&
      ["authorization.asset_not_declared", "authorization.operation_not_declared"].includes(error.detail?.code ?? "")) {
      return { kind: "blocked", reason: "not_declared" };
    }
    throw error;
  }
  return confirmPolicy(() => api.approve(requested));
}

/** Current shared policy and legacy per-agent deployment have different evidence. */
export function toolAgentApprovalIsObserved(
  result: Pick<AgentToolBindingApproval,
    "approval_state" | "desired_state" | "effective_state" | "policy_deployment" | "shared_policy_provisioning">,
): boolean {
  if (result.approval_state !== "APPROVED" || result.desired_state !== "ALLOWED") return false;
  if (!result.policy_deployment && result.shared_policy_provisioning) {
    return sharedPolicyIsObserved(result.shared_policy_provisioning);
  }
  if (result.policy_deployment?.outcome === "SKIPPED_PER_AGENT_DEPRECATED") {
    return sharedPolicyIsObserved(result.shared_policy_provisioning);
  }
  return result.effective_state === "ACTIVE" &&
    Boolean(result.policy_deployment && policyDeploymentIsSuccessful(result.policy_deployment));
}

/**
 * Agent binding 행의 표시 상태 tone·문구 키.
 *
 * 모르는 조합은 초록으로 그리지 않아요(ADR-0037 §4) — REQUESTED 는 「승인 대기」,
 * REVOKED desired 는 「회수」, REJECTED 는 「반려」로 갈라요.
 */
export type ToolAgentBindingTone = "active" | "pending" | "revoked" | "rejected" | "unknown";

export function toolAgentBindingTone(
  binding: ToolAgentBinding | AgentToolBinding,
): ToolAgentBindingTone {
  if (binding.approval_state === "REJECTED") return "rejected";
  if (binding.desired_state === "REVOKED") {
    return binding.effective_state === "REVOKED" ? "revoked" : "unknown";
  }
  if (binding.approval_state === "REQUESTED") return "pending";
  if (binding.approval_state === "APPROVED" && binding.desired_state === "ALLOWED") {
    return "active";
  }
  return "unknown";
}

/** Agent binding 을 회수할 수 있는지 — 활성인 것만. (REQUESTED 는 reject, 이미 회수는 제외.) */
export function isToolAgentBindingRevocable(
  binding: ToolAgentBinding | AgentToolBinding,
): boolean {
  return isToolAgentBindingActive(binding) ||
    (binding.approval_state === "APPROVED" && binding.desired_state === "REVOKED" &&
      binding.effective_state !== "REVOKED");
}

/** 다건 Agent 회수 결과 — grant 회수와 같은 계약(성공만 선택 제거, 실패만 유지). */
export type ToolAgentRevokeResult = {
  binding: ToolAgentBinding;
  status: "revoked" | "rejected_request" | "failed" | "unknown" | "not_sent";
  error?: unknown;
};

/** 안정 식별자 — agent_record_id + asset + exact version + operation. */
export function toolAgentBindingIdentity(
  binding: ToolAgentBinding | AgentToolBinding,
): string {
  return JSON.stringify([
    binding.agent_record_id,
    binding.asset_id,
    binding.asset_version,
    binding.operation_id,
  ]);
}

export function toolAgentRevokeRetryTargets(
  results: readonly ToolAgentRevokeResult[],
): ToolAgentBinding[] {
  return results
    .filter((row) => row.status !== "revoked")
    .map((row) => row.binding);
}

/**
 * 선택한 Agent binding 을 순차 회수해요. **exact version 좌표를 스냅샷**해서, 목록이
 * 새로 고쳐져도 큐에 든 요청이 다른 버전을 건드리지 않게 해요. 부분 실패는 성공만 선택에서
 * 빼고 실패·미확인만 남겨요(grant 다건 회수와 같은 규약).
 *
 * `revoke` 는 기존 경로(`putAgentToolBinding(..., "REVOKED", ...)`)를 부르는 얇은 콜백이에요 —
 * 이 순수 함수는 어떤 엔드포인트인지 몰라요.
 */
export async function submitToolAgentRevocations(
  targets: readonly ToolAgentBinding[],
  revoke: (binding: ToolAgentBinding) => Promise<AgentToolBindingMutation>,
  isCurrent: () => boolean = () => true,
): Promise<ToolAgentRevokeResult[]> {
  const snapshot = [
    ...new Map(
      targets.map((binding) => [toolAgentBindingIdentity(binding), { ...binding }]),
    ).values(),
  ];
  const results: ToolAgentRevokeResult[] = [];
  let cancelled = false;
  for (const binding of snapshot) {
    cancelled ||= !isCurrent();
    if (cancelled || !isToolAgentBindingRevocable(binding)) {
      results.push({ binding, status: "not_sent" });
      continue;
    }
    try {
      const result = await revoke(binding);
      const observed =
        result.agent_record_id === binding.agent_record_id &&
        result.asset_id === binding.asset_id &&
        result.asset_version === binding.asset_version &&
        result.operation_id === binding.operation_id &&
        result.desired_state === "REVOKED" &&
        (result.shared_policy_provisioning
          ? sharedPolicyIsObserved(result.shared_policy_provisioning)
          : result.revocation?.status === "not_applicable" ||
            (result.revocation?.status === "revoked" && result.effective_state === "REVOKED" &&
              result.revocation.policy_deployment_outcome === "DEPLOYED_ACTIVE" &&
              result.revocation.policy_findings?.length === 0));
      results.push({ binding, status: observed ? "revoked" : "unknown" });
    } catch (error) {
      const status =
        error && typeof error === "object" && "status" in error ? error.status : undefined;
      const rejected =
        typeof status === "number" && status >= 400 && status < 500 && status !== 408;
      results.push({ binding, status: rejected ? "failed" : "unknown", error });
    }
  }
  return results;
}

/** Settle a mutation against a separate list read, never its acknowledgement alone. */
export function observedToolGrantChange(
  page: import("./api/toolAccess").ToolGrantPage | undefined,
  subjectKind: "group" | "principal", subjectId: string, action: "grant" | "revoke",
  previous: UserToolGrantResult["status"],
): UserToolGrantResult["status"] {
  if (previous === "not_sent") return previous;
  if (!page || page.grantsObservation !== "observed") return "unknown";
  const matches = page.grants.filter((grant) => grant.subjectKind === subjectKind && grant.subjectId === subjectId);
  const active = matches.some(isGrantActive);
  if (action === "grant" ? active : !active && matches.every((grant) => ["REVOKED", "EXPIRED"].includes(grant.status))) return "succeeded";
  return previous === "failed" ? "failed" : "unknown";
}
