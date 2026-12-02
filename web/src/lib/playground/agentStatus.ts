/**
 * 「이 agent 상태」 카드 — 비개발자가 읽는 실행 구성 (MO-50).
 *
 * 기존 `RunConfigPanel` 은 행마다 **선언**과 **실체**를 나란히 세워서 독자가 직접 대조하게
 * 했어요. 그 대조는 우리가 거짓말하지 않으려고 만든 장치인데, 비개발자에게는 「뭘 믿어야
 * 하죠?」로 읽혀요. 그래서 이 모듈은 **선언을 앞면 값으로, 대조 결과를 상태 태그 하나로** 접어요.
 *
 * ⚠️ 접는 것과 없애는 것은 달라요. 지키는 규율 셋이에요.
 *
 * 1. **미관측을 「정상」으로 접지 않아요.** 그래서 태그가 2값이 아니라 3값이에요
 *    (`ok`·`attention`·`unknown`, ADR-0037 §4). selfcheck 미지원·관측 실패는 `unknown` 이고,
 *    「점검 필요」와도 다른 사실이라 값을 따로 둬요.
 * 2. **상태는 카드마다 따로 판정돼요.** 화면 전체 모드가 아니에요 — 모델은 정상인데 도구는
 *    점검 필요, 기억은 확인 중인 조합이 실제로 흔해요.
 * 3. **추측한 이름을 인쇄하지 않아요.** 모델 표시 이름은 alias 4값 폐쇄집합에만 있는 표를
 *    쓰고, 표 밖이면 alias 원문을 그대로 보여줘요.
 *
 * 판정 규칙과 출처는 `docs/design/playground-nonexpert-ui-mockup.html` §3.1 이 단일 출처예요.
 */

import {
  type AgentRunConfig,
  isObserved,
  limitView,
  memoryDeclarationView,
  memoryObservationView,
  sessionMemoryAttached,
  type ToolApproval,
  type ToolGrant,
  type ToolRow,
  type ToolRowStatus,
  toolRows,
  type Translate,
} from "./runConfig.ts";

/**
 * 카드 상태.
 *
 * - `ok` — 선언과 실체가 대조돼서 맞았어요.
 * - `attention` — 대조가 어긋났어요(사람이 손봐야 해요).
 * - `unknown` — 실체를 관측하지 못했어요. **통과가 아니에요.**
 * - `null` — 판정 대상이 아닌 카드(꺼진 기억·긴 대화 안내). 태그를 안 그려요.
 */
export type StatusLevel = "ok" | "attention" | "unknown";

/** 도구 한 줄. 등록 축과 승인 축을 문장 하나로 접되 의미는 갈라 둬요. */
export type StatusToolLine = {
  /** 도구 이름(operation). */
  name: string;
  /** 어디서 온 도구인가 — MCP Target 이름, 내장 도구면 그 표시. */
  source: string;
  /**
   * `waiting` = ④ 관리자 승인 대기, `ungranted` = ⑦ 이 호출자에게 권한 없음 (IH-195).
   * 둘을 한 값으로 뭉치면 화면이 처방을 틀리게 말해요 — 도구 승인과 사람 권한 부여는
   * 요청할 상대가 달라요.
   */
  level: StatusLevel | "waiting" | "ungranted";
  text: string;
};

export type AgentStatusCard = {
  id: "model" | "tools" | "memory" | "context";
  /** 카드 제목. */
  title: string;
  /** 앞면 값 한 줄. */
  value: string;
  level: StatusLevel | null;
  /** 태그 문구. `level` 이 null 이면 빈 문자열. */
  levelLabel: string;
  /** 보조 태그 — 지금은 「승인 대기 N개」 하나예요. 오류가 아니라 정상 상태라 갈라 둬요. */
  extraLabel: string;
  /** 값 밑 한 문장. 없으면 빈 문자열. */
  support: string;
  /** 도구 카드만 — 도구별 한 줄. */
  tools: StatusToolLine[];
  /**
   * 접힌 상세 행.
   *
   * ⚠️ **도구 카드는 비어 있어요**(헤일리님 지시, 2026-09-12). 기대 등록 이름·runtime 등록
   * 목록·판정 불가 산문은 비개발자 화면에서 필요 없다는 판단이에요. 도구 상태 자체는
   * `tools` 의 한 줄이 말해요.
   */
  detail: { key: string; value: string }[];
};

