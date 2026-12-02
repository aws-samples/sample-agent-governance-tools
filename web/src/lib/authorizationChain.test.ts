import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ACTION_LABEL_KEYS,
  AUTHORIZATION_COLUMNS,
  CHAIN_LAYERS,
  DEFAULT_SORT,
  EMPTY_AUTHORIZATION_FILTERS,
  defaultAuthorizationFilters,
  actionLabel,
  agentColumnLabel,
  agentColumnNote,
  agentLabel,
  assetStateBadges,
  assetLabel,
  blastRadiusMessage,
  chainApprovalMessage,
  chainApprovalTone,
  defaultGrantPrincipal,
  isActionable,
  layerMessage,
  liftObservationForRequester,
  layerTone,
  nextAction,
  progressFilled,
  progressSteps,
  requesterLabel,
  requesterName,
  changeAuthorizationQuery,
  authorizationDateParts,
  authorizationRequestObservationKey,
  authorizationMutationAffectsRow,
  validRequesterDiagnosis,
  validateAuthorizationDates,
  sortRequests,
  sortRows,
  stepFor,
  toggleSort,
} from "./authorizationChain.ts";
import {
  authorizationRequestQuery,
  authorizationPageBounds,
} from "./api/authorizationRequestQuery.ts";
import type { SortKey, Translate, AuthorizationQueryState } from "./authorizationChain.ts";
import type {
  AuthorizationRequestRow,
  AuthorizationRequestDiagnosis,
  ChainApprovalResult,
  ChainLayerStatus,
} from "./api/authorizationRequests.ts";

const toolAuthorizationClientSource = readFileSync(
  new URL("../components/admin/authorization/ToolAuthorizationClient.tsx", import.meta.url),
  "utf8",
);
const authorizationRequestApiSource = readFileSync(
  new URL("./api/authorizationRequests.ts", import.meta.url), "utf8",
);

// ─────────────────────────────────────────────────────────────────────────────
// 실물 카탈로그 번역기 — **키 이름을 돌려주는 stub 을 쓰지 않아요.**
//
// 이 모듈의 문구는 `messages/ko/authorization.json` 으로 옮겨갔고 함수들은 `t` 를 첫 인자로
// 받아요. 여기서 `(key) => key` 같은 stub 을 쓰면 아래 «문장» 단정 전부가 공허하게 통과해요 —
// 키 이름은 문장이 무엇을 말하는지에 대해 아무 말도 하지 않아요. 그래서 실물 ko 카탈로그를
// 읽어 풀어요.
//
// 없는 키는 **던져요.** 키가 개명됐는데 조용히 빈 문자열로 통과하면 그게 다시 무력화예요.
// ─────────────────────────────────────────────────────────────────────────────

