// `.ts` 확장자를 붙여요 — 이 모듈은 `node --experimental-strip-types` 로 도는 테스트에서도
// import 되고, 그 로더는 확장자를 추론해 주지 않아요. 리포의 다른 테스트 대상 모듈도 같아요.
import type { ApiError } from "./client.ts";
import { apiErrorServerReason } from "./client.ts";

// 백엔드가 코드로 내려보낸 시스템·오류 메시지를 현재 로케일 문장으로 바꿔요.
//
// 계약은 `api/src/agora/shared/message_codes.py` 쪽에 있어요:
//
//     {"code": "deploy.runtime_name_taken", "params": {"name": "order-bot"},
//      "message": "「order-bot」 이름의 에이전트가 …"}
//
// 우리는 `code` 로 `messageCodes` namespace 에서 문장을 찾고, `params` 를 ICU 인자로 꽂아요.
// `message` 는 «폴백일 뿐» 이고 항상 한국어예요 — 영어 화면에서 이걸 쓰면 그 자리만 한국어로
// 남아요. 그래서 코드가 있으면 반드시 코드 쪽을 써요.
//
// ⚠️ 폴백을 없애지 마세요. 서버 라우터 200여 곳 중 코드를 실어 보내는 곳부터 차차 옮기는
// 중이라(헤일리님 결정, 2026-09-09), 코드가 «없는» 응답이 정상적으로 존재해요. 그때는
// 지금까지와 똑같이 서버 문장을 보여주는 게 맞아요 — 빈 화면이나 코드 이름을 보여주는 것보다요.

/**
 * `messageCodes` namespace 로 만든 번역기. `useTranslations("messageCodes")` 또는
 * `await getTranslations("messageCodes")` 의 반환값을 그대로 넘기면 돼요.
 *
 * 구조 타입으로 받는 이유 — 이 모듈은 서버 컴포넌트·클라이언트 컴포넌트·순수 함수 어디서나
 * 불려요. next-intl 의 정확한 제네릭 타입을 요구하면 호출부마다 타입이 갈라져요.
 */
export type MessageCodeTranslator = {
  (key: string, values?: Record<string, unknown>): string;
  has: (key: string) => boolean;
};

/** 서버 detail 에서 코드와 인자를 꺼내요. 형태가 안 맞으면 `undefined`. */
export function readMessageCode(
  error: unknown,
): { code: string; params: Record<string, unknown> } | undefined {
  if (!error || typeof error !== "object") return undefined;
  const detail = (error as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object") return undefined;

  const code = (detail as { code?: unknown }).code;
  if (typeof code !== "string" || !code.trim()) return undefined;

  const rawParams = (detail as { params?: unknown }).params;
  const params =
    rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
      ? (rawParams as Record<string, unknown>)
      : {};

  return { code: code.trim(), params };
}

/**
 * 오류를 사람이 읽을 문장으로 바꿔요. 우선순위는 코드 → 서버 문장 → 마지막 폴백.
 *
 * `t.has(code)` 로 먼저 확인하는 게 핵심이에요. next-intl 은 없는 키에 대해 키 이름을
 * 돌려주거나 던지는데, 둘 다 화면에 `deploy.runtime_name_taken` 이 그대로 찍히는 결과예요.
 * 서버가 웹보다 새 코드를 알고 있는 배포 순서(백엔드 먼저)에서 실제로 일어나요.
 *
 * @param error   `ApiError` 이거나 아무 값
 * @param t       `messageCodes` namespace 번역기
 * @param fallback 코드도 서버 문장도 없을 때 쓸 문장. 호출부가 자기 화면 말투로 넘겨요.
 */
export function messageFromError(
  error: unknown,
  t: MessageCodeTranslator,
  fallback: string,
): string {
  const parsed = readMessageCode(error);
  if (parsed && t.has(parsed.code)) {
    try {
      return t(parsed.code, parsed.params);
    } catch {
      // ICU 인자가 빠졌거나 문장에 이스케이프 안 된 중괄호가 있을 때 던져요. 오류를 «보여주는»
      // 경로가 자기 때문에 죽으면 사용자는 원래 오류 대신 빈 화면을 봐요 — 폴백으로 내려가요.
    }
  }

  const serverReason = isApiError(error) ? apiErrorServerReason(error) : undefined;
  if (serverReason) return serverReason;

  if (error instanceof Error && error.message.trim()) return error.message;

  return fallback;
}

/**
 * 서버가 준 복구 안내(`remediation`). 아직 코드화되지 않아 한국어일 수 있어요.
 *
 * 별도 함수로 둔 이유 — 이건 «본문 문장이 아니라 처방» 이라 화면이 다른 자리에 보여줘요.
 * 그리고 코드화가 끝나기 전까지 영어 화면에서 이 값이 한국어라는 사실을 호출부가 알아야 해요.
 */
export function remediationFromError(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const detail = (error as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object") return undefined;
  const value = (detail as { remediation?: unknown }).remediation;
  return typeof value === "string" && value.trim() ? value : undefined;
}

function isApiError(error: unknown): error is ApiError {
  return (
    !!error &&
    typeof error === "object" &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
  );
}
