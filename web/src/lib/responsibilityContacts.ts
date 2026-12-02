/** Owner-contact validation; operational contacts do not grant authorization. */

// 서버 `catalog/responsibility.py` 의 `_EMAIL_ROUTE` 와 같은 모양이에요.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function isContactEmail(value: string): boolean {
  const route = value.trim().toLowerCase();
  return route.length <= 254 && EMAIL_RE.test(route);
}

export type ResponsibilityUpdateFields = {
  ownerContact: string;
  reason: string;
};

/**
 * 관리자 사후 보정 화면의 저장 전 검증.
 *
 * 등록 폼은 1차 담당자를 서버가 파생하지만, 이 화면은 과거 자산과 파생 실패를 보정하므로
 * 담당자 연락처를 입력받아요. 최종 판정은 계속 서버 계약이 정본이에요.
 *
 * ⚠️ 반환값은 «문구가 아니라 메시지 키» 예요 — 순수 모듈이라 `t()` 를 부를 수 없어서,
 * `adminQueue` 카탈로그의 키를 돌려주고 렌더 지점(`ResponsibilityEditor`)이 풀어내요
 * (`src/i18n/AGENTS.md` 규칙 3). 문제 없음은 계속 `null` 이라 호출부의 `problem !== null`
 * 판정은 그대로예요.
 */
export function responsibilityUpdateProblem({
  ownerContact,
  reason,
}: ResponsibilityUpdateFields): string | null {
  const owner = ownerContact.trim();
  const changeReason = reason.trim();

  if (!owner) {
    return "responsibility.problem.ownerRequired";
  }
  if (!isContactEmail(owner)) {
    return "responsibility.problem.ownerInvalid";
  }
  if (!changeReason) {
    return "responsibility.problem.reasonRequired";
  }
  if (changeReason.length > 1000) {
    return "responsibility.problem.reasonTooLong";
  }
  return null;
}

/** HTTP 성공과 계약 완료를 구분해요. 차단 사유가 남으면 성공 안내를 하면 안 돼요. */
export function responsibilitySaveIsComplete(status: {
  status: string;
  blocking_reasons: readonly string[];
}): boolean {
  return status.status === "complete" && status.blocking_reasons.length === 0;
}

/** 지금 바로 보정해야 하는 두 사유에서만 편집기를 펼쳐 시작해요. */
export function responsibilityEditorStartsOpen(
  reason: string | undefined,
): boolean {
  return (
    reason === "responsibility_incomplete" ||
    reason === "responsibility_unobservable"
  );
}
