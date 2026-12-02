import { ApiError } from "../api/client.ts";
import type { InvocationUsage } from "../api/playground.ts";
import type { ActivityTurn } from "./activityTree.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isInvocationUsage(value: unknown): value is InvocationUsage {
  return isRecord(value)
    && typeof value.status === "string"
    && (value.source === null || typeof value.source === "string")
    && (value.reason === null || typeof value.reason === "string")
    && (value.remediation === null || typeof value.remediation === "string")
    && (value.metrics === null || isRecord(value.metrics));
}

/** Preserve error-response observations without changing failure or authorization state. */
export function invokeFailureObservation(
  error: unknown,
): Pick<ActivityTurn, "usage" | "invocationId"> {
  if (!(error instanceof ApiError) || !isRecord(error.responseDetail)) return {};
  // request() already unwraps FastAPI detail; accept the wrapped response form too.
  const raw = error.responseDetail;
  const detail = isRecord(raw.detail) ? raw.detail : raw;
  const observation: Pick<ActivityTurn, "usage" | "invocationId"> = {};
  if (isInvocationUsage(detail.usage)) {
    // Keep all report axes, including partial/unknown status and invocation scope.
    // Their presentation helpers own per-field validation.
    observation.usage = detail.usage;
  }
  if (typeof detail.invocation_id === "string" && detail.invocation_id.trim()) {
    observation.invocationId = detail.invocation_id;
  }
  return observation;
}
