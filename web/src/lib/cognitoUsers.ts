import type { CognitoUser } from "./api/users";

/**
 * 이메일도 이름도 비어 있을 때 쓸 대체 문구를 «주입» 받아요.
 *
 * 순수 모듈이라 `useTranslations` 도 `getTranslations` 도 부를 수 없어요(i18n 규약 §3). 그래서
 * 기본값을 두지 않고 렌더 지점이 자기 namespace 의 `t()` 로 번역한 문구를 넘겨요 — 기본값을
 * 한국어로 두면 넘기는 걸 잊은 호출부에서 영어 화면에 한국어가 새고, 그게 조용해요.
 * 필수 인자로 두면 컴파일 단계에서 잡혀요.
 */
export function cognitoUserLabel(
  user: CognitoUser,
  unnamedLabel: string,
): string {
  return user.email.trim() || user.name.trim() || unnamedLabel;
}

export function filterCognitoUsers(
  users: CognitoUser[],
  query: string,
): CognitoUser[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return users;

  return users.filter((user) =>
    [user.name, user.email].some((value) =>
      value.toLocaleLowerCase().includes(normalized),
    ),
  );
}

export function userDisplayName(user: { name: string; name_en?: string }, locale: string): string {
  return (locale.startsWith("en") ? user.name_en || user.name : user.name || user.name_en) || "";
}
