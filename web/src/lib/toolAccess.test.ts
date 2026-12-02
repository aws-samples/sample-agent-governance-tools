import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ApiError } from "./api/client.ts";

import {
  GRANT_LIST_UNKNOWN_MESSAGE_KEY,
  NOBODY_CAN_CALL_MESSAGE_KEY,
  REVOKE_LABEL_KEY,
  TOOL_GRANT_GROUPS,
  grantStatusLabel,
  grantStatusPresentation,
  isGrantActive,
  isToolGrantGroup,
  nobodyCanCall,
  revokeConfirmMessage,
  sortToolGrants,
  subjectLabel,
  subjectSortKey,
  toolGrantBlastRadius,
  toolGrantGroupLabel,
  toolGrantGroupLabelKey,
  toolGrantListNoticeState,
  toolGrantListRequest,
  toolGrantPutRequest,
  toolGrantRevokeRequest,
  toolGrantsPath,
  toolLabel,
  translateToolGrantGroup,
  submitUserToolGrants,
  submitGroupToolGrants,
  toolAgentApprovalIsObserved,
  decodeToolAgentBindingPage,
  approveDeclaredAgentTool,
  toolGrantRetryUsers,
  uniqueToolGrantUsers,
  filterToolGrantRows,
  isToolGrantRevocable,
  snapshotToolGrantRevocations,
  sortToolGrantRows,
  submitToolGrantRevocations,
  toolGrantApprover,
  toolGrantIdentity,
  toolGrantName,
  toolGrantRevokeRetryTargets,
  toolGrantSelection,
  toolGrantTableStatus,
  toolGrantTimestamp,
  TOOL_ACCESS_TABS,
  TOOL_ACCESS_PAGE_SIZE,
  filterDriftAssets,
  filterToolEntries,
  hasObservedRegisteredAt,
  anyRegisteredAtObserved,
  initialDriftAssetId,
  resolveSelectedAssetId,
  resolveSelectedToolName,
  paginateRows,
  serverPage,
  selectableToolGrantGroups,
  isToolAgentBindingActive,
  isToolAgentBindingRevocable,
  toolAgentBindingTone,
  toolAgentRevokeRetryTargets,
  submitToolAgentRevocations,
} from "./toolAccess.ts";
import type { Translate } from "./authorizationChain.ts";
import type { ToolGrant } from "./api/toolAccess.ts";
import type { AssetToolDrift, ToolDriftEntry } from "./api/mcpToolDrift.ts";
import type { AgentToolBinding, AgentToolBindingApproval, AgentToolBindingMutation, AgentToolCandidates } from "./api/identity.ts";
import type { ToolAgentBinding } from "./api/toolAccessBindings.ts";
import type { CognitoUser } from "./api/users.ts";

const allowedGroups = ["user", "admin"];

test("reverse binding decoder consumes a reference offline FastAPI response, including pagination and observation", () => {
  // Exported by the coordinator from list_tool_agent_bindings using 12 known
  // InMemory bindings and socket access disabled, rather than invented client rows.
  const wire = JSON.parse(readFileSync(new URL("./fixtures/toolAgentBindings.json", import.meta.url), "utf8"));
  const decoded = decodeToolAgentBindingPage(wire, "mcp-new", "get_invoice");
  assert.equal(decoded.total, 12);
  assert.equal(decoded.page, 1);
  assert.equal(decoded.pageSize, 100);
  assert.equal(decoded.observed, true);
  assert.equal(decoded.bindings[0].agent_record_id, "agent-0");
  assert.equal(decoded.bindings[0].agentName, "Fixture Agent 00");
  assert.equal(decoded.bindings[0].asset_version, "1.0.0");
  assert.equal(decoded.bindings[0].request_justification, "업무상 필요");
  assert.equal(isToolAgentBindingRevocable(decoded.bindings[0]), true);
  assert.equal(new Set(decoded.bindings.map((row) =>
    `${row.agent_record_id}/${row.asset_version}/${row.operation_id}`)).size, 12);
  assert.equal(decodeToolAgentBindingPage({ ...wire, registryObserved: false }, "mcp-new", "get_invoice").observed, false);
  assert.throws(() => decodeToolAgentBindingPage({ ...wire, pagination: undefined }, "mcp-new", "get_invoice"));
  assert.throws(() => decodeToolAgentBindingPage(wire, "different-mcp", "get_invoice"));
  const client = readFileSync(new URL("./api/toolAccessBindings.ts", import.meta.url), "utf8");
  assert.match(client, /decodeToolAgentBindingPage\(wire, assetId, operationId\)/);
});

test("IA-120: reverse binding decoder preserves optional creator metadata without weakening binding coordinates", () => {
  const wire = JSON.parse(readFileSync(new URL("./fixtures/toolAgentBindings.json", import.meta.url), "utf8"));
  Object.assign(wire.bindings[0], {
    ownerName: "등록자", ownerNameEn: "Creator", ownerEmail: "creator@example.com",
    ownerLabelReason: null, agentNameEn: "English Agent",
  });
  Object.assign(wire.bindings[1], { ownerLabelReason: "principal_directory_unobserved" });
  const rows = decodeToolAgentBindingPage(wire, "mcp-new", "get_invoice").bindings;
  assert.equal(rows[0].ownerName, "등록자");
  assert.equal(rows[0].ownerNameEn, "Creator");
  assert.equal(rows[0].ownerEmail, "creator@example.com");
  assert.equal(rows[0].ownerLabelReason, null);
  assert.equal(rows[0].agentNameEn, "English Agent");
  assert.equal(rows[1].ownerLabelReason, "principal_directory_unobserved");
  assert.equal(rows[1].ownerName, undefined, "old and unresolved rows stay unresolved");
  wire.bindings[0].ownerName = { unexpected: "profile" };
  assert.equal(decodeToolAgentBindingPage(wire, "mcp-new", "get_invoice").bindings[0].ownerName, undefined);
  wire.bindings[0].assetId = "another-mcp";
  assert.throws(() => decodeToolAgentBindingPage(wire, "mcp-new", "get_invoice"), /Mismatched binding coordinates/);
});

test("already-approved READ bindings are reported without another approval request", async () => {
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "asset-1", assetName: "MCP", version: "1.0.0", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "op", ready: true, sensitivity: "READ", bindingState: "APPROVED", desiredState: "ALLOWED" }],
    }],
  };
  // The live failure had PENDING effective state despite a successful tool call.
  // Approval is already recorded; a no-op must not invent activation evidence.
  for (const effectiveState of ["PENDING", "ACTIVE"] as const) {
    const original = {
      ...binding(), approval_state: "APPROVED", desired_state: "ALLOWED",
      effective_state: effectiveState, approved_by: "system:readonly-baseline",
      request_justification: "Original reason",
    } as AgentToolBinding;
    let writes = 0;
    const result = await approveDeclaredAgentTool(
      { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "" },
      {
        candidates: async () => candidates, bindings: async () => [original],
        request: async () => { writes++; throw new Error("Existing approval must not be rewritten"); },
        approve: async () => { writes++; throw new Error("HTTP 409: binding is not REQUESTED"); },
      },
    );
    assert.equal(writes, 0);
    assert.deepEqual(result, { kind: "already_approved", binding: original });
    assert.equal(original.effective_state, effectiveState);
  }
});

test("undeclared MCP or operation is blocked before any binding read or permission write", async () => {
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "read-mcp", assetName: "Read MCP", version: "1.0.1", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "get_user", ready: true, sensitivity: "READ", bindingState: "APPROVED", desiredState: "ALLOWED" }],
    }],
  };
  for (const assetId of ["usertable", "read-mcp"]) {
    let calls = 0;
    const noCall = async (): Promise<never> => { calls++; throw new Error("No permission request is allowed"); };
    const result = await approveDeclaredAgentTool(
      { agentId: "agent-1", assetId, operationId: "create_user", justification: "Requested creation" },
      { candidates: async () => candidates, bindings: noCall, request: noCall, approve: noCall },
    );
    assert.deepEqual(result, { kind: "blocked", reason: "not_declared" });
    assert.equal(calls, 0);
  }
});

test("a stale candidate rejected before persistence is blocked, but approval failure remains unknown", async () => {
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "asset-1", assetName: "MCP", version: "1.0.1", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "create_user", ready: true, sensitivity: "CREATE", bindingState: "NONE", desiredState: "" }],
    }],
  };
  const target = { agentId: "agent-1", assetId: "asset-1", operationId: "create_user", justification: "Requested creation" };
  const rejected = new ApiError("Not declared", 422, { code: "authorization.operation_not_declared" });
  let approvals = 0;
  assert.deepEqual(await approveDeclaredAgentTool(target, {
    candidates: async () => candidates, bindings: async () => [],
    request: async () => { throw rejected; },
    approve: async () => { approvals++; throw new Error("Unexpected approval"); },
  }), { kind: "blocked", reason: "not_declared" });
  assert.equal(approvals, 0);
  await assert.rejects(approveDeclaredAgentTool(target, {
    candidates: async () => candidates, bindings: async () => [],
    request: async () => binding() as AgentToolBinding,
    approve: async () => { throw rejected; },
  }), rejected);
});

