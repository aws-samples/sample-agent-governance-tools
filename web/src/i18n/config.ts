// 지원 로케일과 그 선택 규칙의 단일 출처예요.
//
// Agora 는 사내 포털이라 URL 에 로케일 세그먼트를 두지 않아요(`/ko/catalog` 아님).
// 대신 쿠키 하나로 로케일을 정해요 — 288 개 경로를 `app/[locale]/` 아래로 옮기지 않아도
// 되고, 기존에 공유된 링크가 그대로 살아요. next-intl 이 공식으로 지원하는 형태예요
// ("i18n routing 없이 쓰기"). SEO 가 필요한 공개 사이트라면 세그먼트 쪽이 맞지만,
// 여기는 로그인 뒤 화면이라 검색엔진이 읽을 일이 없어요.
//
// 이 파일은 서버·클라이언트 양쪽에서 import 해요. Node 전용 API 를 넣지 마세요.

export const LOCALES = ["en", "ko"] as const;

export type Locale = (typeof LOCALES)[number];

/** 쿠키·헤더가 아무것도 알려주지 않을 때 쓰는 로케일. */
export const DEFAULT_LOCALE: Locale = "en";

/** 로케일을 담는 쿠키 이름. 미들웨어 없이 이 쿠키만으로 판정해요. */
export const LOCALE_COOKIE = "agora_locale";

/** 쿠키 수명 — 1년. 세션마다 다시 고르게 하지 않아요. */
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** 언어 선택 UI 에 쓰는 이름. 각 언어를 그 언어로 적어요(endonym). */
export const LOCALE_LABELS: Record<Locale, string> = {
  ko: "한국어",
  en: "English",
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/**
 * 임의의 입력을 지원 로케일로 좁혀요. 못 알아보면 `DEFAULT_LOCALE`.
 *
 * 로케일을 «못 정하는» 상태를 남기지 않는 게 요점이에요 — 판정 불가를 그대로 흘리면
 * 화면 절반이 키 이름(`catalog.title`)으로 렌더돼요.
 */
export function resolveLocale(value: string | undefined | null): Locale {
  if (isLocale(value)) return value;
  return DEFAULT_LOCALE;
}

/**
 * `Accept-Language` 헤더를 해석하는 공용 도우미예요.
 * 앱의 첫 방문은 이 협상 결과 대신 DEFAULT_LOCALE(English)을 사용해요.
 *
 * 정식 협상(q 값 정렬)을 하려면 `@formatjs/intl-localematcher` + `negotiator` 가 필요하지만,
 * 지원 언어가 둘뿐이라 의존성을 더하지 않고 q 값 순서만 봐요. 헤더가 없거나 둘 다 없으면
 * `DEFAULT_LOCALE` 이에요.
 */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;

  const ranked = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params
        .map((p) => p.trim())
        .find((p) => p.startsWith("q="))
        ?.slice(2);
      const quality = q === undefined ? 1 : Number.parseFloat(q);
      return {
        // `ko-KR` → `ko`. 지역 변형은 구분하지 않아요.
        base: tag.trim().toLowerCase().split("-")[0],
        quality: Number.isFinite(quality) ? quality : 0,
      };
    })
    .filter((entry) => entry.quality > 0)
    .sort((a, b) => b.quality - a.quality);

  for (const entry of ranked) {
    if (isLocale(entry.base)) return entry.base;
  }
  return DEFAULT_LOCALE;
}
