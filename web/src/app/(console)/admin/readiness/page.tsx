import { getTranslations } from "next-intl/server";
import { AdminPlaceholder } from "@/components/admin/AdminPlaceholder";

// IH-163은 nav만 숨기고 이 호환용 라우트·placeholder는 남겨요.
// 폐기(ADR-0099): capability·connection을 중간층으로 계산하던 준비도 설계는 새 구현의
// 근거가 아니에요. 현행 호출 인가는 ④ agent tool binding과 ⑦ 사람·그룹 grant뿐이에요.
//
// ⚠️ 이 파일은 `currentAuthorizationSources.test.ts` 의 allowlist 에 있어요 — 폐기된 네 층
// 모델을 «현재형으로» 단정하는 문장이 여기 자라면 그 테스트가 빨개져요. 문구를
// `messages/{ko,en}/governance.json` 의 `readiness.*` 로 옮겼으니, 그 카탈로그 값을 고칠
// 때도 두 층으로만 서술해요 (카탈로그 파일은 그 allowlist 밖이라 게이트가 못 잡아요).
export default async function AdminReadinessPage() {
  const t = await getTranslations("governance");
  return (
    <AdminPlaceholder
      title={t("readiness.title")}
      description={t("readiness.description")}
      planned={[
        t("readiness.planned.deprecated"),
        t("readiness.planned.toolBinding"),
        t("readiness.planned.grant"),
      ]}
    />
  );
}
