export type MeasurementState = "available" | "not_implemented";
import {SESSION_PRINCIPAL, jsonHeadersWithPrincipal, request} from "./client";

export type GovCategories = {
  items: string[];
  in_use_unlisted: string[];
};

/** GET /api/governance/categories — 관리자 카테고리 현황. */
export function getGovCategories(): Promise<GovCategories> {
  return request<GovCategories>("/api/governance/categories");
}

/** PUT /api/governance/categories — 카테고리 목록 통째 교체. */
export function putGovCategories(
  items: string[],
): Promise<{ items: string[] }> {
  return request<{ items: string[] }>("/api/governance/categories", {
    method: "PUT",
    headers: jsonHeadersWithPrincipal(SESSION_PRINCIPAL),
    body: JSON.stringify({ items }),
  });
}

export type AgentRuntimeLogs = {
  log_status: string;        // ok | empty | unavailable | not_deployed
  lines: string[];
  /**
   * `lines` 와 **같은 길이·같은 순서** 의 이벤트 시각(ms). IH-187 로 계약에 실었어요.
   *
   * 왜 필요한가: 서버 커서가 도착 여유(15초)만큼 뒤에 머물러 최근 구간이 매 폴링마다 다시
   * 와요. 그걸 줄 문자열로만 걸르면 «같은 문자열의 새 이벤트» 도 함께 버려져요 — 같은
   * 도구를 두 턴에서 부르면 `Tool #1: x` 가 글자까지 같거든요. 시각이 붙으면 갈려요.
   *
   * 옛 서버는 이 필드를 안 줘요 — 소비자는 없을 때를 견뎌야 해요(`?? []`).
   */
  timestamps?: (number | null)[];
  /**
   * `lines` 와 같은 길이·순서의 CloudWatch `eventId`. **중복 판정의 1순위 키** 예요.
   *
   * 시각+본문으로는 «같은 밀리초에 찍힌 동일 문자열» 두 건을 못 갈라요(codex 리뷰
   * 2026-09-07 2라운드). `eventId` 는 이벤트당 하나뿐이라 그 경계가 사라져요.
   */
  event_ids?: (string | null)[];
  next_since_ms: number;    // 다음 폴링에 넘기면 새로 생긴 줄만 받아요(증분 tail)
  /**
   * 왜 이 응답이 「전부」가 아닐 수 있나 (IH-186). 화면이 완전성을 주장하지 못하게 하는
   * 근거예요 — `log_status: "empty"` + `more_available: true` 는 **부재가 아니에요**.
   */
  reason?: string;
  more_available?: boolean;
  /** 이 응답이 «그 세션의 스트림만» 읽은 것인가. false 면 다른 세션 줄이 섞일 수 있어요. */
  session_scoped?: boolean;
  /**
   * 공용 스트림(`otel-rt-logs`·`spans`)에서 걷어낸 줄 수. 그 스트림엔 도구 인자·결과
   * 원문이 있어서 이 경로로 보내지 않아요 — 어드민 감사 경로가 마스킹을 갖춰 읽어요.
   */
  shared_stream_lines_dropped?: number;
};

/**
 * GET /api/playground/agents/{record_id}/logs — 배포 agent CloudWatch 로그.
 *
 * `sessionId` 를 주면 서버가 **그 세션의 로그 스트림만** 읽어요(IH-186). 안 주면 그룹
 * 전체를 읽어서 같은 agent 를 동시에 쓴 다른 사용자의 줄이 섞일 수 있어요.
 */
export function getAgentRuntimeLogs(
  recordId: string,
  sinceMs?: number,
  sessionId?: string,
): Promise<AgentRuntimeLogs> {
  const params = new URLSearchParams();
  if (sinceMs) params.set("since_ms", String(sinceMs));
  if (sessionId) params.set("session_id", sessionId);
  const qs = params.size > 0 ? `?${params.toString()}` : "";
  return request<AgentRuntimeLogs>(
    `/api/playground/agents/${encodeURIComponent(recordId)}/logs${qs}`,
    { headers: { "x-agora-principal": SESSION_PRINCIPAL } },
  );
}

export type InventoryAsset = {
  record_id: string;
  name: string;
  asset_type: string;        // MCP | Agent | Agent Skills | ...
  owner_team: string;
  owner_user: string;        // Cognito sub; identity only, not a display name.
  owner_name?: string;
  owner_email?: string;
  owner_label_reason?: string | null;
  model: string;             // Agent만. 그 외/미저장은 ""
  version: string;
  status: string;            // DRAFT|PENDING_APPROVAL|APPROVED|REJECTED|DEPRECATED
  overlap_state: "not_reviewed" | "reviewing" | "reviewed" | "failed";
  overlap_band: string | null;      // high|medium|low|none|null
  overlap_top_score: number | null;
  authorization_enforcement:
    | "enforcing"
    | "log_only"
    | "unmanaged"
    | "unknown"
    | "not_applicable";
  authorization_enforcement_source:
    | "runtime_configuration"
    | "registry_descriptor";
  /**
   * Gateway target 실체 상태 (CA-32 ②). `provisioning` 은 **호출 불가한 자산**이에요 —
   * 레코드는 있는데 Gateway 에 target 이 없어요(등록 실패의 잔해일 수 있어요).
   * 자동으로 지우지 않고 관리자가 식별할 수 있게 드러내기만 해요.
   */
  gateway_target_state:
    | "ready"
    | "provisioning"
    | "unmanaged"
    | "unknown"
    | "not_applicable";
};

/** 중복 후보 카드 한 줄 — 대상 자산 ↔ 가장 점수 높은 후보. */
export type InventoryOverlapCandidate = {
  record_id: string;
  name: string;
  candidate_record_id: string;
  candidate_name: string;
  score: number;
  band: string;
  reasons: string[];
};

export type GatewayTargetQuota = {
  status: "ok" | "unknown";
  current: number | null;
  quota: number | null;
  usage_ratio: number | null;
  threshold_ratio: number;
  threshold_reached: boolean | null;
  reason: string | null;
  sources: {
    current: "ListGatewayTargets";
    quota: "ServiceQuotas.GetServiceQuota";
  };
};

/** GET /api/governance/inventory 응답. */
export type Inventory = {
  kpi: {
    total: number;
    by_type: Record<string, number>;
    overlap_high: number;
    /** Gateway target 이 없는(=호출 불가) 자산 수 (CA-32). */
    gateway_target_missing: number;
  };
  assets: InventoryAsset[];
  overlap_candidates: InventoryOverlapCandidate[];
  authorization: {
    m2_gateway_mode: "enforce" | "log_only" | "unknown";
    source: "runtime_configuration" | "unobserved";
    counts: Record<string, number>;
  };
  measurement: {
    last_used: MeasurementState;
    owner_status: MeasurementState;
  };
  gateway_target_quota: GatewayTargetQuota;
};

/** GET /api/governance/inventory — 자산 인벤토리 집계(admin). */
export function getGovInventory(): Promise<Inventory> {
  return request<Inventory>("/api/governance/inventory", {
    headers: { "x-agora-principal": SESSION_PRINCIPAL },
  });
}
