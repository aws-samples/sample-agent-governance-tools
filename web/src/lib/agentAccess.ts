// `/admin/agent-access` (IA-114) 화면이 쓰는 순수 함수 모음.
//
// 이 모듈에는 상태·데이터 접근·`t()` 가 없어요 — 컴포넌트가 계산 결과를 받아 그려요
// (`access/shared.tsx` 와 같은 규약). node:test 로 단정 가능한 부분을 전부 여기에 모아요.
//
// 인가 모델은 현행 그대로예요 — 사람 → Agent 호출 자격은 owner **OR** 직접 principal
// **OR** allowed_group 이에요(ADR-0101 `AgentInvokeAuthorization`). 이 화면은 그 세 갈래를
// «목록» 으로 보여주고 회수(직접 principal·group 제거)만 해요. 새로운 인가 축을 만들지 않아요.

import type { AgentInvokeAuthorization, AssetCard, CognitoUser } from "./api";

/** Only server-advertised groups in the current platform role model are selectable. */
function supportedGroups(groups: readonly string[]): string[] {
  return [...new Set(groups)].filter((id) => id === "user" || id === "admin");
}

/** Candidates come from the server, never from historical grant recipients. */
export function selectableInvokeGroups(groups: readonly string[]): string[] {
  return supportedGroups(groups);
}

/** 목록 한 행의 종류 — owner 는 고정(회수 불가), 나머지 둘만 회수 대상이에요. */
export type AgentAccessRowKind = "owner" | "principal" | "group";

/**
 * 목록 한 행. 사람·그룹을 한 배열로 다뤄요.
 *
 * ⚠️ **집계 단위는 owner 1 + 직접 principal + allowed_group 이에요.** 그룹 구성원의
 * «간접» 사용자는 행으로 펼치지 않아요 — 펼치면 owner 이자 그룹원인 사람이 두 번 세지고,
 * 「몇 명이 부를 수 있나」가 부풀어요. 그래서 group 행은 «그룹 하나» 로만 세요.
 */
export type AgentAccessRow = {
  /** 행 식별자 — principal 은 sub, group 은 그룹명, owner 는 owner 의 sub. */
  id: string;
  kind: AgentAccessRowKind;
  /** 사람 행이면 디렉터리에서 찾은 사용자(없으면 undefined). group 행은 항상 undefined. */
  user?: CognitoUser;
  /** group 행의 그룹명. 사람 행은 undefined. */
  group?: string;
};

/**
 * owner 이면서 직접 principal 로도 올라간 경우, owner 행 하나로만 세요.
 *
 * `default_effect` 가 DENY 이므로 이 세 갈래의 합집합이 곧 「부를 수 있는 주체」예요.
 * owner 는 언제나 첫 행이고 고정이에요(회수 불가).
 */
export function agentAccessRows(
  auth: AgentInvokeAuthorization,
  usersBySub: Map<string, CognitoUser>,
): AgentAccessRow[] {
  const rows: AgentAccessRow[] = [];
  const owner = auth.owner_principal_id;
  rows.push({
    id: owner,
    kind: "owner",
    user: usersBySub.get(owner),
  });

  for (const sub of new Set(auth.allowed_principals)) {
    // owner 가 직접 principal 목록에도 있으면 owner 행으로만 세요(중복 금지).
    if (sub === owner) continue;
    rows.push({ id: sub, kind: "principal", user: usersBySub.get(sub) });
  }

  for (const group of new Set(auth.allowed_groups)) {
    rows.push({ id: group, kind: "group", group });
  }

  return rows;
}

/**
 * 사람 행 → 그룹 경로로 여전히 허용되는지.
 *
 * 직접 principal 을 회수해도 그 사람이 «allowed_group» 의 구성원이면 호출 자격이 남아요.
 * 그때 화면은 「회수 완료」로 과장하면 안 되고 「그룹 경로로 유지됨」을 밝혀야 해요.
 * 어느 그룹이 유지 근거인지 목록으로 돌려줘요(빈 배열이면 그룹 경로 없음).
 */
export function groupsStillGranting(
  user: CognitoUser | undefined,
  allowedGroups: string[],
  availableGroups: readonly string[] = [],
): string[] {
  if (!user) return [];
  const allowed = new Set(allowedGroups);
  return supportedGroups(availableGroups).filter((group) => allowed.has(group) && user.groups.includes(group));
}

