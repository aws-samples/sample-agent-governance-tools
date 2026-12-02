import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";

import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale } from "./config";
import { loadMessages } from "./messages";

// Keep server/client formatting consistent with the container's UTC default.
// Screens that explicitly format in Asia/Seoul retain their own time zone.
const timeZone = "UTC";

// next-intl 이 요청마다 호출하는 설정 진입점이에요. 기본 경로(`src/i18n/request.ts`)라
// 플러그인에 경로를 따로 넘기지 않아요.
//
// 로케일 판정 순서:
//   ① `agora_locale` 쿠키 — 사용자가 명시적으로 고른 값. 가장 셈.
//   ② `DEFAULT_LOCALE` (English). 브라우저 언어와 무관하게 영어로 시작하고,
//      한국어는 사용자가 언어 전환 메뉴에서 명시적으로 선택해요.
//
// `requestLocale` 은 쓰지 않아요 — 그건 `[locale]` 세그먼트에서 오는 값이고, Agora 는
// 세그먼트를 두지 않아요(근거는 `config.ts` 주석).
export default getRequestConfig(async ({ locale: override }) => {
  // `getTranslations({locale: 'en'})` 처럼 명시적으로 넘긴 값이 있으면 그게 우선이에요.
  // 로케일을 못 알아보면 무시하고 아래 판정으로 내려가요.
  if (isLocale(override)) {
    return { locale: override, timeZone, messages: await loadMessages(override) };
  }

  const cookieStore = await cookies();
  const fromCookie = cookieStore.get(LOCALE_COOKIE)?.value;
  if (isLocale(fromCookie)) {
    return { locale: fromCookie, timeZone, messages: await loadMessages(fromCookie) };
  }

  return {
    locale: DEFAULT_LOCALE,
    timeZone,
    messages: await loadMessages(DEFAULT_LOCALE),
  };
});
