"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";

import { messageFromError, remediationFromError } from "./messageCode.ts";

// 백엔드 오류를 화면 문장으로 바꾸는 «프로덕션 배선» 이에요.
//
// ⚠️ 이 훅이 없으면 `messageFromError` 는 테스트에서만 불리는 죽은 코드예요. 실제로 한 번
// 그렇게 됐어요 — 2026-09-09 적대적 리뷰가 「렌더러가 프로덕션에 전혀 연결되지 않음」을 P1
// 머지 차단으로 잡았어요. 백엔드가 `code` 를 보내도 화면이 `error.message`(한국어 폴백)를
// 그대로 그려서, 영어 로케일에서 검증 실패·충돌 문구가 전부 한국어로 나왔어요.
//
// AGENTS.md 의 「A check that is not wired in production is not a check」와 같은 종류인데,
// 여기서는 검사가 아니라 «기능» 이 배선되지 않았던 경우예요.
//
// 번역기를 훅 안에서 만드는 이유 — 호출하는 화면은 자기 namespace 의 `t` 를 이미 갖고 있고,
// 메시지 코드는 `messageCodes` namespace 에 있어요. 화면마다 두 번째 번역기를 만들게 하면
// 잊는 곳이 생기고, 잊으면 그 화면만 조용히 한국어로 남아요.

export type ApiErrorMessageResolver = {
  /**
   * 오류를 현재 로케일 문장으로. 코드가 없거나 웹이 모르는 코드면 서버 문장으로 폴백해요.
   *
   * @param fallback 코드도 서버 문장도 없을 때 쓸 문구. 호출부가 자기 화면 말투로 넘겨요.
   */
  (error: unknown, fallback: string): string;
  /** 서버가 준 복구 안내. 아직 코드화되지 않아 한국어일 수 있어요. */
  remediation: (error: unknown) => string | undefined;
};

/**
 * `messageCodes` 카탈로그로 오류 문장을 렌더하는 함수를 돌려줘요.
 *
 * ```tsx
 * const apiMessage = useApiErrorMessage();
 * // …
 * toastError(t("toast.saveFailed"), apiMessage(err, t("error.unknown")));
 * ```
 */
export function useApiErrorMessage(): ApiErrorMessageResolver {
  const t = useTranslations("messageCodes");

  const resolve = useCallback(
    (error: unknown, fallback: string) =>
      // `useTranslations` 의 반환값은 `has` 를 갖고 있어요 — `messageFromError` 가 그걸로
      // 「웹이 이 코드를 아는가」를 먼저 확인해요. 모르는 코드에 `t()` 를 부르면 키 이름이
      // 화면에 찍혀요(백엔드를 먼저 배포하면 실제로 생기는 상황이에요).
      messageFromError(error, t as never, fallback),
    [t],
  );

  return Object.assign(resolve, { remediation: remediationFromError });
}