/**
 * 모델 표시 이름 — alias 는 **4값 폐쇄집합**이에요
 * (`api/src/agora/shared/bedrock_models.py` `MODEL_ID_MAP`).
 *
 * 그래서 이 표는 「추측」이 아니라 그 계약의 표시 이름이에요. 표에 없는 값이 오면 새 모델이
 * 추가됐다는 뜻이니 **alias 원문을 그대로** 보여줘요. 지어낸 이름을 인쇄하지 않아요.
 */
export const MODEL_DISPLAY_NAMES: Record<string, string> = {
  "sonnet-5": "Claude Sonnet 5",
  "opus-4-8": "Claude Opus 4.8",
  "sonnet-4-6": "Claude Sonnet 4.6",
  "haiku-4-5": "Claude Haiku 4.5",
};

export function modelDisplayName(alias: string): string {
  return MODEL_DISPLAY_NAMES[alias] ?? alias;
}

function levelLabel(t: Translate, level: StatusLevel | null): string {
  if (level === "ok") return t("status.level.ok");
  if (level === "attention") return t("status.level.attention");
  if (level === "unknown") return t("status.level.unknown");
  return "";
}

/** 관측 못 한 값 자리 — 「없음」이 아니라 「확인 못 했어요」예요. */
function unobservedValue(t: Translate): string {
  return t("status.value.unchecked");
}

function modelCard(t: Translate, config: AgentRunConfig): AgentStatusCard {
  const declared = config.declared.model;
  const reconciliation = config.model_reconciliation;
  const detail = [
    {
      key: t("status.detailKey.declaredModelId"),
      value: reconciliation.expected_model_id
        ?? declared?.bedrock_model_id
        ?? unobservedValue(t),
    },
    {
      key: t("status.detailKey.observedModelId"),
      value: reconciliation.observed_model_id ?? unobservedValue(t),
    },
  ];
  if (declared === null) {
    // 원장에 현재 모델 계약과 맞는 선언이 없어요 — 대조할 기준 자체가 없으니 점검 대상이에요.
    return {
      id: "model",
      title: t("status.model.title"),
      value: t("status.model.noDeclarationValue"),
      level: "attention",
      levelLabel: levelLabel(t, "attention"),
      extraLabel: "",
      support: t("status.model.noDeclarationSupport"),
      tools: [],
      detail,
    };
  }
  const level: StatusLevel = reconciliation.verdict === "coherent"
    ? "ok"
    : reconciliation.verdict === "diverged"
      ? "attention"
      : "unknown";
  return {
    id: "model",
    title: t("status.model.title"),
    value: modelDisplayName(declared.alias),
    level,
    levelLabel: levelLabel(t, level),
    extraLabel: "",
    support: level === "ok"
      ? t("status.model.coherent")
      : level === "attention"
        ? t("status.model.diverged")
        : t("status.model.unknown"),
    tools: [],
    detail,
  };
}

/** 도구 한 줄의 상태. 등록 축이 먼저예요 — 안 올라간 도구는 승인 상태를 말할 필요가 없어요.
 *
 * ⚠️ **⑦(사용자 권한)도 봐요** (IH-195). 예전에는 ④ 만 읽어서, 관리자가 사용자 권한을
 * 회수해도 이 줄이 「부를 수 있어요」를 유지했어요(2026-09-20 관측). 두 층을 모두 통과해야
 * 호출이 되니 한 축만 보고 초록을 주면 화면이 거짓을 말해요.
 *
 * 순서에 의미가 있어요: ④ 를 ⑦ 보다 먼저 봐요. ④ 가 미승인이면 interceptor 도 ④ 에서 먼저
 * 거부하니(`_authorize_tool` 의 관문 순서) 화면과 실제 거부 사유가 같아져요.
 */
export function toolLineLevel(
  status: ToolRowStatus,
  approval: ToolApproval,
  // **필수예요.** 기본값을 두면 이 인자를 잊은 호출자가 조용히 한 축만 보고 판정해요 —
  // 그게 IH-195 의 원인이었어요. 잊으면 컴파일이 막히게 둬요.
  grant: ToolGrant,
): StatusLevel | "waiting" | "ungranted" {
  if (status === "missing") return "attention";
  if (approval === "not_requested") return "attention";
  if (approval === "pending_approval") return "waiting";
  if (status === "undetermined" || status === "unobserved") return "unknown";
  if (approval === "unobserved") return "unknown";
  // ⑦ 는 ④ 를 통과한 뒤에만 의미가 있어요.
  if (grant === "missing") return "ungranted";
  if (grant === "unobserved") return "unknown";
  return "ok";
}

