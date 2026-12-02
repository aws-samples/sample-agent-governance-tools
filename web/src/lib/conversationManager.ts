export type ConversationManagerObservation = {
  name: string;
  parameters: Record<string, unknown>;
};

/**
 * 순수 모듈이라 훅도 async 도 못 써요 — 렌더 지점의 번역 함수를 인자로 받아요
 * (`src/i18n/AGENTS.md` 규칙 3). 호출부는 이미 `useTranslations("playground")` 를 갖고 있어요.
 */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function observation(value: unknown): ConversationManagerObservation | null {
  const node = object(value);
  const parameters = object(node?.parameters);
  if (typeof node?.name !== "string" || !node.name || parameters === null) {
    return null;
  }
  return { name: node.name, parameters };
}

export function conversationManagerFromVerifyReport(
  report: unknown,
): ConversationManagerObservation | null {
  return observation(object(report)?.conversation_manager);
}

export function conversationManagerFromDescriptor(
  descriptors: unknown,
): ConversationManagerObservation | null {
  const agent = object(object(descriptors)?.agent);
  const manager = object(agent?.conversationManager);
  return observation(manager?.actual);
}

export function conversationManagerLabel(
  t: Translate,
  manager: ConversationManagerObservation,
): string {
  if (manager.name === "SlidingWindowConversationManager") {
    return `Sliding window (${String(manager.parameters.window_size ?? "?")})`;
  }
  if (manager.name === "NullConversationManager") {
    return t("conversationManager.null");
  }
  return manager.name;
}