/** 목록 정렬 — owner 먼저, 그다음 사람(라벨 오름차순), 마지막에 그룹(이름 오름차순). */
export function sortAgentAccessRows(
  rows: AgentAccessRow[],
  labelOf: (row: AgentAccessRow) => string,
  locale: string,
): AgentAccessRow[] {
  const rank: Record<AgentAccessRowKind, number> = {
    owner: 0,
    principal: 1,
    group: 2,
  };
  return [...rows].sort((left, right) => {
    if (rank[left.kind] !== rank[right.kind]) {
      return rank[left.kind] - rank[right.kind];
    }
    return labelOf(left).localeCompare(labelOf(right), locale);
  });
}

/**
 * 목록 검색. 빈·공백 검색은 전체를 그대로 돌려줘요(첫 페이지로 되돌리는 건 호출부 몫).
 *
 * 사람 행은 이름(한/영)·email·sub 로, 그룹 행은 그룹명으로 걸러요.
 */
export function filterAgentAccessRows(
  rows: AgentAccessRow[],
  query: string,
  groupLabel: (id: string) => string = (id) => id,
): AgentAccessRow[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return rows;
  return rows.filter((row) => {
    if (row.kind === "group") {
      return `${row.group ?? ""} ${groupLabel(row.id)}`.toLocaleLowerCase().includes(normalized);
    }
    const haystacks = [
      row.user?.name,
      row.user?.name_en,
      row.user?.email,
      row.id,
    ];
    return haystacks.some(
      (value) => value && value.toLocaleLowerCase().includes(normalized),
    );
  });
}

/** 하단 pagination — 페이지당 8행. */
export const AGENT_ACCESS_PAGE_SIZE = 8;

export type AgentAccessPage = {
  rows: AgentAccessRow[];
  /** 필터 적용 후 총 건수 — 「총 n건」에 써요. */
  total: number;
  /** 0-기반 현재 페이지. 범위를 벗어나면 마지막 페이지로 당겨요. */
  page: number;
  pageCount: number;
};

export function paginateAgentAccessRows(
  rows: AgentAccessRow[],
  page: number,
  pageSize: number = AGENT_ACCESS_PAGE_SIZE,
): AgentAccessPage {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const clamped = Math.min(Math.max(0, page), pageCount - 1);
  const start = clamped * pageSize;
  return {
    rows: rows.slice(start, start + pageSize),
    total,
    page: clamped,
    pageCount,
  };
}

/**
 * 「추가 허용」 패널에서 고른 사용자·그룹을 기존 allowlist 에 합쳐 저장 payload 를 만들어요.
 *
 * owner 는 payload 에 넣지 않아요 — 서버가 owner 를 별도로 관리하고, allowed_principals 에
 * 넣으면 목록에서 이중으로 세는 원인이 돼요(`agentAccessRows` 가 걸러 주긴 하지만 저장값을
 * 깨끗이 둬요). 중복은 제거해요.
 */
export function buildInvokeAuthorizationSave(
  auth: AgentInvokeAuthorization,
  addedPrincipalSubs: string[],
  addedGroups: string[],
  availableGroups: readonly string[] = [],
): Pick<AgentInvokeAuthorization, "allowed_principals" | "allowed_groups"> {
  const owner = auth.owner_principal_id;
  const principals = new Set(auth.allowed_principals.filter((sub) => sub !== owner));
  for (const sub of addedPrincipalSubs) {
    if (sub && sub !== owner) principals.add(sub);
  }
  const groups = new Set([...auth.allowed_groups, ...addedGroups.filter((group) => supportedGroups(availableGroups).includes(group))]);
  return {
    allowed_principals: Array.from(principals),
    allowed_groups: Array.from(groups),
  };
}

/**
 * Selected rows removed in one complete allowlist payload.
 *
 * owner 행은 회수 불가라 이 함수에 넘기면 그대로(변화 없음)를 돌려줘요 — 방어적으로 owner 를
 * 절대 지우지 않아요.
 */
export function buildInvokeAuthorizationRevoke(
  auth: AgentInvokeAuthorization,
  selection: AgentAccessRow | readonly AgentAccessRow[],
): Pick<AgentInvokeAuthorization, "allowed_principals" | "allowed_groups"> {
  const owner = auth.owner_principal_id;
  const rows: readonly AgentAccessRow[] = Array.isArray(selection)
    ? selection
    : [selection as AgentAccessRow];
  const principals = new Set(rows.filter((row) => row.kind === "principal").map((row) => row.id));
  const groups = new Set(rows.filter((row) => row.kind === "group").map((row) => row.id));
  return {
    allowed_principals: auth.allowed_principals.filter((sub) => sub !== owner && !principals.has(sub)),
    allowed_groups: [...new Set(auth.allowed_groups)].filter((group) => !groups.has(group)),
  };
}

