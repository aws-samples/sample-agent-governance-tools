"use client";

import type { ChangeEventHandler } from "react";
import { useTranslations } from "next-intl";

import type { SourceFile } from "@/lib/api";
import { ExcludedSecretsNotice } from "@/components/ui/ExcludedSecretsNotice";

import { AgentFormatGuideButton } from "./AgentFormatGuideButton";
import { unsafePathReasonKey } from "./types";

type AgentDeployModeStepProps = {
  files: SourceFile[];
  skippedFiles: string[];
  excludedSecrets: string[];
  onPickFolder: ChangeEventHandler<HTMLInputElement>;
};

export function AgentDeployModeStep({
  files,
  skippedFiles,
  excludedSecrets,
  onPickFolder,
}: AgentDeployModeStepProps) {
  const t = useTranslations("publish");
  const hasAgentCard = files.some((file) => file.path === "agent-card.json");

  return (
    <>
      <p className="text-slate-600 mb-2">{t("agentDeploy.intro")}</p>
      <p className="text-sm text-slate-500 mb-4">
        {t.rich("agentDeploy.hint", {
          mono: (chunks) => (
            <span className="font-mono text-slate-700">{chunks}</span>
          ),
        })}
      </p>
      <div className="mb-4">
        <AgentFormatGuideButton />
      </div>
      <label className="block text-sm px-4 py-6 border-2 border-dashed border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer text-center text-slate-600">
        {t("agentDeploy.pickFolder")}
        <input
          type="file"
          /* @ts-expect-error webkitdirectory는 React 19 타입에 없지만 표준 web API예요 */
          webkitdirectory=""
          directory=""
          multiple
          onChange={onPickFolder}
          className="hidden"
        />
      </label>

      <ExcludedSecretsNotice paths={excludedSecrets} />

      {skippedFiles.length > 0 && (
        <div className="mt-3 text-xs text-amber-700 bg-amber-50 p-3 rounded-lg">
          {t("notice.skippedNonText")}
          <span className="font-mono"> {skippedFiles.join(", ")}</span>
        </div>
      )}

      {files.length > 0 && (
        <div className="mt-4 border border-slate-200 rounded-lg divide-y divide-slate-100">
          {files.map((file) => {
            const reasonKey = unsafePathReasonKey(file.path);
            return (
              <div
                key={file.path}
                className="flex items-center gap-2 px-3 py-2 text-sm"
              >
                <span className="font-mono text-slate-700 flex-1 truncate">
                  {file.path}
                </span>
                {file.path === "agent-card.json" && (
                  <span className="text-xs text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                    {t("badge.required")}
                  </span>
                )}
                {reasonKey && (
                  <span className="text-xs text-red-600">{t(reasonKey)}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {files.length > 0 && !hasAgentCard && (
        <div className="mt-2 text-sm text-amber-700 bg-amber-50 p-2 rounded">
          {t("agentDeploy.missingCard")}
        </div>
      )}
    </>
  );
}
