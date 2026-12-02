/**
 * 사람 하나를 화면에 인쇄하는 «단일» 규칙.
 *
 * ⚠️ **이 모듈이 있는 이유는 Cognito sub 가 화면에 새고 있었기 때문이에요.** 2026-09-13 전수
 * 검사(브라우저로 23개 화면)에서 다섯 화면이 등록자·주체 칸에 `94685d1c-…` 같은 UUID 를 그대로
 * 찍고 있었어요 — 카탈로그 카드·인기 자산·승인 큐·Agent 플릿·사용량. 사람에게 아무 의미가 없는
 * 값이고, 부스 시연 화면에서는 결함으로 읽혀요.
 *
 * 규약은 **`이름 (이메일)`** 이에요. 이름이 없으면 이메일만, 둘 다 없으면 `null` 이고 호출부가
 * 「미해결」 문구를 인쇄해요.
 */

/** 로케일별 이름 선택의 «유일한» 구현. 두 소비자가 이 함수를 공유해요. */
export function localizedName(
  name: string,
  nameEn: string,
  locale: string,
): string {
  const native = (name ?? "").trim();
  if (locale !== "en") {
    return native;
  }
  return (nameEn ?? "").trim() || native;
}

/** 서버가 해석해 실어 보낸 등록자 칸. 이름 한 벌은 `OWNER_LABEL_FIELDS` 와 같아요. */
export type OwnerLabelFields = {
  owner_name?: string;
  owner_name_en?: string;
  owner_email?: string;
  /** `null`·부재면 해석됨. 값이 있으면 그 사유예요. */
  owner_label_reason?: string | null;
  /** Cognito sub. ⚠️ 표시용이 아니에요 — 미해결일 때만 호출부가 보조로 쓸 수 있어요. */
  owner_user?: string;
};

export type OwnerLabel = {
  /** `이름 (이메일)`. 이름이 없으면 이메일. 둘 다 없으면 `null`. */
  primary: string | null;
  /** 미해결 사유 메시지 키. 해석됐으면 `null`. */
  reasonKey: string | null;
};

/**
 * 해석 실패 사유 → 메시지 키.
 *
 * ⚠️ 서버가 보내는 사유를 그대로 화면에 인쇄하지 않아요(플랫폼 소유 문구 규칙). 모르는 사유는
 * 일반 문구로 접어요 — 키 조각이 화면에 찍히는 것이 이 저장소에서 실제로 있었던 결함이에요.
 */
const OWNER_REASON_KEYS: Record<string, string> = {
  principal_not_recorded: "owner.reason.notRecorded",
  principal_not_found: "owner.reason.notFound",
  principal_directory_not_found: "owner.reason.notFound",
  principal_directory_unobserved: "owner.reason.unobserved",
  principal_directory_truncated: "owner.reason.unobserved",
  principal_email_unobserved: "owner.reason.unobserved",
};

export function ownerLabel(
  fields: OwnerLabelFields,
  locale: string,
): OwnerLabel {
  const reason = fields.owner_label_reason ?? null;
  const name = localizedName(
    fields.owner_name ?? "",
    fields.owner_name_en ?? "",
    locale,
  );
  const email = (fields.owner_email ?? "").trim();

  if (name && email) {
    return { primary: `${name} (${email})`, reasonKey: null };
  }
  // 이름만 있는 경우도 정상이에요 — email 을 못 읽은 계정이 있을 수 있어요.
  if (name) {
    return { primary: name, reasonKey: null };
  }
  // email 만 있으면 그것으로 충분해요. sub 보다 사람에게 의미가 있어요.
  if (email) {
    return { primary: email, reasonKey: null };
  }
  return {
    primary: null,
    reasonKey: reason
      ? OWNER_REASON_KEYS[reason] ?? "owner.reason.unobserved"
      : "owner.reason.notRecorded",
  };
}