/**
 * 저장 실패·불명 후, 서버에서 다시 읽은 값과 화면이 들고 있던 «희망» 선택을 대조해요.
 *
 * PUT 이 반영됐는지 불명일 때 화면이 선택을 무조건 지우면, 사실은 반영 안 됐는데 사용자에게는
 * 사라진 것처럼 보여요. 그래서 재조회한 desired(=서버 실제값)와 diff 를 내서, 아직 반영되지
 * 않은 선택만 «유지» 로 남겨요. `desired` 는 재조회한 서버 authorization 이에요.
 *
 * 돌려주는 것:
 *  - `unreflectedPrincipals` / `unreflectedGroups`: 추가하려 했으나 아직 서버에 없는 것
 *    (선택 유지 대상).
 *  - `stillPresentPrincipals` / `stillPresentGroups`: 회수하려 했으나 아직 서버에 남은 것
 *    (회수 미반영 — 목록에 계속 보임).
 */
export function diffDesiredAgainstServer(
  desired: AgentInvokeAuthorization,
  intendedAddPrincipals: string[],
  intendedAddGroups: string[],
  intendedRemovePrincipals: string[],
  intendedRemoveGroups: string[],
): {
  unreflectedPrincipals: string[];
  unreflectedGroups: string[];
  stillPresentPrincipals: string[];
  stillPresentGroups: string[];
} {
  const serverPrincipals = new Set(desired.allowed_principals);
  const serverGroups = new Set(desired.allowed_groups);
  return {
    unreflectedPrincipals: intendedAddPrincipals.filter(
      (sub) => sub !== desired.owner_principal_id && !serverPrincipals.has(sub),
    ),
    unreflectedGroups: intendedAddGroups.filter(
      (group) => !serverGroups.has(group),
    ),
    stillPresentPrincipals: intendedRemovePrincipals.filter((sub) =>
      serverPrincipals.has(sub),
    ),
    stillPresentGroups: intendedRemoveGroups.filter((group) =>
      serverGroups.has(group),
    ),
  };
}

export type AgentAccessChange =
  | { kind: "add"; principals: string[]; groups: string[] }
  | { kind: "revoke"; rows: readonly AgentAccessRow[] };

type Allowlist = Pick<AgentInvokeAuthorization, "allowed_principals" | "allowed_groups">;

/**
 * IA-115: fresh full-list read → one full-list PUT → independent read-back.
 * No automatic write retry: a lost response may already have committed.
 * This reduces stale overwrites; the API still has no compare-and-swap contract.
 */
export async function saveAgentAccessChange(
  agentId: string,
  change: AgentAccessChange,
  api: {
    get: (agentId: string) => Promise<AgentInvokeAuthorization>;
    put: (agentId: string, body: Allowlist) => Promise<AgentInvokeAuthorization>;
  },
): Promise<
  | { status: "observed"; authorization: AgentInvokeAuthorization; writeError?: unknown }
  | { status: "not_saved" | "unknown"; error: unknown }
> {
  let current: AgentInvokeAuthorization;
  try {
    current = await api.get(agentId);
    if (!Array.isArray(current.available_groups)) throw new Error("Available groups were not observed");
  } catch (error) {
    return { status: "not_saved", error };
  }
  const body = change.kind === "add"
    ? buildInvokeAuthorizationSave(current, change.principals, change.groups, current.available_groups)
    : buildInvokeAuthorizationRevoke(current, change.rows);
  let writeError: unknown;
  try {
    await api.put(agentId, body);
  } catch (error) {
    writeError = error;
    // Reconcile desired changes even when the server committed but its response was lost.
  }
  try {
    return { status: "observed", authorization: await api.get(agentId), writeError };
  } catch (error) {
    return { status: "unknown", error };
  }
}

/** Enumerate all catalog pages so search can reach agents beyond the first 100. */
export async function loadAgentAccessCatalog(
  pageAt: (offset: number) => Promise<{ items: AssetCard[]; total: number }>,
): Promise<AssetCard[]> {
  const items = new Map<string, AssetCard>();
  let offset = 0;
  while (true) {
    const page = await pageAt(offset);
    const previousSize = items.size;
    for (const item of page.items) items.set(item.record_id, item);
    offset += page.items.length;
    if (offset >= page.total) return [...items.values()];
    if (!page.items.length || items.size === previousSize) {
      throw new Error("Agent catalog pagination made no progress");
    }
  }
}
