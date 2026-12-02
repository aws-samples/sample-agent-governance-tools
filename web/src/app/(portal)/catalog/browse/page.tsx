import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { CatalogGrid } from "@/components/CatalogGrid";

// 카탈로그 > 둘러보기. CatalogGrid 가 useSearchParams 를 쓰므로 Suspense 로 감싸요.
export default async function BrowsePage() {
  const t = await getTranslations("catalog");
  return (
    <Suspense fallback={<div className="py-16 text-center text-muted-foreground">{t("loading")}</div>}>
      <CatalogGrid />
    </Suspense>
  );
}