test("committed approval pending policy is distinct from unknown and resumes without rewriting approval", async () => {
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "asset-1", assetName: "MCP", version: "1.0.0", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "op", ready: true, sensitivity: "CREATE", bindingState: "REQUESTED", desiredState: "ALLOWED" }],
    }],
  };
  const target = { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "Create" };
  const original = { ...binding(), approval_state: "REQUESTED", desired_state: "ALLOWED" } as AgentToolBinding;
  const progress = new ApiError("Policy activating", 502, {
    ledger_committed: true, reason: "shared_policy_provisioning_in_progress", change: "agent_tool_binding_approved",
  });
  let writes = 0;
  assert.deepEqual(await approveDeclaredAgentTool(target, {
    candidates: async () => candidates, bindings: async () => [original],
    request: async () => { throw new Error("Must preserve existing request"); },
    approve: async () => { writes++; throw progress; },
  }), { kind: "pending_policy" });
  assert.equal(writes, 1);
  const committed = { ...original, approval_state: "APPROVED" } as AgentToolBinding;
  const reconciled = { ...committed, shared_policy_provisioning: {
    ok: true, verdict: "unchanged", warnings: [],
  } } as AgentToolBindingApproval;
  const result = await approveDeclaredAgentTool(target, {
    candidates: async () => candidates, bindings: async () => [committed],
    request: async () => { throw new Error("Must not rewrite"); },
    approve: async () => { throw new Error("Must not reapprove"); },
    reconcile: async row => { assert.equal(row, committed); return reconciled; },
  });
  assert.deepEqual(result, { kind: "submitted", result: reconciled });
  assert.equal(toolAgentApprovalIsObserved(reconciled), true);
  progress.detail!.ledger_committed = false;
  await assert.rejects(approveDeclaredAgentTool(target, {
    candidates: async () => candidates, bindings: async () => [original],
    request: async () => original, approve: async () => { throw progress; },
  }), progress);
});

test("an approved binding for another version cannot skip the current version approval", async () => {
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "asset-1", assetName: "MCP", version: "2.0.0", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "op", ready: true, sensitivity: "READ", bindingState: "REQUESTED", desiredState: "ALLOWED" }],
    }],
  };
  const pending = { ...binding(), asset_version: "2.0.0", approval_state: "REQUESTED" } as AgentToolBinding;
  const approval = { ...pending, approval_state: "APPROVED" as const,
    policy_deployment: { outcome: "SKIPPED_PER_AGENT_DEPRECATED" as const, deployment: null } };
  const requests: string[] = [];
  const result = await approveDeclaredAgentTool(
    { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "" },
    {
      candidates: async () => candidates,
      bindings: async () => [{ ...binding(), approval_state: "APPROVED" } as AgentToolBinding],
      request: async (_agent, _asset, version) => { requests.push(version); return pending; },
      approve: async (row) => { assert.equal(row, pending); return approval; },
    },
  );
  assert.deepEqual(requests, ["2.0.0"]);
  assert.deepEqual(result, { kind: "submitted", result: approval });
  assert.equal(toolAgentApprovalIsObserved(approval), false, "missing policy observation remains unresolved");
});

test("approval preserves existing requester and justification without an ALLOWED rewrite", async () => {
  const original = { ...binding(), approval_state: "REQUESTED", created_by: "original-requester", request_justification: "Original reason" } as AgentToolBinding;
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "asset-1", assetName: "MCP", version: "1.0.0", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "op", ready: true, sensitivity: "UPDATE", bindingState: "REQUESTED", desiredState: "ALLOWED" }],
    }],
  };
  let puts = 0;
  let approved: AgentToolBinding | undefined;
  await approveDeclaredAgentTool(
    { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "" },
    { candidates: async () => candidates, bindings: async () => [original],
      request: async () => { puts++; throw new Error("Existing request must not be rewritten"); },
      approve: async (row) => { approved = row; return { ...row, policy_deployment: { outcome: "SKIPPED_PER_AGENT_DEPRECATED", deployment: null } }; } },
  );
  assert.equal(puts, 0);
  assert.equal(approved?.created_by, "original-requester");
  assert.equal(approved?.request_justification, "Original reason");

  const requests: unknown[][] = [];
  const api = {
    candidates: async () => candidates, bindings: async () => [],
    request: async (...args: unknown[]) => { requests.push(args); return original; },
    approve: async (row: AgentToolBinding) => ({ ...row, policy_deployment: { outcome: "SKIPPED_PER_AGENT_DEPRECATED" as const, deployment: null } }),
  };
  assert.deepEqual(await approveDeclaredAgentTool(
    { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "  " }, api,
  ), { kind: "blocked", reason: "justification_required" });
  assert.equal(requests.length, 0);
  await approveDeclaredAgentTool(
    { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "  New business need  " }, api,
  );
  assert.deepEqual(requests, [["agent-1", "asset-1", "1.0.0", "op", "ALLOWED", "New business need"]]);
  assert.deepEqual(await approveDeclaredAgentTool(
    { agentId: "agent-1", assetId: "asset-1", operationId: "undeclared", justification: "reason" }, api,
  ), { kind: "blocked", reason: "not_declared" });
  assert.equal(requests.length, 1);
  for (const previous of [
    { ...original, desired_state: "REVOKED" as const },
    { ...original, approval_state: "APPROVED" as const, desired_state: "REVOKED" as const },
    { ...original, approval_state: "REJECTED" as const },
  ]) {
    const retryApi = { ...api, bindings: async () => [previous] };
    assert.deepEqual(await approveDeclaredAgentTool(
      { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "" }, retryApi,
    ), { kind: "blocked", reason: "justification_required" });
    await approveDeclaredAgentTool(
      { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "Regrant requested" }, retryApi,
    );
  }
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.slice(1), Array.from({ length: 3 }, () =>
    ["agent-1", "asset-1", "1.0.0", "op", "ALLOWED", "Regrant requested"]));
});

test("an approval response loss stays unresolved after a request was submitted", async () => {
  const pending = { ...binding(), approval_state: "REQUESTED" as const } as AgentToolBinding;
  const candidates: AgentToolCandidates = {
    agentId: "agent-1", mcpAssets: [{
      assetId: "asset-1", assetName: "MCP", version: "1.0.0", approved: true, gatewayConnected: true, found: true,
      operations: [{ operationId: "op", ready: true, sensitivity: "CREATE", bindingState: "NONE", desiredState: "ALLOWED" }],
    }],
  };
  const lostResponse = new Error("Approval response was lost");
  let submitted = 0;
  await assert.rejects(approveDeclaredAgentTool(
    { agentId: "agent-1", assetId: "asset-1", operationId: "op", justification: "Business need" },
    { candidates: async () => candidates, bindings: async () => [],
      request: async () => { submitted++; return pending; },
      approve: async () => { throw lostResponse; } },
  ), error => error === lostResponse);
  assert.equal(submitted, 1, "the unknown result must not trigger an automatic retry");
});

test("multiple group grants preserve failed and unobserved results independently", async () => {
  const requests: string[] = [];
  const observedGrant: ToolGrant = {
    grantId: "g-admin", subjectKind: "group", subjectId: "admin",
    subjectName: "", subjectEmail: "", status: "ACTIVE", grantedBy: "operator",
    createdAt: "2026-09-21T00:00:00Z", updatedAt: "2026-09-21T00:00:00Z", expiresAt: null,
  };
  const results = await submitGroupToolGrants(
    { assetId: "mcp", operationId: "read", allowedGroups, groups: ["admin", "user", "admin", "bg-forbidden"] },
    async (_asset, _operation, body) => {
      requests.push(body.subject_id);
      if (body.subject_id === "user") throw { status: 403 };
      return { outcome: "created", grant: observedGrant };
    },
  );
  assert.deepEqual(requests, ["admin", "user"]);
  assert.deepEqual(results.map(({ group, status }) => [group, status]), [
    ["admin", "succeeded"], ["user", "failed"], ["bg-forbidden", "not_sent"],
  ]);
  const unobserved = await submitGroupToolGrants(
    { assetId: "mcp", operationId: "read", allowedGroups, groups: ["user"] },
    async () => ({ outcome: "created", grant: observedGrant }),
  );
  assert.equal(unobserved[0].status, "unknown");
});

test("approval success requires observed policy activation on the correct deployment path", () => {
  const approved = {
    approval_state: "APPROVED" as const, desired_state: "ALLOWED" as const, effective_state: "PENDING" as const,
    policy_deployment: { outcome: "SKIPPED_PER_AGENT_DEPRECATED" as const, deployment: null },
    shared_policy_provisioning: { ok: true, verdict: "provisioned", warnings: [] as string[] },
  };
  assert.equal(toolAgentApprovalIsObserved(approved), true);
  assert.equal(toolAgentApprovalIsObserved({ ...approved, shared_policy_provisioning: undefined }), false);
  for (const shared of [
    { ok: false, verdict: "provisioning", warnings: [] },
    { ok: true, verdict: "unknown", warnings: [] },
    { ok: true, verdict: "provisioned", warnings: ["failed"] },
  ]) {
    assert.equal(toolAgentApprovalIsObserved({ ...approved, shared_policy_provisioning: shared }), false);
  }
  for (const outcome of ["DEPLOY_IN_PROGRESS", "DEPLOY_FAILED"] as const) {
    assert.equal(toolAgentApprovalIsObserved({
      ...approved, effective_state: "ACTIVE", policy_deployment: { outcome, deployment: null },
    }), false);
  }
  assert.equal(toolAgentApprovalIsObserved({
    ...approved, effective_state: "ACTIVE",
    policy_deployment: { outcome: "DEPLOYED_ACTIVE", deployment: null },
  }), true);
});

// ── 카탈로그 번역기 ────────────────────────────────────────────────────────
//
// ⚠️ **키 이름을 돌려주는 stub 을 쓰면 이 파일의 모든 문구 단정이 공허해져요.** 문구가
// `.ts` 에서 `messages/{ko,en}/authorization.json` 으로 옮겨갔으니, 「무슨 문장을 말하나」를
// 검사하려면 실물 카탈로그를 읽어야 해요. 그래서 아래 번역기는 카탈로그를 그대로 읽고,
// **없는 키는 조용히 통과시키지 않고 실패해요** — 오타 하나가 단정을 통째로 무력화하니까요.
//
// 이 헬퍼를 공용 모듈로 빼지 않아요. 다른 에이전트가 같은 시각에 이웃 테스트를 고치고 있어서
// 새 공용 파일은 충돌해요(같은 이유로 `authorizationInventory.test.ts` 에도 사본이 있어요).