function toolLineText(
  t: Translate,
  level: StatusLevel | "waiting" | "ungranted",
  row: ToolRow,
): string {
  if (level === "attention") {
    return row.status === "missing"
      ? t("status.tool.line.missing")
      : t("status.tool.line.notRequested");
  }
  if (level === "waiting") return t("status.tool.line.pending");
  if (level === "ungranted") return t("status.tool.line.ungranted");
  if (level === "unknown") return t("status.tool.line.unchecked");
  return t("status.tool.line.callable");
}

function toolsCard(t: Translate, config: AgentRunConfig): AgentStatusCard {
  const rows = toolRows(config);
  const lines: StatusToolLine[] = rows.map((row) => {
    const level = toolLineLevel(row.status, row.approval, row.grant);
    const colon = row.label.indexOf(":");
    // 첨부 skill 은 `target:operation` 규약을 안 따라요 — AgentSkills 가 skill 을 `skills`
    // 도구 하나로 합쳐 노출해서 `label` 에 붙인 skill 이름들이 그대로 와요. 콜론 규칙을
    // 그대로 적용하면 이름이 잘리고, 출처가 「내장 도구」로 잘못 읽혀요.
    const isSkill = row.kind === "skill";
    const isAgent = row.kind === "agent";
    return {
      // `label` 은 `target:operation` 형태라 이름과 출처를 갈라 쓸 수 있어요. 내장 도구는
      // 콜론이 없어서 이름만 남고 출처 자리에 「내장 도구」가 들어가요.
      name: !isSkill && !isAgent && colon >= 0 ? row.label.slice(colon + 1) : row.label,
      source: isAgent ? t("status.tool.agentSource") : isSkill
        ? t("status.tool.skillSource")
        : colon >= 0
          ? row.label.slice(0, colon)
          : t("status.tool.builtinSource"),
      level,
      text: toolLineText(t, level, row),
    };
  });
  if (lines.length === 0) {
    return {
      id: "tools",
      title: t("status.tool.title"),
      value: t("status.tool.none"),
      level: null,
      levelLabel: "",
      extraLabel: "",
      support: "",
      tools: [],
      detail: [],
    };
  }
  const usable = lines.filter((line) => line.level === "ok").length;
  const waiting = lines.filter((line) => line.level === "waiting").length;
  // ⑦ 가 없는 줄. ④ 승인 대기와 **따로 세요** — 처방이 달라요(도구 승인 vs 사람 권한 부여).
  const ungranted = lines.filter((line) => line.level === "ungranted").length;
  const attention = lines.some((line) => line.level === "attention");
  const unknown = lines.some((line) => line.level === "unknown");
  // ⑦ 가 없는 줄이 있으면 카드는 초록이 아니에요 — 그 사람은 지금 못 불러요.
  const level: StatusLevel = attention
    ? "attention"
    : unknown ? "unknown" : ungranted > 0 ? "attention" : "ok";
  const value = level === "unknown"
    ? t("status.tool.declaredChecking", { count: lines.length })
    : usable === lines.length
      ? t("status.tool.allUsable", { count: lines.length })
      : t("status.tool.someUsable", { count: lines.length, usable });
  return {
    id: "tools",
    title: t("status.tool.title"),
    value,
    level,
    // ⚠️ 승인 대기가 있고 나머지가 멀쩡하면 **초록 태그를 그리지 않아요.** 라이브에서
    // 「19개 중 9개 사용 가능 · 정상 · 승인 대기 10개」로 나왔는데, 「정상」이 바로 옆의
    // 「9개만 사용 가능」과 모순되게 읽혔어요(2026-09-12 브라우저 확인). 상태는 그대로
    // `ok` 라서 카드 테두리·판정은 유지되고, 화면에서는 대기 태그 하나만 말해요.
    levelLabel: level === "ok" && waiting > 0 ? "" : levelLabel(t, level),
    // 승인 대기는 **오류가 아니에요** — 목록에는 보이고 호출은 거부되는 게 정상 상태예요
    // (ADR-0099 §4.6 «listed but denied»). 그래서 상태 태그와 섞지 않고 따로 붙여요.
    extraLabel: waiting > 0
      ? t("status.tool.waiting", { count: waiting })
      : ungranted > 0
        ? t("status.tool.ungranted", { count: ungranted })
        : "",
    support: "",
    tools: lines,
    // 헤일리님 지시(2026-09-12): 도구 카드에는 「자세히」를 두지 않아요.
    detail: [],
  };
}

