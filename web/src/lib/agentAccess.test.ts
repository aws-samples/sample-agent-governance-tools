import assert from "node:assert/strict";
import test from "node:test";
import type { AgentInvokeAuthorization, CognitoUser } from "./api.ts";
import { agentAccessRows, buildInvokeAuthorizationSave, buildInvokeAuthorizationRevoke,
  diffDesiredAgainstServer, groupsStillGranting, selectableInvokeGroups,
  filterAgentAccessRows, paginateAgentAccessRows, saveAgentAccessChange } from "./agentAccess.ts";

function auth(over: Partial<AgentInvokeAuthorization> = {}): AgentInvokeAuthorization {
  return { agent_id: "agent", owner_principal_id: "owner", allowed_principals: [],
    allowed_groups: [], available_groups: ["user", "admin"], default_effect: "DENY",
    updated_by: "admin", updated_at: "", ...over };
}
const user: CognitoUser = { sub: "person", email: "person@example.invalid", name: "Person",
  team: "Display only", groups: ["user"], status: "CONFIRMED", mfa_enabled: false };

test("owner is fixed, deduplicated and group members do not inflate caller totals", () => {
  const rows = agentAccessRows(auth({ allowed_principals: ["owner", "person", "person"], allowed_groups: ["user", "user"] }), new Map([[user.sub, user]]));
  assert.deepEqual(rows.map((r) => [r.kind, r.id]), [["owner", "owner"], ["principal", "person"], ["group", "user"]]);
  assert.equal(filterAgentAccessRows(rows, "PERSON@EXAMPLE").length, 1);
  assert.equal(filterAgentAccessRows(rows, "Members", () => "All members")[0].kind, "group");
});

test("group candidates and inherited access use the current server-advertised platform groups", () => {
  assert.deepEqual(selectableInvokeGroups(["user", "admin", "user", "bg-new"]), ["user", "admin"]);
  assert.deepEqual(selectableInvokeGroups([]), []);
  assert.deepEqual(groupsStillGranting(user, ["user", "bg-new"], ["user", "admin"]), ["user"]);
  assert.deepEqual(groupsStillGranting(user, ["user"], []), []);
});

test("adding callers preserves unrelated historical entries and excludes owner and unsupported new groups", () => {
  const before = auth({ allowed_principals: ["owner", "existing"], allowed_groups: ["legacy"] });
  assert.deepEqual(buildInvokeAuthorizationSave(before, ["person", "owner", "person"], ["admin", "bg-new"], ["user", "admin"]), {
    allowed_principals: ["existing", "person"], allowed_groups: ["legacy", "admin"],
  });
});

test("bulk revoke removes only selected callers and retains unrelated grants", () => {
  const before = auth({ allowed_principals: ["one", "other"], allowed_groups: ["user", "legacy"] });
  assert.deepEqual(buildInvokeAuthorizationRevoke(before, [{ kind: "owner", id: "owner" }, { kind: "principal", id: "one" }, { kind: "group", id: "user" }]), {
    allowed_principals: ["other"], allowed_groups: ["legacy"],
  });
});

test("pagination uses eight entries and clamps stale page selection", () => {
  const rows = agentAccessRows(auth({ allowed_principals: Array.from({ length: 10 }, (_, i) => `p${i}`) }), new Map());
  const page = paginateAgentAccessRows(rows, 99);
  assert.equal(page.total, 11); assert.equal(page.page, 1); assert.equal(page.rows.length, 3);
});

test("fresh read, one PUT and independent read-back recover a lost write response", async () => {
  let server = auth({ allowed_principals: ["concurrent-addition"] });
  const calls: string[] = [];
  const result = await saveAgentAccessChange("agent", { kind: "add", principals: ["person"], groups: ["user"] }, {
    get: async () => { calls.push("GET"); return server; },
    put: async (_id, body) => { calls.push("PUT"); server = { ...server, ...body }; throw new Error("response lost"); },
  });
  assert.deepEqual(calls, ["GET", "PUT", "GET"]);
  assert.equal(result.status, "observed");
  if (result.status === "observed") assert.deepEqual(result.authorization.allowed_principals, ["concurrent-addition", "person"]);
});

test("unreadable current state or group options prevents any write", async () => {
  for (const get of [async () => { throw new Error("offline"); }, async () => auth({ available_groups: undefined })]) {
    let writes = 0;
    const result = await saveAgentAccessChange("agent", { kind: "add", principals: ["person"], groups: [] }, {
      get, put: async () => { writes++; return auth(); },
    });
    assert.equal(result.status, "not_saved"); assert.equal(writes, 0);
  }
});

test("successful PUT does not replace an unavailable or unchanged read-back", async () => {
  let reads = 0;
  const unknown = await saveAgentAccessChange("agent", { kind: "add", principals: ["person"], groups: [] }, {
    get: async () => { if (reads++) throw new Error("offline"); return auth(); },
    put: async (_id, body) => ({ ...auth(), ...body }),
  });
  assert.equal(unknown.status, "unknown");
  const unchanged = await saveAgentAccessChange("agent", { kind: "add", principals: ["person"], groups: [] }, {
    get: async () => auth(), put: async (_id, body) => ({ ...auth(), ...body }),
  });
  assert.equal(unchanged.status, "observed");
  if (unchanged.status === "observed") assert.deepEqual(diffDesiredAgainstServer(unchanged.authorization, ["person"], [], [], []).unreflectedPrincipals, ["person"]);
});
