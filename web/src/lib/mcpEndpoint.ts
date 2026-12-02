/**
 * 연결형 MCP endpoint 의 스킴 규칙 (CA-31).
 *
 * AgentCore Gateway 는 MCP server target endpoint 에 `https://` 만 받아요
 * (실측 2026-08-26: `CreateGatewayTarget` → `ValidationException ... Member must satisfy
 * regular expression pattern: https://.*`). 서버도 같은 규칙으로 거절하고(정본),
 * 여기서는 connect 조회 전에 먼저 알려줘 사용자가 마지막 단계에서 502 를 받지 않게 해요.
 *
 * ⚠️ 반환값은 «문구가 아니라 메시지 키» 예요 — 순수 모듈이라 `t()` 를 부를 수 없어서,
 * `publish` 카탈로그의 키를 돌려주고 렌더 지점이 풀어내요(`src/i18n/AGENTS.md` 규칙 3).
 * 문제 없음은 계속 `null` 이라 호출부의 `if (problem)` 판정은 그대로예요.
 */
export function mcpEndpointSchemeProblem(endpoint: string): string | null {
  const value = endpoint.trim();
  if (!value) return null; // 빈 값은 다른 검사가 다뤄요.
  if (value.toLowerCase().startsWith("https://")) return null;
  if (value.toLowerCase().startsWith("http://")) {
    return "error.endpointScheme.http";
  }
  return "error.endpointScheme.notUrl";
}
