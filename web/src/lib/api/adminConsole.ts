import { request } from "./client.ts";

export type AdminAssetStatus = {
  asset_type: "MCP" | "Skill" | "Agent";
  requested: number;
  published: number;
};

export type AdminCatalogSummary = {
  pending_review: number;
  asset_status: AdminAssetStatus[];
  unresolved_requests: number;
  observed_at: string;
};

export type AdminAuthorizationSummary = {
  pending: number;
  observed_at: string;
};

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isObservationTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export async function getAdminCatalogSummary(): Promise<AdminCatalogSummary> {
  const summary = await request<AdminCatalogSummary>("/api/admin/catalog-summary");
  // Missing rows are unknown, not zero. The endpoint must report all three types.
  if (
    !summary ||
    !isCount(summary.pending_review) ||
    !isCount(summary.unresolved_requests) ||
    !isObservationTime(summary.observed_at) ||
    !Array.isArray(summary.asset_status) ||
    summary.asset_status.length !== 3 ||
    !summary.asset_status.every(
      (row) =>
        row &&
        ["MCP", "Skill", "Agent"].includes(row.asset_type) &&
        isCount(row.requested) &&
        isCount(row.published),
    ) ||
    new Set(summary.asset_status.map((row) => row.asset_type)).size !== 3
  ) {
    throw new Error("Invalid admin catalog summary");
  }
  return summary;
}

export async function getAdminAuthorizationSummary(): Promise<AdminAuthorizationSummary> {
  const summary = await request<AdminAuthorizationSummary>(
    "/api/admin/authorization-requests/summary",
  );
  if (
    !summary ||
    !isCount(summary.pending) ||
    !isObservationTime(summary.observed_at)
  ) {
    throw new Error("Invalid admin authorization summary");
  }
  return summary;
}