function memoryCard(t: Translate, config: AgentRunConfig): AgentStatusCard {
  const declared = memoryDeclarationView(t, config.declared.memory);
  const observed = memoryObservationView(config.observed);
  const attached = sessionMemoryAttached(config.observed);
  const verdict = config.memory_reconciliation.verdict;
  const strategyText = declared.strategies.length === 0
    ? t("status.memory.noStrategies")
    : [
      declared.strategies.map((strategy) => strategy.name).join(", "),
      declared.retentionLabel ?? "",
    ].filter(Boolean).join(" · ");
  const detail = [
    { key: t("status.detailKey.declaredStrategies"), value: strategyText },
    {
      key: t("status.detailKey.observedStrategies"),
      value: observed?.strategies === null || observed === null
        ? unobservedValue(t)
        : observed.strategies.length === 0
          ? t("status.memory.noObservedStrategies")
          : observed.strategies.join(", "),
    },
    {
      key: t("status.detailKey.sessionAttached"),
      value: attached === null
        ? unobservedValue(t)
        : attached
          ? t("status.memory.attached")
          : t("status.memory.notAttached"),
    },
    {
      key: t("status.detailKey.retrievalNamespaces"),
      value: observed?.runtimeRetrievalNamespaces === null
        || observed === null
        || observed.runtimeRetrievalNamespaces === null
        ? unobservedValue(t)
        : observed.runtimeRetrievalNamespaces.length === 0
          ? t("status.memory.noRetrievalNamespaces")
          : observed.runtimeRetrievalNamespaces.join(", "),
    },
  ];
  if (!declared.enabled) {
    // 선언 자체가 안 읽히는 경우(빈 mode)와 「끔」은 다른 사실이에요.
    const disabled = config.declared.memory.mode === "DISABLED";
    return {
      id: "memory",
      title: t("status.memory.title"),
      value: disabled ? t("status.memory.off") : unobservedValue(t),
      // 기억을 끈 건 오류가 아니에요 — 태그를 안 그려요.
      level: disabled ? null : "unknown",
      levelLabel: disabled ? "" : levelLabel(t, "unknown"),
      extraLabel: "",
      support: disabled ? t("status.memory.offSupport") : t("status.memory.modeUnknown"),
      tools: [],
      detail,
    };
  }
  const level: StatusLevel = attached === false || verdict === "diverged"
    ? "attention"
    : attached === null || verdict === "unknown"
      ? "unknown"
      : "ok";
  const support = attached === false
    ? t("status.memory.notAttachedSupport")
    : verdict === "diverged"
      ? t("status.memory.divergedSupport")
      : level === "unknown"
        ? t("status.memory.unknownSupport")
        : t("status.memory.onSupport");
  return {
    id: "memory",
    title: t("status.memory.title"),
    value: t("status.memory.on"),
    level,
    levelLabel: levelLabel(t, level),
    extraLabel: "",
    support,
    tools: [],
    detail,
  };
}

function contextCard(t: Translate, config: AgentRunConfig): AgentStatusCard {
  // 라이브 selfcheck 관측이 있으면 그걸 쓰고, 없으면 배포 검증 때 기록된 관측으로 내려가요.
  const manager = config.observed.conversation_manager
    ?? config.declared.conversation_manager?.actual
    ?? null;
  const limits = limitView(config.observed);
  const detail = [
    {
      key: t("status.detailKey.contextStrategy"),
      value: manager?.name ?? unobservedValue(t),
    },
    {
      key: t("status.detailKey.limits"),
      value: limits.rows.length === 0
        ? unobservedValue(t)
        : limits.rows.map((limit) => `${limit.key}=${limit.value}`).join(" · "),
    },
  ];
  const value = manager === null
    ? isObserved(config.observed)
      // 관측은 됐는데 manager 가 없어요 — 「관리 안 함」이 관측된 사실이에요.
      ? t("status.context.noTrim")
      : unobservedValue(t)
    : t("status.context.trims");
  return {
    id: "context",
    title: t("status.context.title"),
    value,
    // 긴 대화 처리 방식은 옳고 그름이 아니라 사실이라 태그를 안 그려요.
    level: null,
    levelLabel: "",
    extraLabel: "",
    support: manager === null && !isObserved(config.observed)
      ? ""
      : t("status.context.support"),
    tools: [],
    detail,
  };
}

export function agentStatusCards(
  t: Translate,
  config: AgentRunConfig,
): AgentStatusCard[] {
  return [
    modelCard(t, config),
    memoryCard(t, config),
    toolsCard(t, config),
    contextCard(t, config),
  ];
}

