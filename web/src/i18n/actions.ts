"use server";

import { cookies } from "next/headers";

import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, isLocale, type Locale } from "./config";

/**
 * 사용자가 고른 로케일을 쿠키에 새겨요.
 *
 * Server Action 을 쓴 이유 — 라우트 핸들러로 하면 쿠키를 쓴 뒤 화면을 다시 그리려고
 * `router.refresh()` 를 따로 불러야 하고, 그 사이에 옛 언어가 한 프레임 보여요.
 * Action 이 끝나면 Next 가 그 요청의 RSC 트리를 다시 렌더해서 한 번에 바뀌어요.
 *
 * 알아보지 못하는 값은 조용히 무시해요 — 쿠키에 쓰레기를 넣는 것보다 안 바꾸는 게 나아요.
 * (`resolveLocale` 로 기본값으로 «내려버리면» 사용자가 en 을 눌렀는데 ko 가 되는 것처럼
 * 보여서, 여기서는 폴백하지 않고 아무 일도 하지 않아요.)
 */
export async function setLocale(locale: Locale): Promise<void> {
  if (!isLocale(locale)) return;

  const store = await cookies();
  store.set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    // 로케일은 비밀이 아니고, 클라이언트가 읽어야 할 때도 있어서 httpOnly 를 걸지 않아요.
    httpOnly: false,
  });
}