function catalog(locale: string, namespace: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      new URL(`../../messages/${locale}/${namespace}.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, unknown>;
}

function translator(tree: Record<string, unknown>): Translate {
  return (key, values = {}) => {
    const raw = key.split(".").reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      tree,
    );
    assert.equal(typeof raw, "string", `카탈로그에 없는 키예요: ${key}`);
    return (raw as string).replace(
      /\{(\w+)(?:,[^{}]*)?\}/g,
      (whole, name: string) => (name in values ? String(values[name]) : whole),
    );
  };
}

const ko = catalog("ko", "authorization");
const en = catalog("en", "authorization");
const t = translator(ko);

/** 카탈로그 한 갈래의 모든 잎 값. 「이 문구들 중 어디에도 없어야 한다」를 볼 때 써요. */
function values(tree: Record<string, unknown>, path: string): string[] {
  const node = path.split(".").reduce<unknown>(
    (current, part) =>
      current !== null && typeof current === "object"
        ? (current as Record<string, unknown>)[part]
        : undefined,
    tree,
  );
  assert.ok(node && typeof node === "object", `카탈로그에 없는 갈래예요: ${path}`);
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (value !== null && typeof value === "object") {
      Object.values(value as Record<string, unknown>).forEach(walk);
    }
  };
  walk(node);
  assert.ok(out.length > 0, `${path} 갈래가 비었어요 — 아래 단정이 공허해요`);
  return out;
}

function grant(over: Partial<ToolGrant> = {}): ToolGrant {
  return {
    grantId: "grant-1",
    subjectKind: "principal",
    subjectId: "user-sub",
    subjectName: "테스트 사용자",
    subjectEmail: "user@example.test",
    status: "ACTIVE",
    grantedBy: "admin@example.test",
    createdAt: "2026-08-30T01:00:00Z",
    updatedAt: "2026-08-31T01:00:00Z",
    expiresAt: null,
    ...over,
  };
}

function user(sub: string): CognitoUser {
  return {
    sub, email: `${sub}@example.com`, name: sub, name_en: "",
    team: "", groups: ["user"], status: "CONFIRMED", mfa_enabled: false,
  };
}

test("history approval fields never infer the approver or approval time from legacy mutation fields", () => {
  const legacy = grant({ grantedBy: "revoker", updatedAt: "2026-09-20T00:00:00Z" });
  assert.equal(toolGrantApprover(legacy, "ko"), "");
  assert.equal(toolGrantTimestamp(legacy.approvedAt), null);
  assert.equal(toolGrantTimestamp(legacy.revokedAt), null);
  const known = grant({
    approvedBy: "approver-sub", approvedByName: "가람", approvedByNameEn: "Garam",
    approvedByEmail: "approver@example.com", subjectNameEn: "Test User",
  });
  assert.equal(toolGrantApprover(known, "ko"), "가람");
  assert.equal(toolGrantApprover(known, "en"), "Garam");
  assert.equal(toolGrantName(known, "en"), "Test User");
  assert.equal(toolGrantApprover({ ...known, approvedByName: "", approvedByNameEn: "" }, "en"), "approver@example.com");
});

test("history timestamp parser accepts real instants and rejects missing, malformed and local dates", () => {
  assert.equal(toolGrantTimestamp("2026-09-21T09:00:00+09:00"), 1789948800000);
  assert.equal(toolGrantTimestamp("2026-09-21T00:00:00Z"), 1789948800000);
  for (const value of [null, undefined, "", "not a date", "09/21/2026", "2026-09-21T09:00:00", "2026-02-30T00:00:00Z"]) {
    assert.equal(toolGrantTimestamp(value), null, String(value));
  }
});

test("history names sort in both directions with locale-specific names and email tie breakers", () => {
  const rows = [
    grant({ grantId: "z", subjectId: "z", subjectName: "하늘", subjectNameEn: "Abel" }),
    grant({ grantId: "b", subjectId: "b", subjectName: "가람", subjectNameEn: "Zoe", subjectEmail: "b@example.com" }),
    grant({ grantId: "a", subjectId: "a", subjectName: "가람", subjectNameEn: "Zoe", subjectEmail: "a@example.com" }),
  ];
  const ids = (locale: string, direction: "asc" | "desc") =>
    sortToolGrantRows(rows, { key: "subject", direction }, locale).map((row) => row.subjectId);
  assert.deepEqual(ids("ko", "asc"), ["a", "b", "z"]);
  assert.deepEqual(ids("ko", "desc"), ["z", "b", "a"]);
  assert.deepEqual(ids("en", "asc"), ["z", "a", "b"]);
  assert.deepEqual(ids("en", "desc"), ["b", "a", "z"]);
  assert.deepEqual(rows.map((row) => row.subjectId), ["z", "b", "a"]);
});

test("every history column supports ascending and descending sort with stable identity ties", () => {
  const a = grant({ grantId: "a", subjectId: "a", status: "ACTIVE", approvedBy: "a", approvedByName: "Anna", approvedAt: "2026-09-01T00:00:00Z", revokedAt: "2026-09-02T00:00:00Z" });
  const b = grant({ grantId: "b", subjectId: "b", status: "REVOKED", approvedBy: "b", approvedByName: "Zoe", approvedAt: "2026-09-03T00:00:00Z", revokedAt: "2026-09-04T00:00:00Z" });
  for (const key of ["selected", "status", "approver", "approvedAt", "revokedAt"] as const) {
    const selection = new Set([toolGrantIdentity(b)]);
    assert.deepEqual(sortToolGrantRows([b, a], { key, direction: "asc" }, "en", selection).map((row) => row.subjectId), ["a", "b"], key);
    assert.deepEqual(sortToolGrantRows([a, b], { key, direction: "desc" }, "en", selection).map((row) => row.subjectId), ["b", "a"], key);
  }
  const tied = [grant({ grantId: "b", subjectId: "b" }), grant({ grantId: "a", subjectId: "a" })];
  for (const key of ["selected", "subject", "status", "approver", "approvedAt", "revokedAt"] as const) {
    for (const direction of ["asc", "desc"] as const) {
      assert.deepEqual(sortToolGrantRows(tied, { key, direction }, "en").map((row) => row.subjectId), ["a", "b"], `${key}/${direction}`);
    }
  }
});

test("both date columns use timestamps across timezones and keep all unknown dates last in both directions", () => {
  for (const key of ["approvedAt", "revokedAt"] as const) {
    const rows = [
      grant({ subjectId: "legacy" }),
      grant({ subjectId: "late", [key]: "2026-09-20T23:00:00Z" }),
      grant({ subjectId: "early", [key]: "2026-09-21T01:00:00+09:00" }),
      grant({ subjectId: "bad", [key]: "malformed" }),
      grant({ subjectId: "null", [key]: null }),
    ];
    assert.deepEqual(sortToolGrantRows(rows, { key, direction: "asc" }, "ko").map((row) => row.subjectId), ["early", "late", "bad", "legacy", "null"]);
    assert.deepEqual(sortToolGrantRows(rows, { key, direction: "desc" }, "en").map((row) => row.subjectId), ["late", "early", "bad", "legacy", "null"]);
  }
});

test("expiry is visible without turning malformed or unknown states into allowed access", () => {
  const now = Date.parse("2026-09-21T00:00:00Z");
  assert.equal(toolGrantTableStatus(grant({ expiresAt: now / 1000 }), now), "EXPIRED");
  assert.equal(toolGrantTableStatus(grant({ expiresAt: now / 1000 + 1 }), now), "ACTIVE");
  assert.equal(toolGrantTableStatus(grant({ expiresAt: NaN }), now), "UNKNOWN");
  assert.equal(toolGrantTableStatus(grant({ status: "PENDING", expiresAt: 1 }), now), "PENDING");
  assert.equal(toolGrantTableStatus(grant({ status: "REVOKED", expiresAt: 1 }), now), "REVOKED");
  assert.equal(isToolGrantRevocable(grant({ expiresAt: 1 })), true);
  for (const status of ["REVOKED", "PENDING", "UNKNOWN", ""]) {
    assert.equal(isToolGrantRevocable(grant({ status })), false, status);
  }
  assert.equal(isToolGrantRevocable(grant({ grantId: "" })), false);
});

test("select-all covers only eligible visible rows of the current tab, including expired history", () => {
  const rows = [
    grant({ subjectId: "a" }), grant({ subjectId: "b", status: "EXPIRED" }),
    grant({ subjectId: "revoked", status: "REVOKED" }), grant({ subjectId: "unknown", status: "PENDING" }),
    grant({ subjectId: "user", subjectKind: "group", subjectName: "" }),
  ];
  const visible = filterToolGrantRows(rows, "principal", "", (id) => id);
  assert.equal(visible.length, 4);
  let selection = toolGrantSelection(visible, new Set());
  assert.deepEqual(selection.eligible.map((row) => row.subjectId), ["a", "b"]);
  assert.equal(selection.all, false);
  assert.equal(selection.some, false);
  selection = toolGrantSelection(visible, new Set([toolGrantIdentity(rows[0])]));
  assert.equal(selection.all, false);
  assert.equal(selection.some, true);
  selection = toolGrantSelection(visible, new Set(rows.map(toolGrantIdentity)));
  assert.equal(selection.all, true);
  assert.equal(selection.some, false);
  assert.deepEqual(toolGrantSelection([], new Set()).picked, []);
  assert.equal(toolGrantSelection([], new Set()).all, false);
  assert.equal(filterToolGrantRows(rows, "group", "회원", () => "전 회원").length, 1);
});

test("sorting keeps selected identities separate even for same-name people and filtered-out rows cannot be revoked", () => {
  const rows = [
    grant({ grantId: "a", subjectId: "a", subjectName: "Same", subjectEmail: "a@example.com" }),
    grant({ grantId: "b", subjectId: "b", subjectName: "Same", subjectEmail: "b@example.com" }),
  ];
  const selected = new Set([toolGrantIdentity(rows[0])]);
  const sorted = sortToolGrantRows(rows, { key: "subject", direction: "desc" }, "en", selected);
  assert.deepEqual(sorted.map((row) => row.subjectId), ["b", "a"]);
  assert.deepEqual(toolGrantSelection(sorted, selected).picked.map((row) => row.subjectId), ["a"]);
  const visible = filterToolGrantRows(rows, "principal", "b@example.com", (id) => id);
  assert.deepEqual(snapshotToolGrantRevocations("asset", "tool", visible, selected), []);
  assert.deepEqual(snapshotToolGrantRevocations("asset", "tool", filterToolGrantRows(rows, "group", "", (id) => id), selected), []);
});

test("bulk revoke snapshots exact subject/grant/tool coordinates and submits once per eligible row sequentially", async () => {
  const rows = ["a", "b"].map((id) => grant({ grantId: id, subjectId: id }));
  const targets = snapshotToolGrantRevocations("asset/a", "tool/b", rows, new Set(rows.map(toolGrantIdentity)));
  rows[0].subjectId = "edited-before-confirm";
  const calls: unknown[] = [];
  let inFlight = 0;
  const results = await submitToolGrantRevocations([...targets, targets[0]], async (asset, operation, kind, id) => {
    assert.equal(++inFlight, 1);
    calls.push([asset, operation, kind, id]);
    targets[1].assetId = "other";
    targets[1].operationId = "other";
    targets[1].grant.subjectId = "edited-during-submit";
    await Promise.resolve();
    inFlight--;
    return { outcome: id === "a" ? "revoked" : "already_revoked", grant: grant({ grantId: id, subjectId: id, status: "REVOKED" }) };
  });
  assert.deepEqual(calls, [["asset/a", "tool/b", "principal", "a"], ["asset/a", "tool/b", "principal", "b"]]);
  assert.deepEqual(results.map((row) => row.status), ["revoked", "already_revoked"]);
  assert.deepEqual(toolGrantRevokeRetryTargets(results), []);
});

test("bulk revoke distinguishes partial rejection and unknown writes and retries only unresolved grants", async () => {
  const rows = ["ok", "denied", "timeout", "network", "later"].map((id) => grant({ grantId: id, subjectId: id }));
  const targets = snapshotToolGrantRevocations("asset", "tool", rows, new Set(rows.map(toolGrantIdentity)));
  const results = await submitToolGrantRevocations(targets, async (_asset, _op, _kind, id) => {
    if (id === "denied") throw Object.assign(new Error("Forbidden"), { status: 403 });
    if (id === "timeout") throw Object.assign(new Error("Timeout"), { status: 504 });
    if (id === "network") throw new TypeError("Failed to fetch");
    return { outcome: "revoked", grant: grant({ grantId: id, subjectId: id, status: "REVOKED" }) };
  });
  assert.deepEqual(results.map((row) => row.status), ["revoked", "rejected", "unknown", "unknown", "revoked"]);
  const retry = toolGrantRevokeRetryTargets(results);
  assert.deepEqual(retry.map((target) => target.grant.subjectId), ["denied", "timeout", "network"]);
  const calls: string[] = [];
  const retried = await submitToolGrantRevocations(retry, async (_asset, _op, _kind, id) => {
    calls.push(id);
    return { outcome: "already_revoked", grant: grant({ grantId: id, subjectId: id, status: "REVOKED" }) };
  });
  assert.deepEqual(calls, ["denied", "timeout", "network"]);
  assert.equal(toolGrantRevokeRetryTargets(retried).length, 0);
});

test("bulk revoke response gate rejects wrong identities, active states and unrelated successful outcomes", async () => {
  for (const changed of [
    { subjectId: "different" }, { subjectKind: "group" as const }, { grantId: "different" }, { status: "ACTIVE" },
  ]) {
    const row = grant();
    const results = await submitToolGrantRevocations(
      [{ assetId: "asset", operationId: "tool", grant: row }],
      async () => ({ outcome: "revoked", grant: grant({ status: "REVOKED", ...changed }) }),
    );
    assert.equal(results[0].status, "unknown", JSON.stringify(changed));
  }
  const results = await submitToolGrantRevocations(
    [{ assetId: "asset", operationId: "tool", grant: grant() }],
    async () => ({ outcome: "created", grant: grant({ status: "REVOKED" }) }),
  );
  assert.equal(results[0].status, "unknown");
});

test("unmount/context cancellation stops queued revocations without declaring unsent rows successful", async () => {
  const rows = ["a", "b", "c"].map((id) => grant({ grantId: id, subjectId: id }));
  const targets = snapshotToolGrantRevocations("asset", "tool", rows, new Set(rows.map(toolGrantIdentity)));
  let current = true;
  const calls: string[] = [];
  const results = await submitToolGrantRevocations(targets, async (_asset, _op, _kind, id) => {
    calls.push(id);
    current = false;
    return { outcome: "revoked", grant: grant({ grantId: id, subjectId: id, status: "REVOKED" }) };
  }, () => current);
  assert.deepEqual(calls, ["a"]);
  assert.deepEqual(results.map((row) => row.status), ["revoked", "not_sent", "not_sent"]);
  assert.deepEqual(toolGrantRevokeRetryTargets(results).map((target) => target.grant.subjectId), ["b", "c"]);
  const cancelled = await submitToolGrantRevocations(targets, async () => {
    assert.fail("No request after cancellation");
  }, () => false);
  assert.ok(cancelled.every((row) => row.status === "not_sent"));
});

test("group revoke retains the group coordinate and never expands to member requests", async () => {
  const row = grant({ subjectKind: "group", subjectId: "user" });
  const results = await submitToolGrantRevocations(
    [{ assetId: "asset", operationId: "tool", grant: row }],
    async (asset, op, kind, id) => {
      assert.deepEqual([asset, op, kind, id], ["asset", "tool", "group", "user"]);
      return { outcome: "revoked", grant: { ...row, status: "REVOKED" } };
    },
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "revoked");
  for (const tree of [ko, en]) {
    const text = translator(tree)("toolAccess.history.otherAccess");
    assert.match(text, tree === ko ? /그룹 권한.*호출 가능/ : /group permissions may still allow calls/);
  }
});

test("multi-user grant submits a deduplicated snapshot sequentially to the exact tool", async () => {
  const users = [user("a"), user("b"), user("a")];
  const snapshot = { assetId: "asset/a", operationId: "transfer", users, expiresAt: null };
  const requests: unknown[] = [];
  let inFlight = 0;
  const results = await submitUserToolGrants(snapshot, async (asset, operation, body) => {
    assert.equal(++inFlight, 1);
    requests.push([asset, operation, body]);
    // An input mutation while the first request awaits must not retarget the second.
    snapshot.assetId = "other";
    snapshot.operationId = "delete";
    users[1].sub = "changed";
    users.push(user("unexpected"));
    await Promise.resolve();
    inFlight--;
    return { outcome: "created", grant: grant({ subjectId: body.subject_id }) };
  });
  assert.deepEqual(requests, [
    ["asset/a", "transfer", { subject_kind: "principal", subject_id: "a", expires_at: null }],
    ["asset/a", "transfer", { subject_kind: "principal", subject_id: "b", expires_at: null }],
  ]);
  assert.deepEqual(results.map((row) => [row.user.sub, row.status]), [
    ["a", "succeeded"], ["b", "succeeded"],
  ]);
  assert.deepEqual(toolGrantRetryUsers(results), []);
});

test("search selections deduplicate by sub, keeping different people with the same name", () => {
  const first = user("a");
  const second = { ...user("b"), name: first.name };
  const selection = uniqueToolGrantUsers([first, second, { ...first, email: "updated@example.com" }]);
  assert.deepEqual(selection.map((item) => item.sub), ["a", "b"]);
  assert.equal(selection[0].email, "updated@example.com");
});

test("partial failure and timeout retain only failed or unobserved users for explicit retry", async () => {
  const rejected = Object.assign(new Error("Forbidden"), { status: 403 });
  const timeout = Object.assign(new Error("Gateway timeout"), { status: 504 });
  const users = ["ok", "denied", "timeout", "later"].map(user);
  const context = { assetId: "asset", operationId: "transfer", users, expiresAt: 1234567890 };
  const results = await submitUserToolGrants(context, async (_asset, _op, body) => {
    assert.equal(body.expires_at, 1234567890);
    if (body.subject_id === "denied") throw rejected;
    if (body.subject_id === "timeout") throw timeout;
    return { outcome: "reactivated", grant: grant({ subjectId: body.subject_id }) };
  });
  assert.deepEqual(results.map((row) => row.status), ["succeeded", "failed", "unknown", "succeeded"]);
  assert.equal(results[1].error, rejected);
  assert.equal(results[2].error, timeout);
  const retried: string[] = [];
  const retryResults = await submitUserToolGrants(
    { ...context, users: toolGrantRetryUsers(results) },
    async (_asset, _op, body) => {
      retried.push(body.subject_id);
      return { outcome: "created", grant: grant({ subjectId: body.subject_id }) };
    },
  );
  assert.deepEqual(retried, ["denied", "timeout"]);
  assert.deepEqual(toolGrantRetryUsers(retryResults), []);
});

test("navigation stops queued grants without treating unsubmitted users as successful", async () => {
  let current = true;
  const calls: string[] = [];
  const results = await submitUserToolGrants(
    { assetId: "asset", operationId: "transfer", users: ["a", "b", "c"].map(user), expiresAt: null },
    async (_asset, _op, body) => {
      calls.push(body.subject_id);
      current = false;
      return { outcome: "created", grant: grant({ subjectId: body.subject_id }) };
    },
    () => current,
  );
  assert.deepEqual(calls, ["a"]);
  assert.deepEqual(results.map((row) => row.status), ["succeeded", "not_sent", "not_sent"]);
  assert.deepEqual(toolGrantRetryUsers(results).map((item) => item.sub), ["b", "c"]);
});

test("a mismatched or inactive response and a lost connection never count as success", async () => {
  const results = await submitUserToolGrants(
    { assetId: "asset", operationId: "transfer", users: ["wrong", "inactive", "network"].map(user), expiresAt: null },
    async (_asset, _op, body) => {
      if (body.subject_id === "network") throw new TypeError("Failed to fetch");
      return {
        outcome: "created",
        grant: grant({
          subjectId: body.subject_id === "wrong" ? "someone-else" : body.subject_id,
          status: body.subject_id === "inactive" ? "REVOKED" : "ACTIVE",
        }),
      };
    },
  );
  assert.deepEqual(results.map((row) => row.status), ["unknown", "unknown", "unknown"]);
  assert.equal(toolGrantRetryUsers(results).length, 3);
});

// ── 그룹 ───────────────────────────────────────────────────────────────────

test("only current server-allowed platform groups can be granted", () => {
  assert.equal(isToolGrantGroup("user", allowedGroups), true);
  assert.equal(isToolGrantGroup("admin", allowedGroups), true);
  assert.equal(isToolGrantGroup("user", allowedGroups), true);
  assert.equal(isToolGrantGroup("bg-unknown", allowedGroups), false);
  assert.equal(isToolGrantGroup("AnyCompany", allowedGroups), false);
});

test("groups are shown in plain language as well as by id", () => {
  // ⚠️ `label` 은 **번역 대상이 아니라 데이터예요**(`toolAccess.ts:38-44`). 두 소비자가 값
  // 그대로 필요해요 — `adminGrants.filterAccessGrants` 의 검색 haystack 기본값과,
  // `UserGrantsPanel.tsx` 가 `grantSubjectPresentation` 을 통해 그리는 라벨. 그래서 이 단정은
  // 키 이름 비교로 바꾸지 «않아요»: 값이 바뀌면 한국어로 검색하던 관리자의 결과가 조용히
  // 달라지고, 아직 i18n 이 안 된 화면에는 키 이름이 그려져요.
  assert.equal(toolGrantGroupLabel("user"), "전 회원");
  assert.equal(toolGrantGroupLabel("admin"), "관리자만");
  // 모르는 그룹은 id 를 그대로 — 빈 칸으로 침묵하면 안 돼요.
  assert.equal(toolGrantGroupLabel("finance"), "finance");
  // 그리고 이 값이 «키» 로 새지 않았는지 못박아요 — 새면 위 두 소비자가 조용히 깨져요.
  for (const groupId of ["user", "admin", "finance"]) {
    assert.doesNotMatch(
      toolGrantGroupLabel(groupId),
      /^toolAccess\./,
      "데이터로 남겨야 하는 라벨이 메시지 키로 바뀌었어요",
    );
  }
});

test("every group label key resolves in both locales", () => {
  // 화면에 «번역된» 이름을 그리는 경로예요. 카탈로그에 없는 키를 두면 화면에 키 이름
  // (`toolAccess.group.user`)이 그대로 그려져요 — 빌드는 초록이에요.
  for (const group of TOOL_GRANT_GROUPS) {
    assert.equal(toolGrantGroupLabelKey(group.id), group.labelKey);
    for (const [locale, tree] of [["ko", ko], ["en", en]] as const) {
      const text = translator(tree)(group.labelKey);
      assert.ok(text.trim(), `${locale}/${group.labelKey} 가 비었어요`);
      assert.doesNotMatch(text, /^toolAccess\./, `${locale} 값이 키 이름이에요`);
    }
  }
  assert.equal(translateToolGrantGroup(t, "user"), "전 회원");
  assert.equal(translateToolGrantGroup(t, "admin"), "관리자만");
  // 모르는 그룹은 키가 없으니 id 를 그대로 — 침묵하지 않아요.
  assert.equal(toolGrantGroupLabelKey("finance"), "");
  assert.equal(translateToolGrantGroup(t, "finance"), "finance");
});

// ── 도구 라벨 ──────────────────────────────────────────────────────────────

test("a tool is labelled by asset name, falling back to the operation alone", () => {
  assert.equal(toolLabel("결제 MCP", "transfer"), "결제 MCP · transfer");
  assert.equal(toolLabel("", "transfer"), "transfer");
  assert.equal(toolLabel("결제 MCP", ""), "");
});

// ── 경로·메서드 ────────────────────────────────────────────────────────────

test("grant paths are keyed by (asset_id, operation_id) and are URL-encoded", () => {
  assert.equal(
    toolGrantsPath("asset/1", "get balance"),
    "/api/admin/tools/asset%2F1/get%20balance/grants",
  );
  assert.deepEqual(toolGrantListRequest("a", "b"), {
    method: "GET",
    path: "/api/admin/tools/a/b/grants",
  });
  assert.deepEqual(toolGrantPutRequest("a", "b"), {
    method: "PUT",
    path: "/api/admin/tools/a/b/grants",
  });
});

test("revoking calls DELETE on the subject sub-resource, not a hard delete of the row", () => {
  // 음성 대조 ③ — 회수는 `REVOKED` 기록이에요(ADR-0099 §6.1). 행을 지우는 경로(grantId 로
  // 직접 DELETE)를 쓰면 회수 이력이 사라져요.
  const spec = toolGrantRevokeRequest("asset-1", "transfer", "group", "admin");

  assert.equal(spec.method, "DELETE");
  assert.equal(spec.path, "/api/admin/tools/asset-1/transfer/grants/group/admin");
  // 주체 좌표로 지목해요 — grantId 가 경로에 들어가면 안 돼요.
  assert.doesNotMatch(spec.path, /grant-1|grantId/);
  // 다른 도구의 grant 를 건드리는 경로가 되지 않아야 해요.
  assert.match(spec.path, /^\/api\/admin\/tools\/asset-1\/transfer\/grants\//);
});

test("a principal is revoked on its own sub-resource", () => {
  assert.deepEqual(toolGrantRevokeRequest("asset-1", "transfer", "principal", "user-sub"), {
    method: "DELETE",
    path: "/api/admin/tools/asset-1/transfer/grants/principal/user-sub",
  });
});

// ── 상태 ───────────────────────────────────────────────────────────────────

test("a revoked grant reads as revoked, not as absent", () => {
  const revoked = grantStatusPresentation("REVOKED");

  assert.equal(revoked.tone, "revoked");
  // 문구가 카탈로그로 옮겨갔어도 검사 대상은 여전히 «문장» 이에요 — 키 이름 비교로 바꾸면
  // 「회수됨이라고 말한다」는 계약이 사라져요. 그래서 키를 풀어서 봐요.
  assert.match(t(revoked.labelKey), /회수/);
  assert.match(t(revoked.noteKey), /이력으로 남아/);
  assert.notEqual(revoked.tone, "ok");
  // 배지 글자는 상태 코드가 아니라 번역된 문구예요.
  assert.equal(grantStatusLabel(t, revoked, "REVOKED"), "회수됨");
});

test("an unrecognised status is never a pass", () => {
  // ADR-0037 §4 — 해석하지 못한 상태를 초록으로 그리면 못 본 것을 통과로 만들어요.
  for (const status of ["PENDING", "", "active-ish"]) {
    const presentation = grantStatusPresentation(status);
    assert.notEqual(presentation.tone, "ok", status);
    assert.equal(isGrantActive(grant({ status })), false, status);
  }
  assert.equal(isGrantActive(grant({ status: "ACTIVE" })), true);
  assert.equal(isGrantActive(grant({ status: "active" })), true);
  assert.equal(isGrantActive(grant({ status: "EXPIRED" })), false);

  // 해석하지 못한 «코드가 있는» 상태는 그 코드를 그대로 그려요 — 번역해서 지우면 관리자가
  // 서버가 뭐라고 했는지 알 수 없어요. 코드가 «없을» 때만 「확인 필요」로 말해요.
  const unknown = grantStatusPresentation("FOO");
  assert.equal(unknown.labelKey, "");
  assert.equal(grantStatusLabel(t, unknown, "FOO"), "FOO");
  assert.equal(
    grantStatusLabel(t, grantStatusPresentation(""), ""),
    "확인 필요",
  );
  assert.match(t(unknown.noteKey), /통과로 볼 수 없어요/);
});

test("nobody-can-call is judged on active grants only", () => {
  assert.equal(nobodyCanCall([]), true);
  assert.equal(nobodyCanCall([grant({ status: "REVOKED" })]), true);
  assert.equal(nobodyCanCall([grant({ status: "REVOKED" }), grant({ status: "ACTIVE" })]), false);
  // An observed empty/revoked list cannot explain why access is absent (IA-137).
  assert.match(t(NOBODY_CAN_CALL_MESSAGE_KEY), /부를 수 있는 사람이 없어요/);
  assert.doesNotMatch(t(NOBODY_CAN_CALL_MESSAGE_KEY), /빠진 설정이 아니라|아무에게도 열지 않았다는/);
  assert.doesNotMatch(translator(en)(NOBODY_CAN_CALL_MESSAGE_KEY), /not missing configuration|not opened to anyone/);
});

test("an unobserved grant list is a third state, not nobody-can-call", () => {
  assert.equal(toolGrantListNoticeState([], "unknown"), "unknown");
  assert.equal(toolGrantListNoticeState([], "observed"), "nobody");
  assert.equal(
    toolGrantListNoticeState([grant({ status: "ACTIVE" })], "observed"),
    "none",
  );

  const unknownMessage = t(GRANT_LIST_UNKNOWN_MESSAGE_KEY);
  assert.match(unknownMessage, /관측하지 못/);
  assert.match(unknownMessage, /일부/);

  // ⚠️ 아래 부재 단정은 카탈로그 «값» 을 봐요. 옛 판은 소스 상수를 봤는데, 문구가 JSON 으로
  // 옮겨간 뒤 그 상수는 ASCII 키라서 한국어 정규식이 절대 안 걸려요 — 「항상 통과하는 가드」예요.
  const NOBODY_WORDING = /부를 수 있는 사람이 없어요|아무에게도 열지 않았/;
  // 계측기 먼저 — 이 정규식이 실제로 「아무도 없음」 문구를 잡는지. 못 잡으면 아래가 공허해요.
  assert.match(t(NOBODY_CAN_CALL_MESSAGE_KEY), NOBODY_WORDING);
  // 그리고 «미관측» 문구는 그 단정을 하지 않아야 해요 — 빈 목록을 「권한 없음」으로 확정하는
  // 문장이 여기 오면 관측 실패가 부재로 읽혀요.
  assert.doesNotMatch(unknownMessage, NOBODY_WORDING);
  // en 쪽도 같은 갈림이 필요해요 — 한국어만 보면 영어 화면은 무방비예요.
  const unknownEn = translator(en)(GRANT_LIST_UNKNOWN_MESSAGE_KEY);
  const nobodyEn = translator(en)(NOBODY_CAN_CALL_MESSAGE_KEY);
  assert.notEqual(unknownEn.trim(), "");
  assert.notEqual(unknownEn, nobodyEn, "미관측과 「아무도 없음」이 같은 문장이에요");
});

// ── 회수 문구 ──────────────────────────────────────────────────────────────

test("the button says revoke, never delete", () => {
  assert.equal(t(REVOKE_LABEL_KEY), "회수");

  // ⚠️ 소스 상수(`REVOKE_LABEL_KEY`)는 이제 `"toolAccess.revoke"` 라서 한국어 금지 정규식이
  // 절대 안 걸려요. 카탈로그 값을 봐요 — 그리고 두 로케일 다 봐요.
  const DELETE_WORDING = /삭제|지우/;
  // 계측기 먼저 — 이 정규식이 실제로 「삭제」계열을 잡는지.
  assert.match("행을 삭제해요", DELETE_WORDING);
  assert.match("기록 지우기", DELETE_WORDING);

  assert.doesNotMatch(t(REVOKE_LABEL_KEY), DELETE_WORDING);
  assert.doesNotMatch(translator(en)(REVOKE_LABEL_KEY), /\bdelete\b|\bremove\b/i);
});

test("the revoke confirmation says the row survives as history", () => {
  const message = revokeConfirmMessage(t, grant(), "결제 MCP · transfer");

  assert.match(message, /테스트 사용자/);
  assert.match(message, /결제 MCP · transfer/);
  assert.match(message, /행은 지워지지 않고/);
  assert.match(message, /REVOKED/);
  assert.match(message, /다음 호출부터 바로 막혀요/);
  // 음성 대조 — 「완전히 삭제」로 말하면 화면이 서버 동작을 잘못 설명해요. 문구가 카탈로그에서
  // 조립되니 이 단정은 실물 값을 봐요(`purge-claimed-complete` 는 「완전히 삭제했어요」꼴만
  // 잡고 「영구 삭제」는 안 잡아서, 여기 남겨 두는 게 넓어요).
  assert.doesNotMatch(message, /완전히 삭제|영구 삭제/);
});

test("revoking a group says the delegation TTL delay out loud", () => {
  const message = revokeConfirmMessage(
    t,
    grant({ subjectKind: "group", subjectId: "user", subjectName: "", subjectEmail: "" }),
    "결제 MCP · transfer",
  );

  assert.match(message, /전 회원/);
  assert.match(message, /900초/);
  // 그룹을 「즉시」로 뭉치면 900초 동안 되는 호출을 관리자가 버그로 읽어요.
  assert.doesNotMatch(message, /다음 호출부터 바로/);
  // 계측기 — 사람 행은 그 문장을 «가져야» 해요. 없으면 위 부재 단정이 공허해요.
  assert.match(
    revokeConfirmMessage(t, grant(), "결제 MCP · transfer"),
    /다음 호출부터 바로/,
  );
});

test("a subject is labelled by name, email, then id", () => {
  assert.equal(subjectLabel(t, grant()), "테스트 사용자");
  assert.equal(subjectLabel(t, grant({ subjectName: "" })), "user@example.test");
  assert.equal(subjectLabel(t, grant({ subjectName: "", subjectEmail: "" })), "user-sub");
  assert.equal(
    subjectLabel(t, grant({ subjectKind: "group", subjectId: "admin" })),
    "관리자만 (admin)",
  );
});

// ── 부여 전 고지 ───────────────────────────────────────────────────────────

test("a group grant warns about current and future members", () => {
  const message = toolGrantBlastRadius(t, "결제 MCP · transfer", {
    kind: "group",
    groupLabel: "전 회원",
    memberCount: 12,
  });

  assert.match(message, /12명/);
  assert.match(message, /앞으로 이 그룹에 들어오는 모든 사람/);
  assert.match(message, /이 도구 하나에만 닿아요/);
});

test("a person grant does not borrow the group wording", () => {
  const message = toolGrantBlastRadius(t, "결제 MCP · transfer", { kind: "principal" });

  assert.match(message, /이 사람 한 명에게/);
  assert.doesNotMatch(message, /앞으로 이 그룹에 들어오는/);
  assert.doesNotMatch(message, /900초/);
});

// ── 정렬 ───────────────────────────────────────────────────────────────────

test("active subjects come first and revoked ones sink to the bottom", () => {
  // 회수된 행이 첫 줄이면 목록이 「이 도구는 열려 있다」로 잘못 읽혀요.
  const sorted = sortToolGrants([
    grant({ grantId: "r", status: "REVOKED", subjectName: "가나" }),
    grant({ grantId: "u", status: "PENDING", subjectName: "다라" }),
    grant({ grantId: "a", status: "ACTIVE", subjectName: "마바" }),
    grant({ grantId: "e", status: "EXPIRED", subjectName: "사아" }),
  ]);

  assert.deepEqual(
    sorted.map((item) => item.grantId),
    ["a", "u", "e", "r"],
  );
});

test("groups are listed before individuals, then by Korean collation", () => {
  const sorted = sortToolGrants([
    grant({ grantId: "p2", subjectName: "하늘" }),
    grant({ grantId: "g", subjectKind: "group", subjectId: "user" }),
    grant({ grantId: "p1", subjectName: "가람" }),
  ]);

  assert.deepEqual(
    sorted.map((item) => item.grantId),
    ["g", "p1", "p2"],
  );
});

test("sorting is keyed on a locale-independent value, not on the displayed label", () => {
  // ⚠️ 옛 `sortToolGrants` 는 `subjectLabel(...)` 을 `localeCompare(…, "ko")` 로 비교했어요.
  // 그러면 «같은 데이터가 화면 언어에 따라 다른 순서» 로 보여요. 정렬 키는 그룹 id 와
  // 이름·이메일·sub 뿐이어야 해요.
  assert.equal(subjectSortKey(grant({ subjectKind: "group", subjectId: "user" })), "user");
  assert.equal(subjectSortKey(grant({ subjectKind: "group", subjectId: "admin" })), "admin");
  assert.equal(subjectSortKey(grant()), "테스트 사용자");
  assert.equal(subjectSortKey(grant({ subjectName: "" })), "user@example.test");

  // 그룹 정렬 키가 «번역된 라벨» 이면 안 돼요 — 두 로케일에서 라벨이 다르니까요.
  for (const groupId of ["user", "admin"]) {
    const key = subjectSortKey(grant({ subjectKind: "group", subjectId: groupId }));
    assert.notEqual(key, translateToolGrantGroup(t, groupId));
    assert.notEqual(key, translator(en)(toolGrantGroupLabelKey(groupId)));
  }
});

test("sorting does not mutate the array it was given", () => {
  const grants = [grant({ grantId: "revoked", status: "REVOKED" }), grant({ grantId: "active" })];

  sortToolGrants(grants);

  assert.deepEqual(
    grants.map((item) => item.grantId),
    ["revoked", "active"],
  );
});

test("no user-facing message carries literal markdown", () => {
  // 화면은 문자열을 그대로 렌더해요 — `**강조**` 를 남기면 별표가 그대로 보여요.
  const messages = [
    t(NOBODY_CAN_CALL_MESSAGE_KEY),
    t(GRANT_LIST_UNKNOWN_MESSAGE_KEY),
    revokeConfirmMessage(t, grant(), "결제 MCP · transfer"),
    revokeConfirmMessage(t, grant({ subjectKind: "group", subjectId: "user" }), "결제 MCP"),
    toolGrantBlastRadius(t, "결제 MCP · transfer", { kind: "principal" }),
    toolGrantBlastRadius(t, "결제 MCP · transfer", {
      kind: "group",
      groupLabel: "전 회원",
      memberCount: 3,
    }),
    ...TOOL_GRANT_GROUPS.map((group) => group.label),
    ...TOOL_GRANT_GROUPS.map((group) => t(group.labelKey)),
    t(grantStatusPresentation("REVOKED").noteKey),
    t(grantStatusPresentation("EXPIRED").noteKey),
    t(grantStatusPresentation("PENDING").noteKey),
    // 함수를 안 거치는 문구도 화면에 그대로 나가요 — 이 갈래 전체를 훑어요.
    ...values(ko, "toolAccess"),
    ...values(en, "toolAccess"),
  ];

  // 계측기 — 목록이 비면 아래 루프가 공허하게 통과해요.
  assert.ok(messages.length > 20, `검사 대상이 ${messages.length}개뿐이에요`);
  for (const message of messages) {
    assert.doesNotMatch(message, /\*\*/, message);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// IA-113 — 검색·초기 선택·페이지네이션·3탭·Agent 축.
// ═══════════════════════════════════════════════════════════════════════════

function tool(name: string, over: Partial<ToolDriftEntry> = {}): ToolDriftEntry {
  return {
    tool_name: name,
    state: "ACTIVE",
    sensitivity: "READ",
    sensitivity_source: null,
    callable_now: null,
    callable_groups: null,
    previous_sensitivity: null,
    baseline: { description: "", fields: {}, required: [] },
    observed: { description: "", fields: {}, required: [] },
    diff: null,
    description_changed: false,
    reappeared: false,
    first_seen_at: "",
    last_seen_at: "",
    state_since: "",
    target: { kind: "none", name: null, basis: "unknown_sensitivity", observed: false },
    pending_change: null,
    ...over,
  };
}

function driftAsset(over: Partial<AssetToolDrift> = {}): AssetToolDrift {
  return {
    asset_key: "key",
    record_id: "rec",
    asset_name: "MCP",
    check_status: "ok",
    registered_at: null,
    last_checked_at: null,
    check_error: null,
    counts: { DISCOVERED: 0, ACTIVE: 0, CHANGED: 0, MISSING: 0, RETIRED: 0 },
    has_drift: false,
    target_mode: "deployed",
    tools: [],
    ...over,
  };
}

function binding(over: Partial<ToolAgentBinding> = {}): ToolAgentBinding {
  return {
    agent_record_id: "agent-1",
    asset_id: "asset-1",
    asset_version: "1.0.0",
    operation_id: "op",
    gateway_id: "gw",
    gateway_target_name: "asset-1",
    gateway_action: "asset-1___op",
    approval_state: "APPROVED",
    desired_state: "ALLOWED",
    effective_state: "ACTIVE",
    policy_revision: 1,
    created_by: "admin",
    updated_by: "admin",
    sensitivity: "READ",
    request_justification: "",
    ...over,
  };
}

test("MCP search matches name and record id, empty query keeps every asset", () => {
  const assets = [
    driftAsset({ record_id: "a", asset_name: "주문 MCP" }),
    driftAsset({ record_id: "b", asset_name: "고객 CRM" }),
  ];
  assert.deepEqual(filterDriftAssets(assets, "주문").map((a) => a.record_id), ["a"]);
  assert.deepEqual(filterDriftAssets(assets, "b").map((a) => a.record_id), ["b"]);
  assert.deepEqual(filterDriftAssets(assets, "   ").map((a) => a.record_id), ["a", "b"]);
});

test("tool search matches the operation name and empty query keeps every tool", () => {
  const tools = [tool("list_orders"), tool("cancel_order")];
  assert.deepEqual(filterToolEntries(tools, "cancel").map((t) => t.tool_name), ["cancel_order"]);
  assert.deepEqual(filterToolEntries(tools, "").length, 2);
});

function searchAssets(): AssetToolDrift[] {
  return [
    driftAsset({
      record_id: "rec-41",
      asset_name: "payment-settlement-mcp",
      tools: [tool("get_invoice"), tool("refund_charge")],
    }),
    driftAsset({
      record_id: "rec-72",
      asset_name: "accounting-mcp",
      tools: [tool("archive_invoice"), tool("close_period")],
    }),
    driftAsset({
      record_id: "rec-93",
      asset_name: "customer-directory",
      tools: [tool("lookup_contact")],
    }),
    driftAsset({ record_id: "rec-04", asset_name: "empty-mcp" }),
  ];
}

test("unified search keeps MCPs containing matching tools and filters their tools", () => {
  const assets = searchAssets();
  for (const [query, expectedIds, expectedTools] of [
    ["  GET_INVOICE  ", ["rec-41"], ["get_invoice"]],
    ["invoice", ["rec-41", "rec-72"], ["get_invoice"]],
    ["archive_invoice", ["rec-72"], []],
  ] as const) {
    assert.deepEqual(filterDriftAssets(assets, query).map((a) => a.record_id), expectedIds, query);
    assert.deepEqual(
      filterToolEntries(assets[0].tools, query, assets[0]).map((t) => t.tool_name),
      expectedTools,
      query,
    );
  }
});

test("unified search by MCP name or record id shows all of that MCP's tools", () => {
  const assets = searchAssets();
  for (const query of ["  PAYMENT-SETTLEMENT  ", "REC-41"]) {
    assert.deepEqual(filterDriftAssets(assets, query).map((a) => a.record_id), ["rec-41"], query);
    assert.deepEqual(
      filterToolEntries(assets[0].tools, query, assets[0]).map((t) => t.tool_name),
      ["get_invoice", "refund_charge"],
      query,
    );
    assert.deepEqual(filterToolEntries(assets[1].tools, query, assets[1]), [], query);
  }
  assert.deepEqual(filterDriftAssets(assets, "empty-mcp").map((a) => a.record_id), ["rec-04"]);
  assert.deepEqual(filterToolEntries(assets[3].tools, "empty-mcp", assets[3]), []);
});

test("unified search returns no matches and restores all rows for empty or whitespace queries", () => {
  const assets = searchAssets();
  const snapshot = structuredClone(assets);
  assert.deepEqual(filterDriftAssets(assets, "unmatched-query"), []);
  assert.deepEqual(filterToolEntries(assets[0].tools, "unmatched-query", assets[0]), []);
  for (const query of ["", " \t\n "]) {
    assert.deepEqual(filterDriftAssets(assets, query).map((a) => a.record_id), [
      "rec-41", "rec-72", "rec-93", "rec-04",
    ]);
    assert.deepEqual(
      filterToolEntries(assets[0].tools, query, assets[0]).map((t) => t.tool_name),
      ["get_invoice", "refund_charge"],
    );
  }
  assert.deepEqual(assets, snapshot, "search must preserve the original assets and tool order");
});

test("the selector passes MCP context to search and keeps selection independent of filtered rows", () => {
  const client = readFileSync(
    new URL("../components/admin/tool-access/ToolAccessClient.tsx", import.meta.url),
    "utf8",
  );
  assert.match(client, /filterToolEntries\(tools, assetQuery, asset\)/);
  assert.match(client, /assets\.find\(\(item\) => item\.record_id === activeAssetId\)/);
  assert.match(client, /tools\.find\(\(tool\) => tool\.tool_name === activeToolName\)/);
  // Search wiring and selection locking exercised by the real handlers in adminAccessInteractions.
  assert.match(client, /onChange=\{\(event\) => onQuery\(event\.target\.value\)\}/);
});

test("initial MCP selection uses the newest immutable registered_at, tie-broken by id", () => {
  const assets = [
    driftAsset({ record_id: "old", registered_at: "2026-08-12T01:00:00Z" }),
    driftAsset({ record_id: "new", registered_at: "2026-09-19T01:00:00Z" }),
    driftAsset({ record_id: "mid", registered_at: "2026-09-01T01:00:00Z" }),
  ];
  assert.equal(initialDriftAssetId(assets), "new");

  // 동률이면 record_id 오름차순.
  const tie = [
    driftAsset({ record_id: "zeta", registered_at: "2026-09-19T01:00:00Z" }),
    driftAsset({ record_id: "alpha", registered_at: "2026-09-19T01:00:00Z" }),
  ];
  assert.equal(initialDriftAssetId(tie), "alpha");
  assert.equal(initialDriftAssetId([]), "");
});

test("registered_at is never faked from updated_at or last_checked_at; unobserved falls back to id", () => {
  // 등록일 미관측이면 순서를 추정하지 않고 record_id 오름차순 결정적 임시 선택만 해요.
  const unobserved = [
    driftAsset({ record_id: "z", last_checked_at: "2026-09-21T00:00:00Z" }),
    driftAsset({ record_id: "a", last_checked_at: "2026-09-20T00:00:00Z" }),
  ];
  assert.equal(anyRegisteredAtObserved(unobserved), false);
  assert.equal(initialDriftAssetId(unobserved), "a");

  // 하나라도 등록일을 관측했으면 관측된 것 중에서만 최신을 골라요(미관측은 후보에서 제외).
  const mixed = [
    driftAsset({ record_id: "observed", registered_at: "2026-08-01T00:00:00Z" }),
    driftAsset({ record_id: "blank", registered_at: null }),
  ];
  assert.equal(anyRegisteredAtObserved(mixed), true);
  assert.equal(initialDriftAssetId(mixed), "observed");
  assert.equal(hasObservedRegisteredAt(mixed[0]), true);
  assert.equal(hasObservedRegisteredAt(mixed[1]), false);
});

test("deep link takes priority over the initial selection and flags a missing linked asset", () => {
  const assets = [
    driftAsset({ record_id: "new", registered_at: "2026-09-19T01:00:00Z" }),
    driftAsset({ record_id: "old", registered_at: "2026-08-12T01:00:00Z" }),
  ];
  assert.deepEqual(resolveSelectedAssetId(assets, "old"), { assetId: "old", linkedMissing: false });
  // 링크가 가리킨 자산이 없으면 초기 선택으로 폴백하고 missing 을 알려요.
  assert.deepEqual(resolveSelectedAssetId(assets, "ghost"), { assetId: "new", linkedMissing: true });
  // 링크 없으면 초기 선택, missing 아님.
  assert.deepEqual(resolveSelectedAssetId(assets, ""), { assetId: "new", linkedMissing: false });
  // 빈 목록에 유령 링크는 missing 으로 과장하지 않아요.
  assert.deepEqual(resolveSelectedAssetId([], "ghost"), { assetId: "", linkedMissing: false });
});

test("deep-linked tool wins only when present, otherwise no tool is preselected", () => {
  const tools = [tool("list_orders"), tool("cancel_order")];
  assert.equal(resolveSelectedToolName(tools, "cancel_order"), "cancel_order");
  assert.equal(resolveSelectedToolName(tools, "ghost"), "");
  assert.equal(resolveSelectedToolName(tools, ""), "");
});

test("client pagination clamps out-of-range pages and reports the filtered total", () => {
  const rows = Array.from({ length: 19 }, (_, i) => i);
  const page0 = paginateRows(rows, 0);
  assert.equal(TOOL_ACCESS_PAGE_SIZE, 8);
  assert.equal(page0.total, 19);
  assert.equal(page0.pageCount, 3);
  assert.deepEqual(page0.rows, [0, 1, 2, 3, 4, 5, 6, 7]);
  // 범위를 넘으면 마지막 페이지로 당겨요.
  const clamped = paginateRows(rows, 9);
  assert.equal(clamped.page, 2);
  assert.deepEqual(clamped.rows, [16, 17, 18]);
  // 빈 목록도 페이지 1개.
  assert.equal(paginateRows([], 3).pageCount, 1);
});

test("server pagination trusts the server total and converts 1-based page to 0-based", () => {
  const page = serverPage([1, 2, 3], 19, 2);
  assert.equal(page.total, 19);
  assert.equal(page.pageCount, 3);
  assert.equal(page.page, 1); // 1-based 2 → 0-based 1
  // 서버가 범위를 넘는 페이지를 주면 마지막으로 당겨요.
  assert.equal(serverPage([], 8, 5).page, 0);
});

test("group tab offers only the current server-allowed groups", () => {
  assert.deepEqual(selectableToolGrantGroups(), []);
  assert.deepEqual(selectableToolGrantGroups(allowedGroups), ["user", "admin"]);
});

test("agent binding tone and revocability never read an unknown combo as active", () => {
  assert.equal(toolAgentBindingTone(binding()), "active");
  assert.equal(isToolAgentBindingActive(binding()), true);
  assert.equal(isToolAgentBindingRevocable(binding()), true);

  assert.equal(toolAgentBindingTone(binding({ approval_state: "REQUESTED" })), "pending");
  assert.equal(isToolAgentBindingActive(binding({ approval_state: "REQUESTED" })), false);

  assert.equal(toolAgentBindingTone(binding({ desired_state: "REVOKED" })), "unknown");
  assert.equal(isToolAgentBindingRevocable(binding({ desired_state: "REVOKED" })), true);
  assert.equal(toolAgentBindingTone(binding({ desired_state: "REVOKED", effective_state: "REVOKED" })), "revoked");
  assert.equal(isToolAgentBindingRevocable(binding({ desired_state: "REVOKED", effective_state: "REVOKED" })), false);

  assert.equal(toolAgentBindingTone(binding({ approval_state: "REJECTED" })), "rejected");
  // REJECTED + ALLOWED 도 rejected 로 갈라요 — 활성으로 보지 않아요.
  assert.equal(isToolAgentBindingActive(binding({ approval_state: "REJECTED" })), false);
});

test("3 tabs are group, principal, agent in order", () => {
  assert.deepEqual([...TOOL_ACCESS_TABS], ["group", "principal", "agent"]);
});

test("agent revoke snapshots exact-version coordinates and submits once per active binding", async () => {
  const rows = [
    binding({ agent_record_id: "a", asset_version: "1.0.0" }),
    binding({ agent_record_id: "b", asset_version: "2.0.0" }),
  ];
  const calls: string[] = [];
  let inFlight = 0;
  const results = await submitToolAgentRevocations(
    [...rows, rows[0]], // 중복 제출도 한 번만.
    async (b) => {
      assert.equal(++inFlight, 1);
      calls.push(`${b.agent_record_id}@${b.asset_version}`);
      rows[1].asset_version = "edited-during-submit"; // 큐에 든 좌표는 스냅샷이라 안 바뀌어요.
      await Promise.resolve();
      inFlight--;
      return { ...b, desired_state: "REVOKED", effective_state: "UNKNOWN",
        shared_policy_provisioning: { ok: true, verdict: "provisioned", warnings: [] },
      } as AgentToolBindingMutation;
    },
  );
  assert.deepEqual(calls, ["a@1.0.0", "b@2.0.0"]);
  assert.deepEqual(results.map((r) => r.status), ["revoked", "revoked"]);
  assert.deepEqual(toolAgentRevokeRetryTargets(results), []);
});

test("agent revoke keeps only failed/unknown selected and treats mismatched responses as unknown", async () => {
  const rows = ["ok", "denied", "network", "mismatch"].map((id) =>
    binding({ agent_record_id: id }),
  );
  const results = await submitToolAgentRevocations(rows, async (b) => {
    if (b.agent_record_id === "denied") throw Object.assign(new Error("Forbidden"), { status: 403 });
    if (b.agent_record_id === "network") throw new TypeError("Failed to fetch");
    if (b.agent_record_id === "mismatch") return { ...b, desired_state: "ALLOWED" } as AgentToolBinding;
    return { ...b, desired_state: "REVOKED", effective_state: "UNKNOWN",
        shared_policy_provisioning: { ok: true, verdict: "provisioned", warnings: [] },
      } as AgentToolBindingMutation;
  });
  assert.deepEqual(results.map((r) => r.status), ["revoked", "failed", "unknown", "unknown"]);
  assert.deepEqual(
    toolAgentRevokeRetryTargets(results).map((b) => b.agent_record_id),
    ["denied", "network", "mismatch"],
  );
});

test("agent revoke cancellation marks queued rows not_sent without declaring success", async () => {
  const rows = ["a", "b", "c"].map((id) => binding({ agent_record_id: id }));
  let current = true;
  const calls: string[] = [];
  const results = await submitToolAgentRevocations(
    rows,
    async (b) => {
      calls.push(b.agent_record_id);
      current = false;
      return { ...b, desired_state: "REVOKED", effective_state: "UNKNOWN",
        shared_policy_provisioning: { ok: true, verdict: "provisioned", warnings: [] },
      } as AgentToolBindingMutation;
    },
    () => current,
  );
  assert.deepEqual(calls, ["a"]);
  assert.deepEqual(results.map((r) => r.status), ["revoked", "not_sent", "not_sent"]);
});

test("refreshed revoked/unknown bindings remain retryable until shared policy removal is observed", async () => {
  const pending = binding({ desired_state: "REVOKED", effective_state: "UNKNOWN" });
  assert.equal(toolAgentBindingTone(pending), "unknown");
  assert.equal(isToolAgentBindingRevocable(pending), true);
  const withoutEvidence = await submitToolAgentRevocations([pending], async () => pending as AgentToolBinding);
  assert.equal(withoutEvidence[0].status, "unknown");
  assert.equal(toolAgentRevokeRetryTargets(withoutEvidence).length, 1);
  const stillProvisioning = await submitToolAgentRevocations([pending], async () => ({
    ...pending, shared_policy_provisioning: { ok: false, verdict: "provisioning", warnings: [] },
  }) as AgentToolBindingMutation);
  assert.equal(stillProvisioning[0].status, "unknown");
  const confirmed = await submitToolAgentRevocations([pending], async () => ({
    ...pending, shared_policy_provisioning: { ok: true, verdict: "provisioned", warnings: [] },
  }) as AgentToolBindingMutation);
  assert.equal(confirmed[0].status, "revoked");
  assert.equal(toolAgentRevokeRetryTargets(confirmed).length, 0);
});

// ── 카탈로그 키 (redesign + IA-106) ─────────────────────────────────────────

test("the redesign catalog keys resolve in both locales and carry no literal markdown", () => {
  const keys = [
    "toolAccess.redesign.mcpSearchLabel",
    "toolAccess.redesign.mcpSearchPlaceholder",
    "toolAccess.redesign.registeredAtUnobserved",
    "toolAccess.redesign.tabs.group",
    "toolAccess.redesign.tabs.principal",
    "toolAccess.redesign.tabs.agent",
    "toolAccess.redesign.groupPlatformOnlyNote",
    "toolAccess.redesign.totalCount",
    "toolAccess.redesign.totalUnknown",
    "toolAccess.redesign.prevPage",
    "toolAccess.redesign.nextPage",
    "toolAccess.redesign.pageIndicator",
    "toolAccess.redesign.revokeConfirmTitle",
    "toolAccess.redesign.revokeConfirmQuestion",
    "toolAccess.redesign.cancel",
    "toolAccess.redesign.revoke",
    "toolAccess.redesign.agent.listTitle",
    "toolAccess.redesign.agent.status.active",
    "toolAccess.redesign.agent.status.pending",
    "toolAccess.redesign.agent.undeclared",
    "toolAccess.redesign.agent.addTitle",
    "toolAccess.redesign.agent.approveSelected",
  ];
  for (const [, tree] of [["ko", ko], ["en", en]] as const) {
    const translate = translator(tree);
    for (const key of keys) {
      const text = translate(key);
      assert.ok(text.trim(), `${key} 가 비었어요`);
      assert.doesNotMatch(text, /^toolAccess\./, `${key} 값이 키 이름이에요`);
      assert.doesNotMatch(text, /\*\*/, key);
    }
  }
  assert.match(t("toolAccess.redesign.groupPlatformOnlyNote"), /현재 구성원/);
  assert.match(translator(en)("toolAccess.redesign.groupPlatformOnlyNote"), /current members/);
});

test("the three IA-106 toolAuthorization keys resolve in both locales", () => {
  for (const key of [
    "toolAuthorization.counts.total",
    "toolAuthorization.search.scopeLabel",
    "toolAuthorization.requesterUnverifiable",
  ]) {
    for (const [locale, tree] of [["ko", ko], ["en", en]] as const) {
      const text = translator(tree)(key);
      assert.ok(text.trim(), `${locale}/${key} 가 비었어요`);
      assert.doesNotMatch(text, /^toolAuthorization\./, `${locale}/${key} 값이 키 이름이에요`);
    }
  }
});
