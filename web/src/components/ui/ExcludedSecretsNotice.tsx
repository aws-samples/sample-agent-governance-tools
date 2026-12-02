"use client";

import { useTranslations } from "next-intl";

/**
 * 크리덴셜 파일을 업로드에서 뺐다는 사실을 사용자에게 보여줘요.
 *
 * "비텍스트라 건너뜀" 경고와 **따로** 렌더해요. 두 제외는 이유가 달라서, 섞으면
 * 사용자가 왜 안 올라갔는지 알 수 없어요. 조용히 빼지 않는 게 이 컴포넌트의 존재
 * 이유예요 — 폴더 업로드 화면 다섯 곳이 이걸 공유해요.
 *
 * 서버도 같은 경로를 거부해요(`reject_credential_path` → 422). 여기 표시는 사용자가
 * 업로드를 헛되게 만들지 않도록 미리 알려주는 쪽이에요.
 *
 * ⚠️ 문구는 `publish` namespace 에 있어요. 이 컴포넌트를 쓰는 다섯 화면(등록 위저드
 * 세 곳·재배포 모달 둘)이 모두 그 카탈로그를 읽어요 — 화면별 namespace 로 쪼개면 같은
 * 문장이 다섯 벌로 갈라져요.
 */
export function ExcludedSecretsNotice({ paths }: { paths: string[] }) {
  const t = useTranslations("publish");
  if (paths.length === 0) return null;
  return (
    <div className="mt-3 text-xs text-red-700 bg-red-50 border border-red-200 p-3 rounded-lg">
      {t.rich("excludedSecrets.body", {
        b: (chunks) => <span className="font-medium">{chunks}</span>,
        mono: (chunks) => <span className="font-mono">{chunks}</span>,
      })}
      <span className="font-mono"> {paths.join(", ")}</span>
      <div className="mt-1 text-red-600">
        {t.rich("excludedSecrets.hint", {
          mono: (chunks) => <span className="font-mono">{chunks}</span>,
        })}
      </div>
    </div>
  );
}