/**
 * 실패한 도구의 **관측된** 사유. 없으면 `null` 이에요.
 *
 * ⚠️ 이 값은 agent 가 준 문자열이 아니라 **원장에서 온 상태**예요. 도구 인가 거부 사유 문장은
 * Playground 로 오지 않아요 — 라이브 런타임 로그 2,745건을 훑어 확인했어요(2026-09-12): 거부
 * 문장은 이 화면이 걷어내는 OTel span 본문 안에 있고 평문 로그 줄에는 없어요. 그래서 사유를
 * 「추론」하지 않고, 우리가 이미 관측한 승인 상태만 이어 붙여요.
 *
 * `approved` 인 도구가 실패한 경우는 `null` 이에요 — 그때 왜 실패했는지는 **관측하지 못했어요.**
 * (사용자 권한 축은 이 응답에 없어요. 그걸 「권한 없음」으로 단정하면 없는 관측을 주장해요.)
 */
/**
 * 실행 기록 카드가 말할 수 있는 실패 사유.
 *
 * 앞의 셋은 **원장 상태**(④·등록)에서 와요 — 호출 전에 이미 알 수 있는 사실이에요.
 * `human_grant_missing` 은 **span 에서 관측한 거부**예요(IH-195): ⑦ 는 호출자마다 달라서
 * 도구 목록만으로는 판정할 수 없고, 실제 거부가 있어야 알 수 있어요.
 */
export type ToolFailureCause =
  | "pending_approval"
  | "not_requested"
  | "missing"
  | "human_grant_missing";

/** 자기보고 도구 이름과 원장 상태를 잇는 키. 두 축이 같은 규약을 써야 조인이 성립해요. */
export function toolKey(targetName: string, toolName: string): string {
  return `${targetName}:${toolName}`;
}

/**
 * `toolKey` → 관측된 실패 사유. 부를 수 있는 도구는 표에 넣지 않아요(사유 미관측).
 */
/**
 * span 에서 관측한 인가 거부를 사유 표에 **덮어써요** (IH-195).
 *
 * 원장 상태(④)보다 우선해요. span 은 「그 호출이 실제로 이 사유로 거부됐다」는 사후 관측이고,
 * 원장은 「지금 이런 상태다」예요. 둘이 갈리면 실제로 일어난 일을 말하는 게 맞아요.
 *
 * 알아보지 못한 슬러그는 **버려요** — 서버가 새 사유를 보내도 화면이 키 조각을 그리지 않게요.
 */
export function mergeObservedDenials(
  causes: Record<string, ToolFailureCause>,
  denials: readonly { tool_name: string; denial_reason: string }[],
): Record<string, ToolFailureCause> {
  const merged = { ...causes };
  for (const denial of denials) {
    if (denial.denial_reason !== "human_grant_missing") continue;
    const separator = denial.tool_name.indexOf("___");
    if (separator <= 0) continue;
    merged[toolKey(
      denial.tool_name.slice(0, separator),
      denial.tool_name.slice(separator + 3),
    )] = "human_grant_missing";
  }
  return merged;
}

export function observedToolFailureCauses(
  config: AgentRunConfig | null,
): Record<string, ToolFailureCause> {
  if (config === null) return {};
  const causes: Record<string, ToolFailureCause> = {};
  for (const tool of config.declared.tools) {
    const row = toolRows(config).find((item) => item.label === tool.label);
    if (row === undefined) continue;
    const cause: ToolFailureCause | null = row.status === "missing"
      ? "missing"
      : row.approval === "not_requested"
        ? "not_requested"
        : row.approval === "pending_approval"
          ? "pending_approval"
          : null;
    if (cause !== null) causes[toolKey(tool.target_name, tool.operation)] = cause;
  }
  return causes;
}

/**
 * 승인 대기 도구 수 — 실행 기록의 힌트 카드가 읽어요.
 *
 * ⚠️ 이 값으로 「그래서 이번 턴이 막혔다」고 **단정하면 안 돼요.** 도구 인가 거부 사유는
 * Playground 로 오지 않아요(Gateway interceptor 가 판정하고 기록은 어드민 감사 조회에 남아요).
 * 화면은 「막힐 수 있어요」까지만 말해요.
 */
export function pendingApprovalToolCount(config: AgentRunConfig | null): number {
  if (config === null) return 0;
  return toolRows(config).filter(
    (row) => toolLineLevel(row.status, row.approval, row.grant) === "waiting",
  ).length;
}
