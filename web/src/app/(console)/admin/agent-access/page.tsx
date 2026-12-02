import { AgentAccessClient } from "@/components/admin/agent-access/AgentAccessClient";

// /admin/agent-access (IA-114) — 사람 → Agent 호출 자격을 Agent 축으로 관리하는 화면.
// 현행 GET/PUT /api/assets/{agent}/invoke-authorization 를 재사용해요(ADR-0101 무변경).
export default async function AdminAgentAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string | string[] }>;
}) {
  const { agent } = await searchParams;
  return <AgentAccessClient initialAgentId={typeof agent === "string" ? agent : ""} />;
}
