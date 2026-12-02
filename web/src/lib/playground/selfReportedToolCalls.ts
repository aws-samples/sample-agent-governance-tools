import type {
  InvocationToolCall,
  InvocationUsage,
  ToolCallsReportingStatus,
} from "../api/playground.ts";

export type SelfReportedToolCalls = {
  calls: readonly InvocationToolCall[];
  status: ToolCallsReportingStatus;
  discardedCount: number;
};

function gatewayToolName(value: unknown): value is string {
  return typeof value === "string"
    && value.length <= 200
    && (/^[A-Za-z0-9_.:-]+___[A-Za-z0-9_.:-]+$/.test(value)
      || /^agora_agent_[0-9a-f]{24}$/.test(value));
}

function callStatus(value: unknown): InvocationToolCall["status"] {
  switch (value) {
    case "success":
    case "error":
    case "cancelled":
    case "retry":
    case "unknown":
      return value;
    default:
      return "unknown";
  }
}

function readCall(raw: unknown): InvocationToolCall | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.event_id !== "string" || !/^[0-9a-f]{32}$/.test(value.event_id)
    || typeof value.sequence !== "number"
    || !Number.isSafeInteger(value.sequence) || value.sequence <= 0
    || !gatewayToolName(value.tool_name)
  ) return null;

  const call: InvocationToolCall = {
    event_id: value.event_id,
    sequence: value.sequence,
    tool_name: value.tool_name,
    status: callStatus(value.status),
  };
  // A partial prerequisite list would name a cause we did not actually receive.
  if (
    call.status === "cancelled"
    && value.reason_code === "prerequisite_not_satisfied"
    && Array.isArray(value.required_tools)
    && value.required_tools.length > 0 && value.required_tools.length <= 32
    && value.required_tools.every(gatewayToolName)
  ) {
    call.reason_code = "prerequisite_not_satisfied";
    call.required_tools = [...value.required_tools];
  }
  return call;
}

/** Execution records from the agent response, never reconstructed from logs or totals. */
export function selfReportedToolCalls(
  usage: InvocationUsage | null | undefined,
): SelfReportedToolCalls {
  if (!usage) return { calls: [], status: "unreported", discardedCount: 0 };
  if (usage.status !== "observed" || usage.source !== "agent_report") {
    return {
      calls: [],
      status: usage.tool_calls_status === "unreported" ? "unreported" : "unknown",
      discardedCount: 0,
    };
  }
  const raw = usage.metrics?.tool_calls;
  const declaredStatus = usage.tool_calls_status;
  let status: ToolCallsReportingStatus = declaredStatus === "reported"
    || declaredStatus === "partial" || declaredStatus === "unreported" || declaredStatus === "unknown"
    ? declaredStatus
    : declaredStatus === undefined && raw === undefined ? "unreported" : "unknown";
  const rawDiscarded = usage.tool_calls_discarded_count;
  let discardedCount = typeof rawDiscarded === "number"
    && Number.isSafeInteger(rawDiscarded) && rawDiscarded >= 0 ? rawDiscarded : 0;
  if (rawDiscarded !== undefined && rawDiscarded !== discardedCount) status = "unknown";
  if (!Array.isArray(raw)) {
    return {
      calls: [],
      status: status === "unreported" && raw === undefined ? "unreported" : "unknown",
      discardedCount,
    };
  }
  const candidates = raw.slice(0, 200).map(readCall).filter((call) => call !== null);
  const ids = new Map<string, number>();
  const sequences = new Map<number, number>();
  for (const call of candidates) {
    ids.set(call.event_id, (ids.get(call.event_id) ?? 0) + 1);
    sequences.set(call.sequence, (sequences.get(call.sequence) ?? 0) + 1);
  }
  // Neither completion/transport order nor a successful status breaks an identity tie.
  const calls = candidates.filter((call) =>
    ids.get(call.event_id) === 1 && sequences.get(call.sequence) === 1,
  );
  discardedCount = Math.min(Number.MAX_SAFE_INTEGER, discardedCount + raw.length - calls.length);
  if (status === "unreported" && raw.length > 0) status = "unknown";
  if (discardedCount > 0 && status !== "unknown") status = "partial";
  return {
    calls: calls.sort((left, right) => left.sequence - right.sequence),
    status,
    discardedCount,
  };
}

export function prerequisiteNotSatisfied(call: InvocationToolCall): boolean {
  return call.status === "cancelled"
    && call.reason_code === "prerequisite_not_satisfied"
    && Array.isArray(call.required_tools)
    && call.required_tools.length > 0;
}
