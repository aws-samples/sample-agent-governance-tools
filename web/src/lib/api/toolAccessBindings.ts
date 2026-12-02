import { request } from "./client";
import type { AgentToolBinding } from "./identity";
import { decodeToolAgentBindingPage } from "../toolAccess";

// ---------------------------------------------------------------------------
// 도구 → Agent 역방향 목록 (IA-113).
//
// `/admin/tool-access` 의 Agent 탭은 「이 도구를 승인받은 agent 는 누구인가」를 물어요 —
// `listAgentToolBindings(agentId)`(agent → 도구)의 반대 방향이에요. 그 정방향으로 조립하면
// 모든 agent 를 훑어야 하니, 서버가 조인해서 한 도구의 ④ binding 을 페이지로 돌려주는
// 전용 엔드포인트를 써요. actionable 신청 목록을 전체 binding inventory 로 대신 쓰지 않아요
// (handoff §5, ADR-0099 결정 7).
//
// ⚠️ **경로는 이 한 곳에만 적어요.** 백엔드 병렬 작업이 확정할 계약이라, 실제 구현과 쉽게
// 맞추려면 문자열을 한 군데로 모아야 해요. 다른 모듈은 `agentBindingsPath` 를 통해서만 이
// 좌표를 봐요.
// ---------------------------------------------------------------------------

/** GET …/agent-bindings 한 행. ④ binding 을 그대로 싣고, 표시용 agent 메타를 덧붙여요. */
type ReverseBindingFields = "agent_record_id" | "asset_id" | "asset_version" | "operation_id" |
  "gateway_action" | "approval_state" | "desired_state" | "effective_state" | "request_justification";
export type ToolAgentBinding = Pick<AgentToolBinding, ReverseBindingFields> &
  Partial<Omit<AgentToolBinding, ReverseBindingFields>> & {
  /** 디렉터리·레지스트리에서 읽은 agent 표시 이름. 못 읽으면 `""` — 「없는 agent」가 아니에요. */
  agentName?: string;
  agentNameEn?: string;
  agentVersion?: string;
  /** Registration principal's profile; never the operational owner_contact. */
  ownerName?: string;
  ownerNameEn?: string;
  ownerEmail?: string;
  ownerLabelReason?: string | null;
};

/**
 * 페이지 응답. 서버 페이지네이션이라 `total`·`page` 는 필터 적용 «후» 전체 기준이에요.
 *
 * `observed` 가 false 면 목록을 다 관측하지 못한 상태예요 — 빈 목록을 「승인된 agent 없음」으로
 * 확정하면 안 돼요(ADR-0037 §4).
 */
export type ToolAgentBindingPage = {
  assetId: string;
  operationId: string;
  bindings: ToolAgentBinding[];
  page: number;
  pageSize: number;
  total: number;
  observed: boolean;
};

/**
 * 경로 조립 — **여기 한 곳만.** 백엔드가 최종 경로를 조금 바꾸면 이 함수만 고쳐요.
 * `page` 는 1-기반이에요(서버 계약). 화면의 0-기반 페이지는 호출부가 +1 해서 넘겨요.
 */
export function agentBindingsPath(
  assetId: string,
  operationId: string,
  params: { page: number; pageSize: number; query: string },
): string {
  const search = new URLSearchParams();
  search.set("page", String(params.page));
  search.set("page_size", String(params.pageSize));
  if (params.query.trim()) search.set("q", params.query.trim());
  return (
    `/api/admin/tools/${encodeURIComponent(assetId)}` +
    `/${encodeURIComponent(operationId)}/agent-bindings?${search.toString()}`
  );
}

/**
 * GET /api/admin/tools/{asset_id}/{operation_id}/agent-bindings — 이 도구를 승인받은/신청한
 * agent 목록(admin). 8행 서버 페이지네이션 + 이름 검색.
 */
export async function listToolAgentBindings(
  assetId: string,
  operationId: string,
  params: { page: number; pageSize: number; query: string },
): Promise<ToolAgentBindingPage> {
  const wire = await request<unknown>(agentBindingsPath(assetId, operationId, params));
  return decodeToolAgentBindingPage(wire, assetId, operationId);
}
