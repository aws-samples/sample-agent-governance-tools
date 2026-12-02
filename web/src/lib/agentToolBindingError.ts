import { ApiError, apiErrorServerReason } from "./api/client.ts";

/**
 * 번역 함수의 최소 계약 — `useTranslations("authorization")` 의 반환값을 그대로 받아요.
 *
 * 순수 모듈이라 훅도 `getTranslations` 도 쓸 수 없어요(`src/i18n/AGENTS.md` §3).
 */
export type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

const FALLBACK_KEY = "agentTools.bindingError.fallback";
const MISSING_SERVER_REASON_KEY = "agentTools.bindingError.missingServerReason";

/**
 * Agent × Tool 변경 실패를 InlineError에 표시할 문구로 바꿔요.
 *
 * 422는 서버가 실제로 관측한 detail만 보여줘요. detail이 없을 때 원인을 추측하면
 * 선언·버전·operation 검증 중 무엇이 실패했는지 화면이 거짓말할 수 있어요.
 *
 * ⚠️ 서버가 준 문장(`error.message`·`apiErrorServerReason`)은 **번역하지 않아요.** 출처가
 * 백엔드라 화면이 다시 쓰면 진단이 거짓말해요 — 화면이 소유하는 건 fallback 두 개뿐이에요.
 */
export function agentToolBindingErrorMessage(
  t: Translate,
  error: unknown,
): string {
  if (error instanceof ApiError && error.status === 422) {
    return apiErrorServerReason(error) ?? t(MISSING_SERVER_REASON_KEY);
  }
  return error instanceof Error ? error.message : t(FALLBACK_KEY);
}
