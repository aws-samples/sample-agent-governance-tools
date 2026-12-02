import { Suspense } from "react";
import { ToolAccessClient } from "@/components/admin/tool-access/ToolAccessClient";

// 도구별 «호출 주체» 관리 — ⑦층(ADR-0099 결정 7, IH-145).
// `/admin/tool-authorization` 과 축이 달라요 — 저쪽은 ④층(agent 의 신청 승인)이에요.
//
// `Suspense` 는 클라이언트가 `useSearchParams` 로 딥링크(`?asset=&tool=`)를 읽기 때문에
// 필요해요 — 경계가 없으면 Next 가 이 경로의 정적 생성을 거부해요.
export default function AdminToolAccessPage() {
  return (
    <Suspense fallback={null}>
      <ToolAccessClient />
    </Suspense>
  );
}
