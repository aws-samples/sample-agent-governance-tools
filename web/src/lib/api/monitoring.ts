import { request } from "./client";
export type AgentMonitoring = {
 record_id: string; name: string; version: string; registry_status: string; owner: string;
 deployment: {phase: string | null; updated_at: string | null};
 reconciliation: {verdict: "coherent" | "diverged" | "unknown"; reason: string | null;
   expected: string[] | null; observed: string[] | null};
};
export type AgentMonitoringFleet = {agents: AgentMonitoring[]; observed_population: number; truncated: boolean};
export const getAgentMonitoringFleet = () => request<AgentMonitoringFleet>("/api/admin/agents/monitoring");
export const getAgentMonitoring = (id: string) => request<AgentMonitoring>(`/api/admin/agents/${encodeURIComponent(id)}/monitoring`);