const koAuthorization = JSON.parse(
  readFileSync(new URL("../../messages/ko/authorization.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

/** 점 표기 경로로 실물 ko 카탈로그의 값을 읽어요. 없으면 던져요. */
function catalogValue(key: string): string {
  let node: unknown = koAuthorization;
  for (const segment of key.split(".")) {
    if (node === null || typeof node !== "object") {
      node = undefined;
      break;
    }
    node = (node as Record<string, unknown>)[segment];
  }
  if (node === undefined) {
    throw new Error(`messages/ko/authorization.json 에 «${key}» 가 없어요`);
  }
  if (typeof node !== "string") {
    throw new Error(`messages/ko/authorization.json 의 «${key}» 가 문자열이 아니에요`);
  }
  return node;
}

const t: Translate = (key, values) => {
  const raw = catalogValue(key);
  // plural/select 는 이 헬퍼가 풀지 못해요. 조용히 원문을 남기면 「문장이 이렇게 나온다」는
  // 단정이 거짓으로 통과해요 — 그래서 만나면 던져요.
  if (/\{\s*\w+\s*,\s*(?:plural|select|selectordinal)\b/.test(raw)) {
    throw new Error(`«${key}» 는 ICU plural/select 라 이 테스트 헬퍼가 풀 수 없어요`);
  }
  return raw.replace(/\{(\w+)\}/g, (whole, name: string) =>
    values !== undefined && name in values ? String(values[name]) : whole,
  );
};

/** namespace 하위 트리의 모든 문자열 값. 카탈로그를 대상으로 «금지» 를 걸 때 써요. */
function namespaceValues(prefix: string): string[] {
  let node: unknown = koAuthorization;
  for (const segment of prefix.split(".")) {
    node = (node as Record<string, unknown>)[segment];
  }
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      found.push(value);
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const child of Object.values(value as Record<string, unknown>)) walk(child);
    }
  };
  walk(node);
  if (found.length === 0) throw new Error(`«${prefix}» 하위에 문자열이 없어요`);
  return found;
}

/** 금지 검사기. 값 목록 중 하나라도 걸리면 참이에요. */
function bannedIn(values: readonly string[], banned: RegExp): boolean {
  return values.some((value) => banned.test(value));
}

/** 진행선 두 칸이 «화면에 그리는» 문구 — 제목과 설명 전부예요. */
function chainLayerCopy(): string[] {
  return CHAIN_LAYERS.flatMap((item) => [t(item.titleKey), t(item.hintKey)]);
}

/** 조작 라벨 전부 — 표를 직접 인덱싱하지 않고 공개 함수로 풀어요. */
function actionLabels(): string[] {
  return Object.keys(ACTION_LABEL_KEYS).map((action) =>
    actionLabel(t, action as keyof typeof ACTION_LABEL_KEYS),
  );
}

function step(
  over: Partial<ChainLayerStatus> & Pick<ChainLayerStatus, "layer">,
): ChainLayerStatus {
  return { state: "SATISFIED", reason: "", detail: {}, ...over };
}

/** 목록 응답의 ⑦층 — 서버는 ④칸이 차면 항상 이 모양으로 보내요. 목록에서는 확정하지 않아요. */
function deferredGrantStep(): ChainLayerStatus {
  return step({
    layer: "human_grant",
    state: "UNKNOWN",
    reason: "deferred_to_row_expand",
  });
}

function row(over: Partial<AuthorizationRequestRow> = {}): AuthorizationRequestRow {
  return {
    agentId: "agent-1",
    agentName: "user-info-bot",
    agentVersion: "1.0.0",
    agentFound: true,
    assetId: "asset-1",
    assetName: "사용자 테이블 MCP",
    assetObservation: "observed",
    assetFound: true,
    assetApproved: true,
    assetVersion: "1.0.0",
    assetCurrentVersion: "1.0.0",
    operationId: "update_user",
    gatewayAction: "user-table___update_user",
    sensitivity: "UPDATE",
    sensitivityStatus: "observed",
    sensitivityReason: "",
    sensitivitySource: "name_guess",
    approvalState: "APPROVED",
    effectiveState: "ACTIVE",
    requestedBy: "user-sub",
    requestedByName: "테스트 신청자",
    requestedByEmail: "user@example.test",
    requesterObservation: "RESOLVED",
    requestedAt: "2026-08-20T01:00:00Z",
    approvedAt: "2026-08-21T01:00:00Z",
    requestJustification: "사용자 정보 정정",
    upstreamReady: true,
    steps: [step({ layer: "tool_binding" }), step({ layer: "human_grant" })],
    ...over,
  };
}

/** 승인 대기 중인 신청 — ④칸이 비어 있고 ⑦칸이 같은 사유를 물려받은 모양이에요. */
function requestedRow(
  over: Partial<AuthorizationRequestRow> = {},
): AuthorizationRequestRow {
  return row({
    approvalState: "REQUESTED",
    upstreamReady: false,
    steps: [
      step({ layer: "tool_binding", state: "MISSING", reason: "binding_requested" }),
      step({ layer: "human_grant", state: "MISSING", reason: "binding_requested" }),
    ],
    ...over,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 계측기 먼저 — 이 파일의 «문장» 단정은 전부 위 번역기를 통과해요. 번역기가 키 이름이나 빈
// 문자열을 돌려주면 아래 전부가 공허하게 통과하니, 그것부터 확인해요
// (AGENTS.md 「Validate the measuring instrument before trusting the measurement」).
// ─────────────────────────────────────────────────────────────────────────────

test("negative control: the test translator resolves real sentences, not key names", () => {
  const satisfied = t("chain.layerMessage.satisfied");
  assert.equal(satisfied, "충족됐어요.");
  assert.doesNotMatch(satisfied, /chain\./, "키 이름을 돌려주면 모든 문장 단정이 공허해요");

  // 보간 — 값이 실제로 들어가야 해요.
  assert.equal(
    t("chain.grantSubjectGroup", { id: "user" }),
    "«user» 그룹",
  );
  // 없는 키는 던져요 — 키 개명이 조용한 통과로 새면 안 돼요.
  assert.throws(() => t("chain.layerMessage.doesNotExist"), /없어요/);
  // 문자열이 아닌 노드(중간 객체)도 던져요.
  assert.throws(() => t("chain.layerMessage"), /문자열이 아니에요/);
});

test("negative control: the catalog ban checker actually catches a planted sentence", () => {
  // 이 파일의 음성 대조 세 건이 `bannedIn` 을 써요. 검사기가 고장났으면 그 셋이 전부
  // 공허하게 통과하니, 심은 문장으로 이빨을 먼저 봐요.
  assert.equal(bannedIn(["라이브 인가는 자산 권한 층을 봐요"], /자산 권한/), true);
  assert.equal(bannedIn(["권한 그룹 범위 안인가"], /권한 그룹/), true);
  assert.equal(bannedIn(["④⑤⑥⑦ 순서로 판정해요"], /[④⑤⑥⑦]/), true);
  assert.equal(bannedIn(["이미 통과한 신청 3건 숨김"], /이미 통과한 신청/), true);
  // 그리고 정상 문구는 걸리지 않아야 해요 — 항상 빨간 게이트는 게이트가 아니에요.
  assert.equal(bannedIn(["부여 대상이 이 도구를 부를 수 있나"], /자산 권한|권한 그룹/), false);
  assert.equal(bannedIn([], /무엇이든/), false);
});

test("negative control: namespaceValues reads the whole subtree, not one level", () => {
  const values = namespaceValues("toolAuthorization");
  assert.ok(values.includes("도구 인가 승인"), "한 단계짜리 키를 못 읽어요");
  assert.ok(values.includes("승인요청"), "중첩 키를 못 읽어요");
  assert.ok(values.length > 20, `문자열이 ${values.length}건뿐이에요 — 하위 트리를 못 걷고 있어요`);
  // 없는 namespace 를 «0건» 으로 조용히 통과시키면 그 위의 금지 검사가 공허해져요.
  assert.throws(() => namespaceValues("noSuchNamespace"), /문자열이 없어요/);
});

test("the chain has exactly two layers, in the order the enforcement point evaluates them", () => {
  // ADR-0099 결정 1 — ⑤(자산 권한)·⑥(권한 그룹)은 인가 경로에서 사라졌어요.
  assert.deepEqual(
    CHAIN_LAYERS.map((item) => item.layer),
    ["tool_binding", "human_grant"],
  );
});

test("the removed layers are not drawn anywhere", () => {
  // 음성 대조 — ⑤⑥ 칸이 남아 있으면 서버가 보내지 않는 층이 영원히 회색으로 보여요.
  //
  // ⚠️ **이 검사는 i18n 이후 한 번 무력화됐어요.** 옛 코드는 `CHAIN_LAYERS[].title` 을 읽었는데
  // 그 자리가 이제 `titleKey`(ASCII) 라, 한국어 정규식이 절대 걸리지 않으면서 계속 초록이었어요.
  // 그래서 문장이 «실제로 사는» 카탈로그를 읽어요. `src/i18n/forbiddenClaims.ts` 의
  // `retired-layer-names-as-chain-steps` 가 같은 주장을 막지만 아직 DEFERRED(오탐 42건)라
  // 이 자리를 대신하지 못해요 — 그 항목이 요구하는 «두 층 제목·설명» 범위로 좁혀 여기서 켜 둬요.
  const drawn = chainLayerCopy();

  assert.equal(bannedIn(drawn, /자산 권한/), false, drawn.join(" | "));
  assert.equal(bannedIn(drawn, /권한 그룹/), false, drawn.join(" | "));
});

test("the progress line carries names only — the chain ordinals are internal coordinates", () => {
  assert.deepEqual(
    CHAIN_LAYERS.map((item) => t(item.titleKey)),
    ["binding", "사람 권한"],
  );
  for (const item of CHAIN_LAYERS) {
    assert.doesNotMatch(t(item.titleKey), /[④⑤⑥⑦]/, item.layer);
    assert.doesNotMatch(t(item.hintKey), /[④⑤⑥⑦]/, item.layer);
    assert.ok(t(item.hintKey).length > 0, item.layer);
  }
});

test("UNKNOWN is neither a pass nor a denial", () => {
  // ADR-0037 §4 — 관측하지 못한 것을 초록불로 그리면 안 돼요.
  assert.equal(layerTone("SATISFIED"), "ok");
  assert.equal(layerTone("UNKNOWN"), "unknown");
  assert.equal(layerTone("MISSING"), "todo");
  assert.equal(layerTone("BLOCKED"), "blocked");
});

test("MISSING, BLOCKED and UNKNOWN are three different tones", () => {
  // 음성 대조 — 셋이 같은 색이면 「만들면 됨」과 「고쳐야 함」과 「못 봤음」이 화면에서 같아 보여요.
  const tones = new Set([layerTone("MISSING"), layerTone("BLOCKED"), layerTone("UNKNOWN")]);
  assert.equal(tones.size, 3);
  assert.equal(tones.has("ok"), false);
});

test("a step is looked up by name, not by its position in the array", () => {
  // 칸이 넷에서 둘로 줄면서 `steps[3]`·`slice(0, 3)` 이 조용히 다른 층을 집었어요.
  const steps = row().steps;
  assert.equal(stepFor(steps, "human_grant")?.layer, "human_grant");
  assert.equal(stepFor(steps, "tool_binding")?.layer, "tool_binding");
  assert.equal(stepFor([], "human_grant"), undefined);
});

test("a step order the server did not promise is still read correctly", () => {
  // 이름으로 찾으니 순서가 뒤집혀도 같은 층을 읽어요.
  const flipped = [step({ layer: "human_grant", state: "MISSING" }), step({ layer: "tool_binding" })];
  assert.equal(stepFor(flipped, "human_grant")?.state, "MISSING");
});

// ── 목록에서 미룬 ⑦층 ──────────────────────────────────────────────────────

test("the deferred human-grant step reads as unjudged, not as a pass or a denial", () => {
  const message = layerMessage(t, deferredGrantStep());

  assert.match(message, /행을 펼치면/);
  assert.match(message, /통과도 거부도 아니에요/);
  // 음성 대조 — "충족됐어요"(통과) 도, "권한이 없어요"(거부) 도 아니어야 해요.
  assert.doesNotMatch(message, /충족/);
  assert.doesNotMatch(message, /권한이 없어요/);
});

test("an UNKNOWN human grant is never painted green", () => {
  // 음성 대조 ① — 목록의 ⑦칸은 항상 UNKNOWN 이라, 여기가 초록으로 새면 모든 행이 통과로 보여요.
  const deferred = row({
    steps: [step({ layer: "tool_binding" }), deferredGrantStep()],
  });

  assert.equal(layerTone(stepFor(deferred.steps, "human_grant")!.state), "unknown");
  assert.notEqual(layerTone(stepFor(deferred.steps, "human_grant")!.state), "ok");
  // 칸 수를 세는 쪽도 같아야 해요 — 2/2 로 보이면 초록불 위장이에요.
  assert.equal(progressFilled(deferred), 1);
  assert.equal(progressFilled(row()), 2);
});

// ── 목록 점이 exact-key 진단을 쓰는 경로 (IH-173 ①-c) ──────────────────────
//
// 기대값의 소유자를 갈라 둬요. 초록의 근거는 **`diagnoseAuthorizationRequest` 응답**이고,
// 목록 payload 는 그 근거가 될 수 없어요 — 아래 두 테스트가 그 두 방향을 각각 잡아요.

/** 펼침 패널이 받는 exact-key 진단의 `steps` — ⑦칸이 확정된 모양이에요. */
function observedSteps(
  grant: Partial<ChainLayerStatus> = {},
): ChainLayerStatus[] {
  return [
    step({ layer: "tool_binding" }),
    step({ layer: "human_grant", state: "SATISFIED", reason: "", ...grant }),
  ];
}

test("the list dot turns green only after the exact-key diagnosis arrives", () => {
  const deferred = row({
    steps: [step({ layer: "tool_binding" }), deferredGrantStep()],
  });

  // 관측 전 — 목록 payload 그대로예요.
  const before = progressSteps(deferred);
  assert.equal(layerTone(stepFor(before, "human_grant")!.state), "unknown");

  // 관측 후 — 그 행만 확정된 색으로 바뀌어요.
  const after = progressSteps(deferred, observedSteps());
  assert.equal(layerTone(stepFor(after, "human_grant")!.state), "ok");
  assert.equal(layerTone(stepFor(after, "tool_binding")!.state), "ok");
});

test("the list payload alone never paints the human grant green", () => {
  // 음성 대조 — IH-127 재발 방향이에요. 목록 payload 의 ⑦칸은 항상 `UNKNOWN` 이라, 여기서
  // 초록이 새면 **모든 행**이 통과로 보여요. 관측을 안 넘겼는데 색이 바뀌면 빨개져요.
  const deferred = row({
    upstreamReady: true,
    approvalState: "APPROVED",
    steps: [step({ layer: "tool_binding" }), deferredGrantStep()],
  });

  const painted = progressSteps(deferred);

  assert.deepEqual(painted, deferred.steps);
  assert.notEqual(layerTone(stepFor(painted, "human_grant")!.state), "ok");
  assert.equal(layerTone(stepFor(painted, "human_grant")!.state), "unknown");
});

test("an observation that reports the grant is still missing is not green either", () => {
  // 「관측이 도착했다」가 아니라 「관측이 SATISFIED 라고 했다」가 초록의 조건이에요.
  const painted = progressSteps(
    row({ steps: [step({ layer: "tool_binding" }), deferredGrantStep()] }),
    observedSteps({ state: "MISSING", reason: "human_grant_missing" }),
  );

  assert.equal(layerTone(stepFor(painted, "human_grant")!.state), "todo");
  assert.notEqual(layerTone(stepFor(painted, "human_grant")!.state), "ok");
});

test("a diagnosis missing a layer falls back to the list payload for that layer", () => {
  // 서버가 한 층만 보내도 다른 칸이 빈칸으로 사라지지 않아요.
  const painted = progressSteps(
    row({ steps: [step({ layer: "tool_binding" }), deferredGrantStep()] }),
    [step({ layer: "human_grant" })],
  );

  assert.equal(stepFor(painted, "tool_binding")?.state, "SATISFIED");
  assert.equal(stepFor(painted, "human_grant")?.state, "SATISFIED");
});

test("the progress sort keeps reading the list payload so a row never jumps when opened", () => {
  const deferred = row({
    steps: [step({ layer: "tool_binding" }), deferredGrantStep()],
  });

  // 관측을 정렬에 넣으면 펼친 행이 목록에서 자리를 옮겨요.
  assert.equal(progressFilled(deferred), 1);
  assert.equal(progressSteps(deferred, observedSteps()).length, deferred.steps.length);
});

test("the screen calls the requester-bound facade, never a subject-carrying grant", () => {
  // IA-107 — 조작은 requester-bound facade 하나예요. 주체 본문이 없어야 임의 principal
  // 입력이 구조적으로 불가능해요. canonical endpoint 는 인수인계대로 `.../{operation_id}/approve`.
  assert.match(
    toolAuthorizationClientSource,
    /approveAuthorizationRequestForRequester\(target\)/,
    "requester-bound facade 를 부르지 않으면 신청자 고정이 깨져요",
  );
  // 주체를 고르는 옛 경로가 남아 있으면 임의 principal 입력이 되돌아와요.
  assert.doesNotMatch(toolAuthorizationClientSource, /approveAuthorizationChain\(/);
  assert.doesNotMatch(toolAuthorizationClientSource, /provisionChainAccessGrant\(/);
  assert.doesNotMatch(toolAuthorizationClientSource, /PrincipalPicker/);
  assert.match(toolAuthorizationClientSource, /diagnoseAuthorizationRequest\(target, undefined, signal\)/);
  // facade 는 canonical `approve` 경로를 부르고, body 는 `{}` 뿐이에요 — 주체를 싣지 않아요.
  assert.match(
    authorizationRequestApiSource,
    /approveAuthorizationRequestForRequester\(\s*target: ChainTarget,\s*\)/,
  );
  const facadeStart = authorizationRequestApiSource.indexOf(
    "export function approveAuthorizationRequestForRequester",
  );
  const facadeEnd = authorizationRequestApiSource.indexOf("\n/**", facadeStart);
  const facadeSource = authorizationRequestApiSource.slice(facadeStart, facadeEnd);
  assert.ok(facadeStart >= 0 && facadeEnd > facadeStart, "requester facade source missing");
  assert.match(facadeSource, /`\/api\/admin\/authorization-requests`/);
  assert.match(facadeSource, /`\/\$\{encodeURIComponent\(target\.operationId\)\}\/approve`/);
  assert.doesNotMatch(facadeSource, /chainPath\(/);
  assert.match(facadeSource, /body: "\{\}"/);
  // approve-for-requester 는 canonical 이 아니에요 — 남아 있으면 존재하지 않는 경로를 부르게 돼요.
  assert.doesNotMatch(facadeSource, /approve-for-requester/);
  // 부분 결과는 200 + steps 로 그려요.
  assert.match(toolAuthorizationClientSource, /chainApprovalMessage\(t, result\)/);
  assert.match(toolAuthorizationClientSource, /chainApprovalTone\(result\)/);
  // 행 펼침·중앙 모달·grant scan 은 없어요.
  assert.doesNotMatch(toolAuthorizationClientSource, /listToolGrants/);
  assert.doesNotMatch(toolAuthorizationClientSource, /openRow/);
  assert.doesNotMatch(toolAuthorizationClientSource, /<GrantPanel/);
  assert.match(toolAuthorizationClientSource, /<ProgressChain steps=\{steps\} \/>/);
  // 행 펼침 없이도 민감도 출처/rationale 를 보존해야 해요 (agentBindingScope.test 와 동일 요구).
  assert.match(toolAuthorizationClientSource, /<SensitivityDisclosure/);
  assert.match(toolAuthorizationClientSource, /source=\{row\.sensitivitySource\}/);
  assert.match(toolAuthorizationClientSource, /status=\{row\.sensitivityStatus\}/);
});

test("IA-106: page correction runs in an effect, never as a dispatch during render", () => {
  // React 렌더 중 dispatch/setState 는 경고이고 다른 컴포넌트가 걸리면 예외예요 — 페이지
  // 보정은 커밋 이후 effect 에서만 해요.
  assert.match(
    toolAuthorizationClientSource,
    /useEffect\(\(\) => \{\s*\n\s*if \(recoveringPage\) changeQuery\(\{ type: "page", page: bounds\.page \}\);\s*\n\s*\}, \[recoveringPage, bounds\.page, changeQuery\]\);/,
    "recoveringPage 보정이 effect 안에 있어야 해요",
  );
  // 그 dispatch 는 effect «안» 에만 있어야 해요 — 벌거벗은 render-body 조건부는 정확히
  // 한 번(effect 안)만 나타나야 하고, effect 밖에 또 있으면 렌더 중 dispatch 예요.
  assert.equal(
    (toolAuthorizationClientSource.match(/if \(recoveringPage\) changeQuery/g) ?? []).length,
    1,
    "recoveringPage dispatch 가 effect 밖에도 있으면 렌더 중 dispatch 예요",
  );
});

// ── 대상 agent 칸 (IH-173 ①-a) ────────────────────────────────────────────

test("the request table names the target agent, and names it first", () => {
  // 라벨은 이제 `labelKey` 라 카탈로그를 통과해야 «무엇이라고 적혀 있나» 를 볼 수 있어요.
  const labels = AUTHORIZATION_COLUMNS.map((column) =>
    column.labelKey ? t(column.labelKey) : "",
  );

  assert.equal(labels[0], "대상 agent");
  assert.equal(
    AUTHORIZATION_COLUMNS[0].key,
    "agentName",
    "정렬 키가 없으면 헤더를 눌러도 아무 일이 없어요",
  );
  // 양성 대조 — 표가 비어도 위 단정이 공허하게 통과하지 않게 해요.
  assert.ok(labels.includes("MCP"));
  assert.ok(labels.includes("도구"));
  assert.ok(labels.includes("진행"));
  // 마지막 칸은 버튼 자리라 라벨·정렬 키가 없어요.
  assert.equal(AUTHORIZATION_COLUMNS.at(-1)?.key, null);
  assert.equal(AUTHORIZATION_COLUMNS.at(-1)?.labelKey, "");
});

test("the request row renders inline with no expand panel or hardcoded colSpan", () => {
  // IA-107 — 행 펼침·중앙 모달·`colSpan` 이 사라졌어요. 조작은 행 안의 버튼 하나예요.
  assert.doesNotMatch(toolAuthorizationClientSource, /colSpan=/);
  assert.doesNotMatch(toolAuthorizationClientSource, /setOpenRow|openRow === key/);
  // 화면이 실제로 대상 agent 칸을 그리는지 — 라벨·노트 두 함수를 다 써야 해요.
  assert.match(toolAuthorizationClientSource, /agentColumnLabel\(row\)/);
  assert.match(toolAuthorizationClientSource, /agentColumnNote\(t, row\)/);
});

test("the agent column falls back to the ledger id and does not claim absence", () => {
  const found = row();
  const unreadable = row({ agentFound: false, agentName: "", agentVersion: "" });

  assert.equal(agentColumnLabel(found), "user-info-bot");
  assert.equal(agentColumnNote(t, found), "v1.0.0");

  // `agentFound:false` 는 부재 확정이 아니라 «부재 또는 미관측» 이에요(ADR-0111 결정 2).
  assert.equal(agentColumnLabel(unreadable), "agent-1");
  assert.match(agentColumnNote(t, unreadable), /확인하지 못했어요/);
  assert.doesNotMatch(agentColumnNote(t, unreadable), /없어요/);
  assert.doesNotMatch(agentLabel(t, unreadable), /Registry 에 없어요/);
});

test("sorting by agent reads the same value the column shows", () => {
  const unreadable = row({
    agentId: "aaa-ledger-id",
    agentFound: false,
    agentName: "",
  });
  const named = row({ agentId: "zzz", agentName: "zeta-bot" });

  const ascending = sortRows([named, unreadable], { key: "agentName", dir: "asc" });

  // 이름이 빈 행을 `""` 로 정렬하면 화면에 보이는 `aaa-ledger-id` 가 맨 끝으로 밀려요.
  assert.deepEqual(
    ascending.map((item) => agentColumnLabel(item)),
    ["aaa-ledger-id", "zeta-bot"],
  );
});

test("IA-118: hidden READ counts and their obsolete row-expansion help are absent", () => {
  assert.match(toolAuthorizationClientSource, /toolAuthorization\.counts\.total/);
  assert.doesNotMatch(
    toolAuthorizationClientSource,
    /toolAuthorization\.counts\.(skippedReadyRead|skippedHelp)/,
  );

  // 음성 대조 — 「이미 통과했다」로 읽히는 문구가 이 화면의 어느 키에도 없어야 해요. 옛 검사와
  // 같은 범위(이 화면의 문구 전부)를 유지하려고 `toolAuthorization` 하위 트리 전체를 봐요.
  // `src/i18n/forbiddenClaims.ts` 의 `unknown-state-claims-a-pass` 가 같은 주장을 막지만
  // DEFERRED(오탐 49건)라 이 자리를 대신하지 못해요.
  const screenCopy = namespaceValues("toolAuthorization");
  assert.equal(bannedIn(screenCopy, /이미 통과한 신청/), false);
  assert.equal(bannedIn(screenCopy, /두 칸이 다 찬 신청/), false);
});

test("a blocked binding leaves both cells unfilled", () => {
  assert.equal(progressFilled(requestedRow()), 0);
});

// ── 다음 조작 ──────────────────────────────────────────────────────────────

test("a REQUESTED binding uses the one-click chain approval", () => {
  const action = nextAction(requestedRow());

  assert.equal(action, "approve_chain");
  assert.equal(isActionable(action), true);
});

test("an unapproved asset cannot run the one-click chain approval", () => {
  const action = nextAction(requestedRow({ assetApproved: false }));

  assert.equal(action, "asset_not_approved");
  assert.equal(isActionable(action), false);
  assert.notEqual(action, "approve_chain");
  assert.match(actionLabel(t, action), /현재.*APPROVED.*아니/);
  assert.match(actionLabel(t, action), /생성·갱신/);
});

test("asset presence and asset approval stay as two badge axes", () => {
  const unapproved = assetStateBadges(
    t,
    requestedRow({ assetFound: true, assetApproved: false }),
  );
  const missing = assetStateBadges(
    t,
    requestedRow({
      assetFound: false,
      assetApproved: false,
      assetName: "",
      assetCurrentVersion: "",
    }),
  );

  assert.deepEqual(
    unapproved.map((badge) => badge.axis),
    ["registry", "approval"],
  );
  assert.deepEqual(
    missing.map((badge) => badge.axis),
    ["registry", "approval"],
  );
  assert.match(unapproved[1].label, /현재 승인 상태가 아님/);
  assert.match(missing[0].label, /Registry.*찾지 못함/);
  assert.match(missing[1].label, /승인 상태.*확인/);
  assert.notEqual(unapproved[1].label, missing[1].label);
  assert.doesNotMatch(unapproved[1].detail, /중 하나/);
});

test("an unobserved Registry asset is neither an orphan nor unapproved", () => {
  const unknown = requestedRow({
    assetObservation: "unknown",
    assetFound: null,
    assetApproved: null,
    assetName: "",
    assetCurrentVersion: "",
  });

  const badges = assetStateBadges(t, unknown);
  assert.deepEqual(
    badges.map((badge) => badge.tone),
    ["unknown", "unknown"],
  );
  assert.match(badges[0].label, /관측하지 못/);
  assert.match(badges[1].label, /확인할 수 없음/);
  assert.doesNotMatch(badges.map((badge) => badge.label).join(" "), /찾지 못함|상태가 아님/);

  const action = nextAction(unknown);
  assert.equal(action, "asset_observation_unknown");
  assert.notEqual(action, "revoke_orphan");
  assert.notEqual(action, "asset_not_approved");
  assert.match(actionLabel(t, action), /관측하지 못/);
  assert.doesNotMatch(actionLabel(t, action), /원장.*정리|Registry에서 찾지 못/);
  assert.match(assetLabel(t, unknown), /관측하지 못/);
  assert.doesNotMatch(assetLabel(t, unknown), /없어요/);
});

test("an approved binding with an unobserved grant needs diagnosis before granting", () => {
  const action = nextAction(
    row({ upstreamReady: true, steps: [step({ layer: "tool_binding" }), deferredGrantStep()] }),
  );

  assert.equal(action, "observe");
  assert.equal(isActionable(action), false);
});

test("the approve button is not gated on a connection the server no longer sends", () => {
  // 음성 대조 — 옛 코드가 `!row.recommendedConnectionId` 를 조건으로 썼어요. 서버가 그 필드를
  // 없앤 뒤에는 값이 항상 falsy 라 승인 버튼이 **영구히** 막혀요. 그 필드가 사라진 지금의
  // 응답 모양으로도 버튼이 열려야 해요.
  const action = nextAction(requestedRow());

  assert.equal(action, "approve_chain");
  assert.equal(isActionable(action), true);
});

test("an untagged operation is approvable — sensitivity is no longer an authorization input", () => {
  // ADR-0099 결정 5. 태그 없는 도구는 이제 정상이라, 태그를 못 읽었다고 승인을 막으면
  // 「등록했는데 승인이 안 돼요」가 다시 생겨요.
  const action = nextAction(
    requestedRow({
      sensitivity: "",
      sensitivityStatus: "unknown",
      sensitivityReason: "mcp_drift_unobservable",
    }),
  );

  assert.equal(action, "approve_chain");
  assert.equal(isActionable(action), true);
});

test("a version-stuck request tells the admin to re-request and offers no approve button", () => {
  // 음성 대조 ② — 버튼을 주면 관리자가 눌러도 계속 거부돼요(ADR-0090).
  const versionMismatch = row({
    upstreamReady: false,
    assetCurrentVersion: "1.0.2",
    steps: [
      step({
        layer: "tool_binding",
        state: "BLOCKED",
        reason: "asset_version_mismatch",
        detail: { bindingAssetVersion: "1.0.0", currentAssetVersion: "1.0.2" },
      }),
      step({ layer: "human_grant", state: "MISSING", reason: "asset_version_mismatch" }),
    ],
  });
  const action = nextAction(versionMismatch);

  assert.equal(action, "rerequest");
  assert.equal(isActionable(action), false);
  assert.match(actionLabel(t, action), /다시 신청/);

  const message = layerMessage(t, stepFor(versionMismatch.steps, "tool_binding")!);
  assert.match(message, /다시 신청/);
  assert.match(message, /v1\.0\.0/);
  assert.match(message, /v1\.0\.2/);
  // 「행을 하나 더 만들면 된다」로 읽히면 안 돼요 — 그게 4층 시절의 오해였어요.
  assert.doesNotMatch(message, /권한 행을 만들/);
});

test("an unobserved asset version is not a pass and not a re-request either", () => {
  // ADR-0037 §4 — 못 본 것을 승인으로 넘기지도, 「다시 신청하세요」로 오진하지도 않아요.
  const unknown = row({
    upstreamReady: false,
    steps: [
      step({ layer: "tool_binding", state: "UNKNOWN", reason: "asset_version_unknown" }),
      step({ layer: "human_grant", state: "UNKNOWN", reason: "asset_version_unknown" }),
    ],
  });

  assert.equal(nextAction(unknown), "version_unknown");
  assert.equal(isActionable("version_unknown"), false);
  const message = layerMessage(t, stepFor(unknown.steps, "tool_binding")!);
  assert.match(message, /관측하지 못했어요/);
  assert.match(message, /통과가 아니라/);
  assert.doesNotMatch(message, /다시 신청/);
});

test("a rejected or revoked binding is not offered as a one-click approval", () => {
  for (const reason of ["binding_rejected", "binding_revoked"]) {
    assert.equal(
      nextAction(
        row({
          upstreamReady: false,
          steps: [
            step({ layer: "tool_binding", state: "BLOCKED", reason }),
            step({ layer: "human_grant", state: "MISSING", reason }),
          ],
        }),
      ),
      "rerequest",
      reason,
    );
  }
});

test("a fully satisfied chain offers nothing", () => {
  assert.equal(nextAction(row()), "none");
});

test("a server that says not-ready while the binding is filled needs observation", () => {
  assert.equal(
    nextAction(
      row({ upstreamReady: false, steps: [step({ layer: "tool_binding" }), deferredGrantStep()] }),
    ),
    "observe",
  );
});

test("an orphan asset offers no button at all — every step would 409", () => {
  // ⚠️ 라이브 조합을 그대로 써요. Registry 조회가 성공해 부재를 관측한 경우에만
  // `assetObservation:"observed"` + `assetFound:false` + `assetApproved:false` 예요.
  // 서버 계약의 소유자는 API 테스트
  // `test_observed_missing_asset_never_serializes_as_approved`이고, 여기서는 그 payload를
  // 소비해 `revoke_orphan`이 새 게이트보다 먼저 답하는지만 봐요.
  const action = nextAction(
    requestedRow({
      assetObservation: "observed",
      assetFound: false,
      assetApproved: false,
      assetName: "",
      assetCurrentVersion: "",
    }),
  );

  assert.equal(action, "revoke_orphan");
  assert.equal(isActionable(action), false);
  // 옛 게이트의 «고유» 문구를 단정해요 — 새 가드의 문구가 이 자리를 차지하면 빨개져야 해요.
  assert.match(actionLabel(t, "revoke_orphan"), /원장을 확인해 직접 정리/);
  assert.doesNotMatch(
    actionLabel(t, "revoke_orphan"),
    /Agent × Tool|\/admin\/agents|binding 을 회수/,
  );
  assert.notEqual(action, "asset_not_approved");
});

test("every action has a label", () => {
  // ⚠️ 이 순회의 «분모» 를 먼저 고정해요. 도착 상태에서 `ACTION_LABELS` 를 빈 객체로 세우면
  // 이 테스트와 아래 「권한 그룹」 금지가 **0회 순회로 초록** 이었어요 — 빈 순회는 공허한
  // 통과예요. 조작이 하나 사라지면 여기서 먼저 빨개져야 해요.
  assert.deepEqual(Object.keys(ACTION_LABEL_KEYS).sort(), [
    "approve_chain",
    "asset_not_approved",
    "asset_observation_unknown",
    "grant_human",
    "none",
    "observe",
    "rerequest",
    "revoke_orphan",
    "version_unknown",
  ]);
  assert.equal(actionLabels().length, 9);

  for (const action of Object.keys(ACTION_LABEL_KEYS)) {
    // 카탈로그에 키가 없으면 번역기가 던져요 — 「빈 문자열이라 통과」가 되지 않아요.
    assert.ok(
      actionLabel(t, action as keyof typeof ACTION_LABEL_KEYS).length > 0,
      action,
    );
  }
});

test("no label points at the retired capability-group screen", () => {
  // 음성 대조 — 「권한 그룹 정의에서 고쳐야 해요」를 남겨 두면 관리자가 인가와 무관한 화면에서
  // 시간을 써요(ADR-0099 결정 3). 라벨이 키가 된 뒤에도 **문장** 을 봐야 해요.
  const labels = actionLabels();
  assert.equal(labels.length, 9, "빈 순회는 공허한 통과예요");
  for (const label of labels) {
    assert.doesNotMatch(label, /권한 그룹/, label);
  }
});

test("a missing human grant names the tool axis, not a capability label", () => {
  const message = layerMessage(
    t,
    step({ layer: "human_grant", state: "MISSING", reason: "human_grant_missing" }),
  );

  assert.match(message, /이 도구를 부를 권한이 없어요/);
  assert.match(message, /부여할 수 있어요/);
  // 라벨(`data.update` 등)은 인가에서 사라졌어요 — 문구에 남으면 없는 개념을 가리켜요.
  // 카탈로그 전역으로는 `forbiddenClaims.ts` 의 `retired-capability-label-token` 이 같은 것을
  // 막아요. 여기 남겨 두는 건 이 «한 문장» 이 되돌아가는 방향을 그 자리에서 잡기 때문이에요 —
  // `t` 가 실물 문장을 풀어 주니 공허하지 않아요.
  assert.doesNotMatch(message, /data\./);
});

test("an unobserved subject group is described as unjudged, not as missing permission", () => {
  assert.match(
    layerMessage(
      t,
      step({ layer: "human_grant", state: "UNKNOWN", reason: "subject_groups_unobserved" }),
    ),
    /통과로 볼 수 없어요/,
  );
});

test("an unmapped reason code falls through instead of rendering an empty string", () => {
  assert.equal(
    layerMessage(t, step({ layer: "human_grant", state: "BLOCKED", reason: "brand_new" })),
    "brand_new",
  );
});

test("a duplicate gateway action still explains which versions collided", () => {
  assert.match(
    layerMessage(
      t,
      step({
        layer: "tool_binding",
        state: "BLOCKED",
        reason: "duplicate_gateway_action",
        detail: { approvedRowCount: 2, assetVersions: ["1.0.0", "1.0.1"] },
      }),
    ),
    /1\.0\.0, 1\.0\.1/,
  );
});

// ── 폭발 반경 ──────────────────────────────────────────────────────────────

test("a grant now reaches exactly one tool", () => {
  // ADR-0099 결정 2 — 옛 문구는 「자산에 무관해서 N개가 함께 열려요」였어요(IH-130 의 원인).
  const message = blastRadiusMessage(t, "사용자 테이블 MCP · update_user");

  assert.match(message, /사용자 테이블 MCP · update_user/);
  assert.match(message, /이 도구 하나에만 닿아요/);
  assert.doesNotMatch(message, /자산에 무관/);
  assert.doesNotMatch(message, /data\./);
  // 화면이 마크다운을 렌더하지 않아요 — 강조 별표가 리터럴로 보여요.
  assert.doesNotMatch(message, /\*\*/);
});

test("a group grant says it also covers whoever joins the group later", () => {
  const message = blastRadiusMessage(t, "결제 MCP · transfer", {
    kind: "group",
    groupLabel: "전 회원",
    memberCount: 12,
  });

  assert.match(message, /전 회원/);
  assert.match(message, /12명/);
  assert.match(message, /앞으로 이 그룹에 들어오는 모든 사람/);
  assert.match(message, /회수는 자동/);
  assert.match(message, /900초/);
  assert.doesNotMatch(message, /\*\*/);
});

test("an empty group still warns about future members instead of claiming nobody is affected", () => {
  const message = blastRadiusMessage(t, "결제 MCP · transfer", {
    kind: "group",
    groupLabel: "관리자만",
    memberCount: 0,
  });

  assert.match(message, /지금 이 그룹에 있는 사람은 없지만/);
  assert.match(message, /앞으로 이 그룹에 들어오는 모든 사람/);
});

test("the group wording does not leak into a person grant", () => {
  // 음성 대조 — 사람 grant 에는 그룹의 자동 회수가 없어요. TTL 문구를 그대로 쓰면 거짓이 돼요.
  const message = blastRadiusMessage(t, "결제 MCP · transfer");

  assert.doesNotMatch(message, /그룹에 열어요/);
  assert.doesNotMatch(message, /앞으로 이 그룹에 들어오는/);
  assert.doesNotMatch(message, /900초/);
  assert.match(message, /다음 호출부터 바로 막혀요/);
});

test("without a tool name there is no blast-radius claim", () => {
  assert.equal(blastRadiusMessage(t, ""), "");
  assert.equal(
    blastRadiusMessage(t, "", { kind: "group", groupLabel: "관리자만", memberCount: 3 }),
    "",
  );
});

// ── 정렬 ───────────────────────────────────────────────────────────────────

test("clicking the same column flips the direction, a new column starts ascending", () => {
  assert.deepEqual(toggleSort({ key: "assetName", dir: "asc" }, "assetName"), {
    key: "assetName",
    dir: "desc",
  });
  assert.deepEqual(toggleSort({ key: "assetName", dir: "desc" }, "assetName"), {
    key: "assetName",
    dir: "asc",
  });
  assert.deepEqual(toggleSort({ key: "assetName", dir: "desc" }, "requestedAt"), {
    key: "requestedAt",
    dir: "asc",
  });
});

test("the default sort uses exact request timestamps descending, then agent name ascending", () => {
  assert.deepEqual(DEFAULT_SORT, { key: "requestedAt", dir: "desc" });

  const sorted = sortRows(
    [
      row({ operationId: "old", requestedAt: "2026-09-20T01:00:00Z" }),
      requestedRow({ agentName: "Zulu", operationId: "tie-z", requestedAt: "2026-09-21T02:00:00Z" }),
      row({ agentName: "Alpha", operationId: "tie-a", requestedAt: "2026-09-21T11:00:00+09:00" }),
      row({ agentName: "Zebra", operationId: "latest", requestedAt: "2026-09-21T02:00:00.001Z" }),
      row({ operationId: "missing", requestedAt: "" }),
      row({ operationId: "invalid", requestedAt: "not-a-date" }),
    ],
    DEFAULT_SORT,
  );

  assert.deepEqual(
    sorted.slice(0, 4).map((item) => item.operationId),
    ["latest", "tie-a", "tie-z", "old"],
  );
  assert.deepEqual(new Set(sorted.slice(4).map((item) => item.operationId)), new Set(["missing", "invalid"]));
});

test("IA-105: request serialization includes every server filter, sort, page and locale", () => {
  const initial = {
    include: "actionable" as const, page: 1, pageSize: 5,
    sortBy: DEFAULT_SORT.key, sortDir: DEFAULT_SORT.dir, locale: "ko" as const,
  };
  assert.equal(
    authorizationRequestQuery(initial),
    "include=actionable&page=1&page_size=5&sort_by=requestedAt&sort_dir=desc&locale=ko",
  );
  const filtered = authorizationRequestQuery({
    ...initial, page: 2, agentName: "Agent & One", requester: "Name+test@example.com",
    requestedFrom: "2026-09-20", requestedTo: "2026-09-21",
  });
  const params = new URLSearchParams(filtered);
  assert.equal(params.get("agent_name"), "Agent & One");
  assert.equal(params.get("requester"), "Name+test@example.com");
  assert.equal(params.get("requested_from"), "2026-09-20");
  assert.equal(params.get("requested_to"), "2026-09-21");
  for (const change of [
    { page: 2 }, { pageSize: 10 }, { include: "all" as const }, { include: "requested" as const },
    { sortBy: "agentName" as const }, { sortDir: "asc" as const },
    { locale: "en" as const }, { agentName: "Alpha" }, { requester: "A" },
    { requestedFrom: "2026-09-20" }, { requestedTo: "2026-09-21" },
  ]) {
    assert.notEqual(authorizationRequestQuery({ ...initial, ...change }), authorizationRequestQuery(initial));
  }
  assert.equal(authorizationRequestQuery(), "include=actionable");
  assert.equal(authorizationRequestQuery("all"), "include=all");
  assert.equal(authorizationRequestQuery("requested"), "include=requested");
});

test("IA-105: applied filters, include and sorts reset pagination; page navigation preserves them", () => {
  const current = {
    include: "all" as const, page: 4, sort: DEFAULT_SORT,
    filters: { ...EMPTY_AUTHORIZATION_FILTERS, agentName: "Alpha" }, searchGeneration: 0,
  };
  assert.equal(changeAuthorizationQuery(current, { type: "include", include: "requested" }).page, 1);
  assert.equal(changeAuthorizationQuery(current, { type: "sort", sort: { key: "agentName", dir: "asc" } }).page, 1);
  const cleared = changeAuthorizationQuery(current, { type: "filters", filters: EMPTY_AUTHORIZATION_FILTERS });
  assert.equal(cleared.page, 1);
  assert.deepEqual(cleared.filters, EMPTY_AUTHORIZATION_FILTERS);
  const next = changeAuthorizationQuery(current, { type: "page", page: 5 });
  assert.equal(next.page, 5);
  assert.deepEqual(next.filters, current.filters);
  assert.equal(changeAuthorizationQuery(current, { type: "page", page: 0 }).page, 1);
});

test("IA-105: pagination bounds recover empty or removed last pages without claiming another page", () => {
  assert.deepEqual(authorizationPageBounds(1, 3), { page: 1, totalPages: 3, hasPrevious: false, hasNext: true });
  assert.deepEqual(authorizationPageBounds(4, 3), { page: 3, totalPages: 3, hasPrevious: true, hasNext: false });
  assert.deepEqual(authorizationPageBounds(7, 0), { page: 1, totalPages: 1, hasPrevious: false, hasNext: false });
  assert.deepEqual(authorizationPageBounds(2, 3), { page: 2, totalPages: 3, hasPrevious: true, hasNext: true });
});

test("IA-105: date filters validate real inclusive calendar dates", () => {
  assert.equal(validateAuthorizationDates("", ""), null);
  assert.equal(validateAuthorizationDates("2026-09-21", "2026-09-21"), null);
  assert.equal(validateAuthorizationDates("2024-02-29", ""), null);
  assert.equal(validateAuthorizationDates("", "2026-09-21"), null);
  assert.equal(validateAuthorizationDates("2026-09-22", "2026-09-21"), "reversed");
  for (const invalid of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-9-1", "invalid", "0000-01-01"]) {
    assert.equal(validateAuthorizationDates(invalid, ""), "invalid", invalid);
  }
});

test("IA-118: defaults span KST today minus seven calendar days through today", () => {
  const cases = [
    ["2026-09-21T14:59:59.999Z", "2026-09-14", "2026-09-21"],
    ["2026-09-21T15:00:00.000Z", "2026-09-15", "2026-09-22"],
    ["2026-09-30T15:00:00.000Z", "2026-09-24", "2026-10-01"],
    ["2025-12-31T15:00:00.000Z", "2025-12-25", "2026-01-01"],
    ["2024-02-28T15:00:00.000Z", "2024-02-22", "2024-02-29"],
    ["2024-03-06T15:00:00.000Z", "2024-02-29", "2024-03-07"],
    ["2026-03-06T15:00:00.000Z", "2026-02-28", "2026-03-07"],
  ];
  const previousTimezone = process.env.TZ;
  try {
    for (const timezone of ["UTC", "Asia/Seoul", "America/Los_Angeles", "Pacific/Kiritimati"]) {
      process.env.TZ = timezone;
      for (const [instant, requestedFrom, requestedTo] of cases) {
        assert.deepEqual(defaultAuthorizationFilters(new Date(instant)), {
          agentName: "", requester: "", requestedFrom, requestedTo,
        }, `${timezone}: ${instant}`);
      }
    }
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test("IA-105: date and time split at the KST boundary in both locales without invented dates", () => {
  const ko = authorizationDateParts("2026-09-20T15:01:02Z", "ko");
  // ICU versions differ in Korean date separators. Pin the actual calendar boundary
  // and time while accepting the two supported Intl renderings.
  assert.ok(ko);
  assert.match(ko.date, /^2026(?:\. 09\. 21\.|\/09\/21)$/);
  assert.equal(ko.time, "00:01:02 KST");
  assert.deepEqual(authorizationDateParts("2026-09-20T15:01:02Z", "en"), {
    date: "09/21/2026", time: "00:01:02 KST",
  });
  for (const invalid of ["", "not-a-date", "2026-02-30T12:00:00Z", "2026-09-20T15:01:02", "2026-09-20"]) {
    assert.equal(authorizationDateParts(invalid, "ko"), null, invalid);
  }
});

test("IA-106: no sort UI, requester two-line, scope toggle inside the search card", () => {
  assert.equal(AUTHORIZATION_COLUMNS.length, 9);
  assert.equal(AUTHORIZATION_COLUMNS.filter((column) => column.key === "requestedByName").length, 1);
  assert.equal(AUTHORIZATION_COLUMNS.filter((column) => column.key === "requestedByEmail").length, 0);
  assert.match(toolAuthorizationClientSource, /row\.requestedByEmail/);
  assert.match(toolAuthorizationClientSource, /requesterName\(row, locale\)/);
  // 페이지 로컬 정렬도, 정렬 «UI» 도 없어요 — 서버 기본 순서만 써요.
  assert.doesNotMatch(toolAuthorizationClientSource, /sortRows\s*\(|\.sort\s*\(/);
  assert.doesNotMatch(toolAuthorizationClientSource, /toggleSort/);
  assert.doesNotMatch(toolAuthorizationClientSource, /onSort/);
  assert.doesNotMatch(toolAuthorizationClientSource, /aria-sort/);
  assert.doesNotMatch(toolAuthorizationClientSource, /SortableTh/);
  assert.doesNotMatch(toolAuthorizationClientSource, /toolAuthorization\.sort\./);
  assert.doesNotMatch(toolAuthorizationClientSource, /min-w-\[1320px\]/);
  assert.match(toolAuthorizationClientSource, /keepPreviousData: false/);
  // 「검색 대상」 토글이 검색 카드 안에 있어요.
  assert.match(toolAuthorizationClientSource, /toolAuthorization\.search\.scopeLabel/);
  // 별도 「다시 조회」 버튼이 없어요 — 재조회는 검색·초기화가 세대를 올려서 해요.
  assert.doesNotMatch(toolAuthorizationClientSource, /toolAuthorization\.refresh/);
});

test("IA-106: the production request and list key use the same serialized query, page size 8", () => {
  assert.match(authorizationRequestApiSource, /\/api\/admin\/authorization-requests\?\$\{authorizationRequestQuery\(options\)\}/);
  assert.match(toolAuthorizationClientSource, /\$\{CACHE_KEY\}\?\$\{wireQuery\}#\$\{query\.searchGeneration\}/);
  assert.match(toolAuthorizationClientSource, /listAuthorizationRequests\(options\)/);
  assert.match(toolAuthorizationClientSource, /include: "requested",\s*\n\s*page: 1,\s*\n\s*sort: DEFAULT_SORT/);
  assert.match(toolAuthorizationClientSource, /const PAGE_SIZE = 8;/);
  assert.match(toolAuthorizationClientSource, /pageSize: PAGE_SIZE/);
});

test("IA-106: the same-condition search still forces a real re-fetch via the generation token", () => {
  // 조건이 그대로여도 세대가 올라가 SWR 키가 바뀌어요 — 캐시 히트로 끝나지 않아요.
  const base: AuthorizationQueryState = {
    include: "requested", page: 3, sort: DEFAULT_SORT,
    filters: { ...EMPTY_AUTHORIZATION_FILTERS, agentName: "Alpha" }, searchGeneration: 2,
  };
  const same = changeAuthorizationQuery(base, {
    type: "search", filters: { ...EMPTY_AUTHORIZATION_FILTERS, agentName: "Alpha" },
  });
  assert.equal(same.searchGeneration, 3, "같은 조건인데 세대가 안 올라가면 재조회가 안 돼요");
  assert.equal(same.page, 1);
  assert.deepEqual(same.filters, { ...EMPTY_AUTHORIZATION_FILTERS, agentName: "Alpha" });
  // Reset also advances the generation and restores the requested scope.
  const cleared = changeAuthorizationQuery({ ...same, include: "all" }, {
    type: "reset", filters: EMPTY_AUTHORIZATION_FILTERS,
  });
  assert.equal(cleared.searchGeneration, 4);
  assert.equal(cleared.include, "requested");
  assert.deepEqual(cleared.filters, EMPTY_AUTHORIZATION_FILTERS);
  // 페이지 이동·include·정렬은 세대를 올리지 않아요(불필요한 재조회 방지).
  assert.equal(changeAuthorizationQuery(base, { type: "page", page: 2 }).searchGeneration, 2);
  assert.equal(changeAuthorizationQuery(base, { type: "include", include: "all" }).searchGeneration, 2);
});

test("IA-106: a query change remounts the rows and refreshes all other list snapshots", () => {
  assert.match(toolAuthorizationClientSource, /<AuthorizationRequestResults[\s\S]*?key=\{queryKey\}/);
  assert.match(toolAuthorizationClientSource, /onChanged=\{refresh\}/);
  assert.match(toolAuthorizationClientSource, /key\.startsWith\(`\$\{CACHE_KEY\}\?`\) && key !== queryKey/);
  assert.match(toolAuthorizationClientSource, /if \(recoveringPage\) changeQuery\(\{ type: "page", page: bounds\.page \}\)/);
  // 펼침 패널·진단 관측 스코프가 사라졌어요(IA-107).
  assert.doesNotMatch(toolAuthorizationClientSource, /observationScope/);
  assert.doesNotMatch(toolAuthorizationClientSource, /useId\(\)/);
  assert.doesNotMatch(toolAuthorizationClientSource, /setObserved\(/);
});

test("timestamp sorting keeps stored submillisecond precision and stable identities", () => {
  const items = [
    row({ agentName: "Alpha", operationId: "early", requestedAt: "2026-09-21T10:00:00.123456Z" }),
    row({ agentName: "Zulu", operationId: "late", requestedAt: "2026-09-21T10:00:00.123457Z" }),
    row({ agentId: "agent-b", agentName: "Same", operationId: "tie-b" }),
    row({ agentId: "agent-a", agentName: "Same", operationId: "tie-a" }),
  ];
  assert.deepEqual(sortRows(items).map((item) => item.operationId), ["late", "early", "tie-a", "tie-b"]);
  assert.deepEqual(sortRows([...items].reverse()).map((item) => item.operationId), ["late", "early", "tie-a", "tie-b"]);
});

test("progress sorting does not count an UNKNOWN step as satisfied", () => {
  const deferred = row({
    operationId: "deferred",
    steps: [step({ layer: "tool_binding" }), deferredGrantStep()],
  });
  const complete = row({ operationId: "complete" });

  assert.deepEqual(
    sortRows([complete, deferred], { key: "progress", dir: "asc" }).map(
      (item) => item.operationId,
    ),
    ["deferred", "complete"],
  );
});

test("Korean columns sort by collation, not by UTF-16 code units", () => {
  const sorted = sortRows(
    [
      row({ assetName: "하늘 MCP", operationId: "op-h" }),
      row({ assetName: "Zulu MCP", operationId: "op-z" }),
      row({ assetName: "가람 MCP", operationId: "op-g" }),
      row({ assetName: "apple MCP", operationId: "op-a" }),
      row({ assetName: "나루 MCP", operationId: "op-n" }),
    ],
    { key: "assetName", dir: "asc" },
  );

  assert.deepEqual(
    sorted.map((item) => item.assetName),
    ["가람 MCP", "나루 MCP", "하늘 MCP", "apple MCP", "Zulu MCP"],
  );
});

test("descending order reverses the values", () => {
  const sorted = sortRows(
    [
      row({ requestedAt: "2026-08-01T00:00:00Z", operationId: "old" }),
      row({ requestedAt: "2026-08-30T00:00:00Z", operationId: "new" }),
    ],
    { key: "requestedAt", dir: "desc" },
  );

  assert.deepEqual(
    sorted.map((item) => item.operationId),
    ["new", "old"],
  );
});

test("blank cells stay at the bottom in both directions", () => {
  const rows = [
    row({ operationId: "blank", requestedAt: "" }),
    row({ operationId: "early", requestedAt: "2026-08-01T00:00:00Z" }),
    row({ operationId: "late", requestedAt: "2026-08-30T00:00:00Z" }),
  ];

  assert.equal(
    sortRows(rows, { key: "requestedAt", dir: "asc" }).at(-1)?.operationId,
    "blank",
  );
  assert.equal(
    sortRows(rows, { key: "requestedAt", dir: "desc" }).at(-1)?.operationId,
    "blank",
  );
});

test("every sort key produces a total order without throwing", () => {
  const keys: SortKey[] = [
    "assetName",
    "operationId",
    "requestJustification",
    "requestedByName",
    "requestedByEmail",
    "requestedAt",
    "approvedAt",
    "progress",
  ];
  const rows = [
    row({ operationId: "b", requestJustification: "", approvedAt: "" }),
    requestedRow({
      operationId: "a",
      assetName: "",
      requestedByName: "",
      requestedByEmail: "",
      requestedAt: "",
      approvedAt: "",
    }),
    row({ operationId: "c" }),
  ];

  for (const key of keys) {
    for (const dir of ["asc", "desc"] as const) {
      const sorted = sortRows(rows, { key, dir });
      assert.equal(sorted.length, 3, `${key} ${dir}`);
      assert.deepEqual(
        [...sorted].map((item) => item.operationId).sort(),
        ["a", "b", "c"],
        `${key} ${dir}`,
      );
    }
  }
});

test("sorting does not mutate the array it was given", () => {
  const rows = [row({ operationId: "z" }), row({ operationId: "a" })];

  sortRows(rows, { key: "operationId", dir: "asc" });

  assert.deepEqual(
    rows.map((item) => item.operationId),
    ["z", "a"],
  );
});

test("ties keep the todo-first base order instead of the ledger scan order", () => {
  const sorted = sortRows(
    [
      row({ operationId: "z_ready", requestJustification: "" }),
      requestedRow({
        operationId: "b_broken",
        approvalState: "APPROVED",
        requestJustification: "",
      }),
      requestedRow({
        operationId: "a_requested",
        approvalState: "REQUESTED",
        requestJustification: "",
      }),
    ],
    { key: "requestJustification", dir: "asc" },
  );

  assert.deepEqual(
    sorted.map((item) => item.operationId),
    ["a_requested", "b_broken", "z_ready"],
  );
});

test("requests that cannot be called yet come first in the base order", () => {
  const sorted = sortRequests([
    row({ operationId: "z_ready", upstreamReady: true }),
    row({ operationId: "b_broken", upstreamReady: false, approvalState: "APPROVED" }),
    row({ operationId: "a_requested", upstreamReady: false, approvalState: "REQUESTED" }),
  ]);

  assert.deepEqual(
    sorted.map((item) => item.operationId),
    ["a_requested", "b_broken", "z_ready"],
  );
});

// ── 라벨 ───────────────────────────────────────────────────────────────────

test("orphan records are labelled as missing instead of rendering a bare id", () => {
  assert.equal(
    assetLabel(t, row({ assetFound: false, assetId: "L1LwsKTSh2nF", assetName: "" })),
    "L1LwsKTSh2nF (Registry 에 없어요)",
  );
  assert.equal(assetLabel(t, row()), "사용자 테이블 MCP v1.0.0");
});

test("the requester name follows the locale, and falls back one way only", () => {
  // ⚠️ 2026-09-13: 「도구 인가 승인」의 신청자 칼럼이 영문 화면에서 한글 이름을 찍고 있었어요.
  // **브라우저 전수 검사가 이 화면을 놓쳤어요** — 행이 로드되기 전에 본문을 읽었거든요.
  // 수동 화면 확인에서 드러난 문제를 여기 단위 테스트로 고정해요.
  const bilingual = row({ requestedByName: "테스트 신청자", requestedByNameEn: "Test Requester" });
  assert.equal(requesterName(bilingual, "en"), "Test Requester");
  assert.equal(requesterName(bilingual, "ko"), "테스트 신청자");
  // 영문 표기가 없으면 영문 화면도 한글 이름을 보여줘요 — 빈 칸을 그리면 그 사람이 없는
  // 것처럼 읽혀요.
  assert.equal(
    requesterName(row({ requestedByName: "테스트 신청자", requestedByNameEn: "" }), "en"),
    "테스트 신청자",
  );
  // 한국어 화면은 «올라가지» 않아요.
  assert.equal(
    requesterName(row({ requestedByName: "", requestedByNameEn: "Test Requester" }), "ko"),
    "",
  );
  // `requesterLabel`(패널 문구)도 같은 규칙을 써요 — email 이 우선이라 이름은 폴백이에요.
  assert.equal(
    requesterLabel(
      t,
      // ⚠️ 스프레드 순서 주의 — `...bilingual` 은 «완성된 행» 이라 뒤에 두면 그 행의 email 이
      // 빈 값을 덮어써요. 처음에 그렇게 써서 이 단정이 email 을 돌려받았어요.
      row({ requestedByName: "테스트 신청자", requestedByNameEn: "Test Requester", requestedByEmail: "" }),
      "en",
    ),
    "Test Requester",
  );
});

test("the requester falls back to the name and then the sub", () => {
  assert.equal(requesterLabel(t, row()), "user@example.test");
  assert.equal(requesterLabel(t, row({ requestedByEmail: "" })), "테스트 신청자");
  assert.equal(
    requesterLabel(t, row({ requestedByEmail: "", requestedByName: "" })),
    "user-sub",
  );
  assert.equal(
    requesterLabel(t, row({ requestedByEmail: "", requestedByName: "", requestedBy: "" })),
    "(알 수 없음)",
  );
});

test("a system-created request has no default grant recipient", () => {
  const target = defaultGrantPrincipal(
    t,
    row({
      requestedBy: "system:readonly-baseline",
      requestedByName: "",
      requestedByEmail: "",
      requesterObservation: "NOT_IN_DIRECTORY",
    }),
  );

  assert.equal(target.principalId, "");
  assert.equal(target.mustPick, true);
});

test("a resolved requester is the default grant recipient", () => {
  const target = defaultGrantPrincipal(t, row());

  assert.equal(target.principalId, "user-sub");
  assert.equal(target.label, "user@example.test");
  assert.equal(target.mustPick, false);
});

test("an unobserved directory also forces an explicit pick", () => {
  assert.equal(
    defaultGrantPrincipal(t, row({ requesterObservation: "UNOBSERVED" })).mustPick,
    true,
  );
});

test("a non-person requester is described as such, not as missing permission", () => {
  const message = layerMessage(
    t,
    step({
      layer: "human_grant",
      state: "UNKNOWN",
      reason: "requester_not_in_directory",
      detail: { principalId: "system:readonly-baseline" },
    }),
  );

  assert.match(message, /system:readonly-baseline/);
  assert.match(message, /직접 골라 주세요/);
  assert.doesNotMatch(message, /권한이 없어요/);
});

// ── 1클릭 결과 문구 ────────────────────────────────────────────────────────

function approval(over: Partial<ChainApprovalResult> = {}): ChainApprovalResult {
  return {
    completed: true,
    steps: [
      { step: "tool_binding", outcome: "approved", detail: {} },
      {
        step: "human_grant",
        outcome: "created",
        detail: { subject: { kind: "principal", id: "user-sub" } },
      },
    ],
    ...over,
  };
}

test("a completed chain says what was created and that the grant covers one tool", () => {
  const message = chainApprovalMessage(t, approval());

  // 양성 대조 — 아래 음성 대조들이 공허해지지 않게 «성공 문구 자체» 를 여기서 단정해요.
  assert.match(message, /승인이 완료됐어요/);
  assert.match(message, /binding 승인/);
  assert.match(message, /사람 권한 생성/);
  assert.match(message, /user-sub/);
  assert.match(message, /이 도구 하나만/);
  assert.doesNotMatch(message, /멈췄어요/);
  assert.doesNotMatch(message, /자산 권한/);
  assert.doesNotMatch(message, /\*\*/);
  // 옛 문구가 다시 들어오면 빨개져요 — 「사슬」은 ADR·백로그의 내부 좌표라 화면에 쓰지 않아요.
  // 카탈로그 전역으로는 `forbiddenClaims.ts` 의 `internal-jargon-chain-and-wiring` 이 같은
  // 금지를 갖고 있어요. 여기 남는 이유는 이 문장이 조립되는 «결과» 를 보기 때문이에요.
  assert.doesNotMatch(message, /사슬/);
});

test("a group grant is named as a group in the result message", () => {
  const message = chainApprovalMessage(
    t,
    approval({
      steps: [
        { step: "tool_binding", outcome: "unchanged", detail: {} },
        {
          step: "human_grant",
          outcome: "created",
          detail: { subject: { kind: "group", id: "user" } },
        },
      ],
    }),
  );

  assert.match(message, /«user» 그룹/);
  assert.match(message, /사람 권한 생성/);
});

test("a partial failure names the step it stopped at and says a retry resumes", () => {
  const message = chainApprovalMessage(t, {
    completed: false,
    steps: [
      { step: "tool_binding", outcome: "approved", detail: {} },
      {
        step: "human_grant",
        outcome: "failed",
        detail: {
          status: 409,
          detail: { message: "부여 대상을 확인할 수 없어요.", reason: "principal_unverifiable" },
        },
      },
    ],
  });

  assert.match(message, /«사람 권한» 단계에서 멈췄어요/);
  assert.match(message, /409/);
  assert.match(message, /principal_unverifiable/);
  assert.match(message, /여기까지는 됐어요 — binding 승인/);
  assert.match(message, /다시 누르면 남은 단계만 이어서 해요/);
  assert.doesNotMatch(message, /승인이 완료됐어요/);
  assert.doesNotMatch(message, /사슬을 닫았어요/);
  assert.doesNotMatch(message, /\*\*/);
});

test("shared policy activation in progress is a pending status, not a failure", () => {
  const result: ChainApprovalResult = {
    completed: false,
    steps: [
      {
        step: "tool_binding",
        outcome: "failed",
        detail: {
          status: 502,
          detail: {
            message: "원장 변경은 저장됐고 공유 Gateway 정책은 활성화 중이에요.",
            reason: "shared_policy_provisioning_in_progress",
            ledger_committed: true,
            shared_policy_provisioning: {
              ok: false,
              verdict: "provisioning",
              reason: "policy is still CREATING",
            },
          },
        },
      },
    ],
  };

  const message = chainApprovalMessage(t, result);

  assert.equal(chainApprovalTone(result), "pending");
  assert.match(message, /활성화 중/);
  assert.match(message, /잠시 뒤 다시 눌러 주세요/);
  assert.doesNotMatch(message, /실패|멈췄어요|HTTP 502|원인을 고치고/);
});

test("a failure detail that is a bare string is still shown", () => {
  const message = chainApprovalMessage(t, {
    completed: false,
    steps: [
      {
        step: "tool_binding",
        outcome: "failed",
        detail: { status: 404, detail: "tool binding을 찾을 수 없어요." },
      },
    ],
  });

  assert.match(message, /tool binding을 찾을 수 없어요/);
  assert.doesNotMatch(message, /여기까지는 됐어요/);
});

test("an unknown outcome code is shown instead of being dropped", () => {
  const message = chainApprovalMessage(t, {
    completed: true,
    steps: [{ step: "brand_new_step", outcome: "brand_new_outcome", detail: {} }],
  } as unknown as ChainApprovalResult);

  assert.match(message, /brand_new_step brand_new_outcome/);
});

test("an empty step list is never reported as a completed approval", () => {
  assert.match(chainApprovalMessage(t, { completed: true, steps: [] }), /확인해 주세요/);
  assert.match(chainApprovalMessage(t, { completed: false, steps: [] }), /확인해 주세요/);
  assert.doesNotMatch(
    chainApprovalMessage(t, { completed: true, steps: [] }),
    /승인이 완료됐어요/,
  );
  assert.doesNotMatch(
    chainApprovalMessage(t, { completed: true, steps: [] }),
    /사슬을 닫았어요/,
  );
});

test("no user-facing message carries literal markdown", () => {
  const reasons: ChainLayerStatus[] = [
    step({ layer: "tool_binding", state: "MISSING", reason: "binding_requested" }),
    step({ layer: "tool_binding", state: "BLOCKED", reason: "binding_rejected" }),
    step({ layer: "tool_binding", state: "BLOCKED", reason: "binding_revoked" }),
    step({
      layer: "tool_binding",
      state: "BLOCKED",
      reason: "duplicate_gateway_action",
      detail: { approvedRowCount: 2, assetVersions: ["1.0.0", "1.0.1"] },
    }),
    step({ layer: "tool_binding", state: "BLOCKED", reason: "asset_version_mismatch" }),
    step({ layer: "tool_binding", state: "UNKNOWN", reason: "asset_version_unknown" }),
    step({ layer: "human_grant", state: "MISSING", reason: "human_grant_missing" }),
    step({ layer: "human_grant", state: "UNKNOWN", reason: "subject_groups_unobserved" }),
    step({ layer: "human_grant", state: "UNKNOWN", reason: "requester_not_in_directory" }),
    deferredGrantStep(),
    step({ layer: "human_grant", state: "SATISFIED", reason: "" }),
  ];

  for (const status of reasons) {
    assert.doesNotMatch(layerMessage(t, status), /\*\*/, status.reason || "(satisfied)");
  }
  const labels = actionLabels();
  assert.equal(labels.length, 9, "빈 순회는 공허한 통과예요");
  for (const label of labels) {
    assert.doesNotMatch(label, /\*\*/, label);
  }
  // 진행선 두 칸의 제목·설명도 이제 카탈로그 값이라, 키가 아니라 **문장** 을 봐요.
  for (const item of CHAIN_LAYERS) {
    assert.doesNotMatch(t(item.titleKey), /\*\*/, item.layer);
    assert.doesNotMatch(t(item.hintKey), /\*\*/, item.layer);
  }
  assert.doesNotMatch(blastRadiusMessage(t, "결제 MCP · transfer"), /\*\*/);
  assert.doesNotMatch(
    blastRadiusMessage(t, "결제 MCP · transfer", {
      kind: "group",
      groupLabel: "관리자만",
      memberCount: 1,
    }),
    /\*\*/,
  );
  assert.doesNotMatch(chainApprovalMessage(t, approval()), /\*\*/);
});

test("the grant button label does not promise the requester specifically", () => {
  assert.doesNotMatch(actionLabel(t, "grant_human"), /신청자/);
  assert.doesNotMatch(actionLabel(t, "approve_chain"), /신청자/);
});

// ── IH-173 ①-c 후속 (2026-09-06 적대적 검증) ─────────────────────────────────────────
//
// 목록 ⑦칸의 초록은 «어느 주체에 대한» 관측인지가 붙어야 해요. 서버는 ⑦ 를
// `principal_id or binding.created_by` 로 판정하니, 관리자가 부여 대상을 그룹이나 다른 사람으로
// 바꿔 관측한 초록을 그대로 올리면 목록이 「신청자가 부를 수 있다」로 읽혀요 — 초록 배지인데
// 호출은 거부되는 IH-127 계열이에요.
//
// 음성 대조: `liftObservationForRequester` 를 `() => true` 로 되돌리면 아래 세 단정이 빨개져요.

test("an observation for a different subject never reaches the list dot", () => {
  const requester = "principal-requester";
  // 신청자 기준 관측만 올라가요.
  assert.equal(liftObservationForRequester(requester, requester), true);
  // 그룹으로 바꿔 관측한 것은 안 올라가요 — 그룹이 열렸다고 신청자가 부를 수 있는 건 아니에요.
  assert.equal(liftObservationForRequester("group:admin", requester), false);
  assert.equal(liftObservationForRequester("group:user", requester), false);
  // 다른 사람으로 바꿔 관측한 것도 안 올라가요.
  assert.equal(liftObservationForRequester("principal-someone-else", requester), false);
});

test("an unresolved requester never gets a green dot from an empty subject", () => {
  // `defaultGrantPrincipal.mustPick` 인 행은 기대 주체가 없어요. 「빈 주체로 관측했다」를
  // 「신청자로 관측했다」로 접으면 같은 거짓이라, 올리지 않고 회색으로 둬요.
  assert.equal(liftObservationForRequester("", ""), false);
  assert.equal(liftObservationForRequester("group:admin", ""), false);
  assert.equal(liftObservationForRequester("principal-anyone", ""), false);
});

test("a refused lift leaves the dot grey, not green", () => {
  // `liftObservationForRequester` 가 false 를 주면 부모가 `observed[key]` 를 안 채워요.
  // 그 상태를 `progressSteps(row, undefined)` 가 재현해요 — 목록 payload 그대로여야 하고,
  // ⑦칸이 초록이면 IH-161 위반이에요. 위 두 테스트가 「올릴지」를, 이 테스트가 「안 올렸을 때
  // 무엇이 보이나」를 고정해요.
  const deferred = row({
    steps: [step({ layer: "tool_binding" }), deferredGrantStep()],
  });
  const refused = progressSteps(deferred, undefined);
  assert.equal(layerTone(stepFor(refused, "human_grant")!.state), "unknown");
  assert.deepEqual(refused, deferred.steps);
});

// ── ⑦ 판정의 주체 공시 (2026-09-06 브라우저 e2e 가 잡은 high) ─────────────────────────
//
// 그룹 모드에서 다른 그룹을 골라도 진단은 여전히 **신청자 + 그 사람의 그룹** 기준이에요
// (`access_router.diagnose_authorization_request` 의 `subject = principal_id or created_by`).
// 라벨 없이 「충족」만 보여주면 화면이 「그 그룹이 부를 수 있다」는 거짓을 말해요.
// 진단 라우트가 `principal_id` 만 받아서 그룹을 실을 수 없으니, «측정한 것을 그대로 적는»
// 쪽으로 닫았어요.
//
// 음성 대조: 공시 블록이나 그룹 모드 경고를 지우면 이 테스트가 빨개져요.
//
// ⚠️ i18n 이후 이 두 테스트의 «문장» 단정은 `.tsx` 에서 사라진 한국어를 찾고 있었어요. 배선은
// 소스에서(키를 그리는지), 문구는 카탈로그에서(그 키가 무엇이라고 말하는지) 각각 봐요.

test("IA-107: the action calls the requester-bound facade with no subject input", () => {
  // 패널이 사라졌으니 주체 공시·그룹 경고도 없어요 — 애초에 주체를 고르지 않아요.
  assert.match(toolAuthorizationClientSource, /validRequesterDiagnosis\(target, expectedRequester, diagnosis\)/);
  assert.doesNotMatch(toolAuthorizationClientSource, /subjectGroups/);
  assert.doesNotMatch(toolAuthorizationClientSource, /subjectNoteGroupWarning/);
  assert.doesNotMatch(toolAuthorizationClientSource, /mode === "group"/);
  assert.doesNotMatch(toolAuthorizationClientSource, /PLATFORM_GRANT_GROUPS/);
  // 신청자 미확정(`mustPick`)이면 조작을 열지 않고, 임의 principal 입력도 없어요.
  assert.match(toolAuthorizationClientSource, /grantDefault\.mustPick/);
  assert.match(toolAuthorizationClientSource, /toolAuthorization\.requesterUnverifiable/);
  // facade 함수는 target 하나만 받고 body 를 싣지 않아요.
  assert.doesNotMatch(
    authorizationRequestApiSource,
    /approve-for-requester[\s\S]{0,200}?grantBody/,
    "requester-bound facade 가 주체 본문을 실으면 임의 principal 이 되돌아와요",
  );
});

test("a request row still offers the tool-axis screen for extra grants and revoke", () => {
  // ⚠️ 2026-09-20 사용자 피드백: 부여가 끝난 뒤 관리자가 「다른 사람에게 부여」·「회수」를
  //    이 화면에서 찾아요. 그 둘은 도구 축(`/admin/tool-access`)이라, 링크가 «조작 가능 여부와
  //    무관하게» 행마다 떠 있어야 해요. 딥링크 좌표(asset·tool) 둘을 다 실어야 도구가
  //    미리 골라져요.
  assert.match(toolAuthorizationClientSource, /manageGrantsLink/);
  assert.match(
    toolAuthorizationClientSource,
    /\/admin\/tool-access\?asset=\$\{encodeURIComponent\(row\.assetId\)\}/,
  );
  assert.match(toolAuthorizationClientSource, /&tool=\$\{encodeURIComponent\(row\.operationId\)\}/);
});

test("the tool-axis screen reads that deep link and says so when the asset is gone", () => {
  const source = readFileSync(
    new URL("../components/admin/tool-access/ToolAccessClient.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /useSearchParams/);
  assert.match(source, /params\.get\("asset"\)/);
  assert.match(source, /params\.get\("tool"\)/);
  assert.match(source, /linkedAssetMissing/);
  assert.match(source, /toolAccess\.linkedAssetMissing/);

  const page = readFileSync(
    new URL("../app/(console)/admin/tool-access/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /Suspense/);
});

test("unchanged authorization inputs keep observations across background list refreshes", () => {
  const original = row();
  assert.equal(authorizationRequestObservationKey(original), authorizationRequestObservationKey({
    ...original, agentName: "Renamed agent", requestedByName: "Updated display name",
    steps: original.steps.map(item => ({ ...item })),
  }));
  for (const changed of [
    { requestedBy: "another-requester" }, { requesterObservation: "UNOBSERVED" as const },
    { requestedAt: "2026-11-17T00:00:00Z" }, { assetVersion: "2.0.0" },
    { assetApproved: false }, { approvalState: "REQUESTED" as const },
    { steps: [step({ layer: "tool_binding", state: "UNKNOWN" }), step({ layer: "human_grant" })] },
  ]) {
    assert.notEqual(authorizationRequestObservationKey(original), authorizationRequestObservationKey(row(changed)));
  }
});

test("approval invalidates shared Agent or MCP observations without invalidating unrelated requests", () => {
  const changed = row();
  assert.equal(authorizationMutationAffectsRow(row({ assetId: "different-mcp" }), changed), true);
  assert.equal(authorizationMutationAffectsRow(row({ agentId: "different-agent", operationId: "different-op" }), changed), true);
  assert.equal(authorizationMutationAffectsRow(row({ agentId: "different-agent", assetId: "different-mcp" }), changed), false);
});

test("diagnosis admission requires exact coordinates, original requester and both consistent layers", () => {
  const original = row();
  const target = { agentId: original.agentId, assetId: original.assetId,
    assetVersion: original.assetVersion, operationId: original.operationId };
  const diagnosis: AuthorizationRequestDiagnosis = {
    ...target, subjectPrincipalId: original.requestedBy, requesterObservation: "RESOLVED",
    subjectGroups: ["user"], sensitivity: "UPDATE", sensitivityStatus: "observed",
    sensitivityReason: "", sensitivitySource: "name_guess", ready: true,
    steps: [step({ layer: "tool_binding", state: "SATISFIED" }), step({ layer: "human_grant", state: "SATISFIED" })],
  };
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, diagnosis), true);
  for (const field of ["agentId", "assetId", "assetVersion", "operationId"] as const) {
    assert.equal(validRequesterDiagnosis(target, original.requestedBy, { ...diagnosis, [field]: "other" }), false);
  }
  assert.equal(validRequesterDiagnosis(target, "another-requester", diagnosis), false);
  assert.equal(validRequesterDiagnosis(target, "", diagnosis), false);
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, { ...diagnosis, requesterObservation: "UNOBSERVED" }), false);
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, { ...diagnosis, ready: false }), false);
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, { ...diagnosis, steps: [diagnosis.steps[0]] }), false);
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, { ...diagnosis, steps: [diagnosis.steps[0], diagnosis.steps[0]] }), false);
  const broken = JSON.parse(JSON.stringify(diagnosis));
  broken.steps[1].state = "unexpected";
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, broken), false);
  assert.equal(validRequesterDiagnosis(target, original.requestedBy, { ...diagnosis, ready: false,
    steps: [step({ layer: "tool_binding", state: "MISSING" }), step({ layer: "human_grant", state: "UNKNOWN" })] }), true);
});
