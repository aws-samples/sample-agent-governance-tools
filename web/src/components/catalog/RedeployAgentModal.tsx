"use client";

/**
 * 배포된 agent 재배포 모달 — 소스 폴더를 다시 올려 같은 endpoint를 유지한 채 코드를 갱신해요.
 *
 * 왜 별도 경로인가: Initializr는 신규 배포 전용이에요(같은 이름은 409). 배포된 agent를
 * 고치려면 예전엔 완전삭제→재생성뿐이었고, 그때마다 리뷰·조회수·번들 멤버십이 날아갔어요.
 * 여기서 재배포하면 record_id·runtime ARN·endpoint가 그대로 유지돼요.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";

import {
  uploadAgentFolder,
  startAgentDeploy,
  ApiError,
  SESSION_PRINCIPAL,
  type SourceFile,
} from "@/lib/api";
import { collectFolderFiles } from "@/lib/folderUpload";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ExcludedSecretsNotice } from "@/components/ui/ExcludedSecretsNotice";
import { useToast } from "@/components/ui/toast";

type Props = {
  recordId: string;
  assetName: string;
  currentVersion: string;
  onClose: () => void;
  onStarted: () => void;
};

export function RedeployAgentModal({
  recordId, assetName, currentVersion, onClose, onStarted,
}: Props) {
  const t = useTranslations("runtime");
  // `uploadAgentFolder` 는 순수 모듈이라 번역 함수를 인자로 받아요 — 그 문구는 `errors`
  // namespace 소유예요(`src/lib/api/agent.ts` 머리말).
  const tErrors = useTranslations("errors");
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  // 크리덴셜이라 빼둔 파일 — "비텍스트라 건너뜀" 과 섞지 않아요.
  const [excludedSecrets, setExcludedSecrets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { success, error: toastError } = useToast();

  // agent codezip 규약 — 없으면 백엔드가 422로 거부하니 업로드 전에 알려줘요.
  const hasEntry = files.some((f) => f.path === "main.py");
  const hasCard = files.some((f) => f.path === "agent-card.json" || f.path === "agent.json");
  const ready = files.length > 0 && hasEntry && hasCard
   ;

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const { files: collected, skipped: sk, excludedSecrets: secrets } =
      await collectFolderFiles(list);
    collected.sort((a, b) => a.path.localeCompare(b.path));
    setFiles(collected);
    setSkipped(sk);
    setExcludedSecrets(secrets);
    setError("");
    e.target.value = "";
  }

  async function onSubmit() {
    setBusy(true);
    setError("");
    try {
      // init이 소스 버전을 자동 증가시켜요(1.0.0 → 1.0.1). 이름은 기존 자산과 같아야
      // 같은 asset_id로 새 버전이 쌓여요.
      const { asset_id, version } = await uploadAgentFolder(
        tErrors,
        { name: assetName, files },
        SESSION_PRINCIPAL,
      );
      await startAgentDeploy(asset_id, version, SESSION_PRINCIPAL, recordId);
      // 성공 인라인 안내는 상세 페이지 최하단(버전 이력 뒤)에 붙어서, 상단 버튼으로
      // 재배포한 사용자의 뷰포트에는 안 보여요. 토스트로 현재 화면에서 알려요.
      success(
        t("redeploy.shared.startedTitle"),
        t("redeploy.shared.startedBody", { name: assetName, version }),
      );
      onStarted();
      onClose();
    } catch (e) {
      const message = e instanceof ApiError || e instanceof Error
        ? e.message : t("redeploy.shared.startFailed");
      setError(message);
      toastError(t("redeploy.shared.startFailed"), message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="lg"
      busy={busy}
      title={t("redeploy.agent.title")}
      onClose={onClose}
      description={t.rich("redeploy.agent.description", {
        name: assetName,
        code: (chunks) => <span className="font-mono">{chunks}</span>,
      })}
      footer={
        <>
          <Button variant="outline" size="md" onClick={onClose} disabled={busy}>
            {t("redeploy.shared.cancel")}
          </Button>
          <Button size="md" onClick={onSubmit} disabled={!ready || busy}>
            {busy ? t("redeploy.shared.starting") : t("redeploy.shared.submit")}
          </Button>
        </>
      }
    >
        <div className="mb-4">
        </div>

        <div className="mb-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
          <div>
            {t.rich("redeploy.shared.versionBump", {
              version: currentVersion,
              code: (chunks) => <span className="font-mono">{chunks}</span>,
            })}
          </div>
          <div className="mt-1 text-xs">{t("redeploy.shared.rescanNotice")}</div>
        </div>

        <label className="block cursor-pointer rounded-lg border-2 border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-600 hover:bg-slate-50">
          {t("redeploy.agent.pickFolder")}
          <input
            type="file"
            /* @ts-expect-error webkitdirectory는 React 19 타입에 없지만 표준 web API예요 */
            webkitdirectory=""
            directory=""
            multiple
            onChange={onPick}
            className="hidden"
          />
        </label>

        {files.length > 0 && (
          <div className="mt-3 text-sm">
            <div className="mb-1 text-slate-700">
              {t("redeploy.shared.fileCount", { count: files.length })}
            </div>
            <div className="max-h-32 overflow-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
              {files.map((f) => (
                <div key={f.path} className="px-3 py-1.5 font-mono text-xs text-slate-600">
                  {f.path}
                </div>
              ))}
            </div>
          </div>
        )}

        {files.length > 0 && !ready && (
          <div className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
            {!hasEntry && (
              <div>
                {t.rich("redeploy.agent.needsEntry", {
                  code: (chunks) => <span className="font-mono">{chunks}</span>,
                })}
              </div>
            )}
            {!hasCard && (
              <div>
                {t.rich("redeploy.agent.needsCard", {
                  code: (chunks) => <span className="font-mono">{chunks}</span>,
                })}
              </div>
            )}
          </div>
        )}

        <ExcludedSecretsNotice paths={excludedSecrets} />

        {skipped.length > 0 && (
          <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            {t.rich("redeploy.shared.skippedBinary", {
              paths: skipped.join(", "),
              code: (chunks) => <span className="font-mono">{chunks}</span>,
            })}
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>
        )}

    </Modal>
  );
}
