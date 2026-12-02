// Cognito 실패 이름을 «문구» 가 아니라 «메시지 키» 로 옮겨요.
//
// 이 파일은 컴포넌트가 아닌 순수 모듈이라 `useTranslations` 도 `getTranslations` 도 쓸 수
// 없어요(i18n/AGENTS.md 규칙 3). 그래서 `auth` namespace 의 키를 돌려주고, 렌더 지점인
// `app/login/LoginClient.tsx` 가 `t(key)` 로 풀어요.
//
// ⚠️ `switch` 의 case 라벨(Cognito 예외 이름)은 «데이터» 예요 — AWS 가 정한 값이라
// 번역하거나 바꾸면 매핑이 조용히 실패해요.
//
// ⚠️ `NotAuthorizedException` 과 `UserNotFoundException` 이 같은 키를 돌려주는 것은 의도예요.
// 두 경우를 다르게 말하면 계정 존재 여부가 새어나가요(account enumeration).
export function loginErrorMessageKey(error: unknown): string {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name: unknown }).name)
      : "";

  switch (name) {
    case "NotAuthorizedException":
    case "UserNotFoundException":
      return "loginError.invalidCredentials";
    case "CodeMismatchException":
    case "ExpiredCodeException":
      return "loginError.codeMismatch";
    case "InvalidPasswordException":
      return "loginError.weakPassword";
    case "LimitExceededException":
      return "loginError.tooManyAttempts";
    default:
      return "loginError.generic";
  }
}
