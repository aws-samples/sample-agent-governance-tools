import type { InvocationToolDenials } from "../api/playground.ts";
import type { ActivityTurn, Translate } from "./activityTree.ts";
import { classifyLogLine } from "./activityTree.ts";
import { selfReportedToolCalls } from "./selfReportedToolCalls.ts";
import { selfReportedTools } from "./selfReportedTools.ts";

/** Kept per invocation; no current authorization state enters this contract. */
export type ToolSpanObservation =
  | { phase: "pending" }
  | { phase: "observed"; response: InvocationToolDenials }
  | { phase: "unobserved"; reason: string };

export function needsToolSpanObservation(t: Translate, turn: ActivityTurn): boolean {
  if (turn.state === "running" || turn.gate === "deny") return false;
  const calls = selfReportedToolCalls(turn.usage).calls;
  const tools = selfReportedTools(t, turn.usage, { turnFailed: turn.state === "error" });
  return calls.some((call) => call.status !== "success")
    || (tools.kind === "tools" && tools.tools.some((tool) => tool.errorCount > 0))
    || (turn.state === "error" && !!turn.invocationId)
    || turn.lines.some((line) => {
    const subject = classifyLogLine(t, line).subject;
    return subject === "error.runtime" || subject === "error.eventLoop";
  });
}

export function hasUsableSpanDenial(response: InvocationToolDenials): boolean {
  return response.status === "observed" && Array.isArray(response.denials)
    && response.denials.some((denial) =>
      typeof denial.tool_name === "string" && denial.tool_name.length > 0
      && typeof denial.denial_reason === "string" && denial.denial_reason.length > 0,
    );
}

/** Closed presentation values; raw backend reasons never become user-facing text. */
export function spanObservationReasonKey(reason: string): string {
  if (reason === "retention_expired") return "record.span.reason.expired";
  if (reason === "deadline_exceeded" || reason === "retry_budget_exhausted") {
    return "record.span.reason.timeout";
  }
  if ([
    "invocation_scope_missing", "invocation_scope_invalid", "session_id_missing",
    "no_session", "usage_scope_mismatch", "usage_sidecar_unreadable", "no_usage_recorded",
  ].includes(reason)) return "record.span.reason.scope";
  return "record.span.reason.unavailable";
}

const RETRYABLE_REASONS = new Set([
  "invocation_root_unobserved",
  "span_ancestry_incomplete",
  "span_ancestry_truncated",
  "payload_spans_missing",
]);

type Snapshot = Readonly<Record<string, ToolSpanObservation>>;
type ActiveRead = {
  controller: AbortController;
  attempts: number;
  deadline: ReturnType<typeof setTimeout>;
  retry?: ReturnType<typeof setTimeout>;
};

/**
 * One conversation's body-free observations. Every invocation has its own budget
 * (8 reads, at most 32 seconds including in-flight time) and terminal cache.
 * An observed success payload is not evidence that a later denial cannot arrive.
 */
export class InvocationSpanObserver {
  private snapshot: Snapshot = {};
  private listeners = new Set<() => void>();
  private active = new Map<string, ActiveRead>();
  private fetcher: (id: string, signal: AbortSignal) => Promise<InvocationToolDenials>;

  constructor(fetcher: (id: string, signal: AbortSignal) => Promise<InvocationToolDenials>) {
    this.fetcher = fetcher;
  }

  getSnapshot = (): Snapshot => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(id: string, value: ToolSpanObservation) {
    this.snapshot = { ...this.snapshot, [id]: value };
    this.listeners.forEach((listener) => listener());
  }

  ensure(id: string) {
    if (!id || this.snapshot[id]) return;
    this.start(id);
  }

  retry = (id: string) => {
    if (!id || this.active.has(id)) return;
    this.start(id);
  };

  private start(id: string) {
    const read: ActiveRead = {
      controller: new AbortController(),
      attempts: 0,
      deadline: setTimeout(() => {
        this.finish(id, read, { phase: "unobserved", reason: "deadline_exceeded" });
      }, 32_000),
    };
    this.active.set(id, read);
    this.publish(id, { phase: "pending" });
    void this.request(id, read);
  }

  private finish(id: string, read: ActiveRead, value: ToolSpanObservation) {
    if (this.active.get(id) !== read) return;
    this.active.delete(id);
    clearTimeout(read.deadline);
    clearTimeout(read.retry);
    read.controller.abort();
    this.publish(id, value);
  }

  private async request(id: string, read: ActiveRead) {
    read.attempts += 1;
    try {
      const response = await this.fetcher(id, read.controller.signal);
      // Abort is best effort; a late response must also match this generation.
      if (this.active.get(id) !== read) return;
      if (hasUsableSpanDenial(response)) {
        this.finish(id, read, { phase: "observed", response });
        return;
      }
      const retryable = response.status === "empty" || response.status === "observed"
        || (response.status === "unavailable" && RETRYABLE_REASONS.has(response.reason ?? ""));
      if (!retryable) {
        this.finish(id, read, {
          phase: "unobserved", reason: response.reason || response.status || "read_failed",
        });
        return;
      }
    } catch {
      // An inaccessible endpoint is terminal for this cycle; user retry is explicit.
      this.finish(id, read, { phase: "unobserved", reason: "read_failed" });
      return;
    }
    if (this.active.get(id) !== read) return;
    if (read.attempts >= 8) {
      this.finish(id, read, { phase: "unobserved", reason: "retry_budget_exhausted" });
    } else {
      read.retry = setTimeout(() => { void this.request(id, read); }, 4_000);
    }
  }

  dispose() {
    this.active.forEach((read) => {
      clearTimeout(read.deadline);
      clearTimeout(read.retry);
      read.controller.abort();
    });
    this.active.clear();
    // React Strict Mode can reconnect this store after effect cleanup.
    this.snapshot = {};
  }
}
