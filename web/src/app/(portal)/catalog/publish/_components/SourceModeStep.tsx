"use client";

import type { ChangeEventHandler } from "react";
import { useTranslations } from "next-intl";

import { ExcludedSecretsNotice } from "@/components/ui/ExcludedSecretsNotice";

import { textareaClass } from "./styles";
import {
  unsafePathReasonKey,
  type FileRow,
  type WizardChoice,
} from "./types";

type SourceModeStepProps = {
  choice: WizardChoice;
  files: FileRow[];
  skippedFiles: string[];
  excludedSecrets: string[];
  onPickFolder: ChangeEventHandler<HTMLInputElement>;
  onPickFile: ChangeEventHandler<HTMLInputElement>;
  onUpdateFile: (
    id: string,
    patch: Partial<Pick<FileRow, "path" | "content">>,
  ) => void;
  onAddFile: () => void;
  onRemoveFile: (id: string) => void;
};

export function SourceModeStep({
  choice,
  files,
  skippedFiles,
  excludedSecrets,
  onPickFolder,
  onPickFile,
  onUpdateFile,
  onAddFile,
  onRemoveFile,
}: SourceModeStepProps) {
  const t = useTranslations("publish");
  const mono = (chunks: React.ReactNode) => (
    <span className="font-mono text-slate-700">{chunks}</span>
  );

  if (choice.assetType === "skill") {
    return (
      <>
        <p className="text-slate-600 mb-2">{t("source.skill.intro")}</p>
        <p className="text-sm text-slate-500 mb-4">
          {t.rich("source.skill.hint", { mono })}
        </p>
        <label className="block text-sm px-4 py-6 border-2 border-dashed border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer text-center text-slate-600">
          {t("source.skill.pickFolder")}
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
                  key={file.id}
                  className="flex items-center gap-2 px-3 py-2 text-sm"
                >
                  <span className="font-mono text-slate-700 flex-1 truncate">
                    {file.path}
                  </span>
                  {file.path === "SKILL.md" && (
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
      </>
    );
  }

  return (
    <>
      <p className="text-slate-600 mb-2">{t("source.editor.intro")}</p>
      <p className="text-sm text-slate-500 mb-4">
        {t.rich("source.editor.hint", { mono, file: choice.requiredFile })}
      </p>

      <div className="space-y-4">
        {files.map((file) => {
          const isRequired = file.path.trim() === choice.requiredFile;
          const pathReasonKey = unsafePathReasonKey(file.path);
          return (
            <div
              key={file.id}
              className="border border-slate-200 rounded-lg p-3 bg-white"
            >
              <div className="flex items-center gap-2 mb-2">
                <input
                  type="text"
                  value={file.path}
                  onChange={(event) =>
                    onUpdateFile(file.id, { path: event.target.value })
                  }
                  placeholder={t("source.editor.pathPlaceholder")}
                  className="flex-1 px-3 py-1.5 border border-slate-300 rounded font-mono text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                {isRequired && (
                  <span className="text-xs text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded whitespace-nowrap">
                    {t("badge.required")}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onRemoveFile(file.id)}
                  className="text-sm text-slate-400 hover:text-red-600 px-2"
                  aria-label={t("source.editor.removeAriaLabel")}
                >
                  {t("source.editor.remove")}
                </button>
              </div>
              {pathReasonKey && file.path.length > 0 && (
                <p className="text-xs text-red-600 mb-2">{t(pathReasonKey)}</p>
              )}
              <textarea
                value={file.content}
                onChange={(event) =>
                  onUpdateFile(file.id, { content: event.target.value })
                }
                placeholder={
                  isRequired
                    ? t("source.editor.requiredContentPlaceholder", {
                        file: choice.requiredFile,
                      })
                    : t("source.editor.contentPlaceholder")
                }
                rows={isRequired ? 8 : 5}
                className={textareaClass}
              />
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3 mt-3">
        <button
          type="button"
          onClick={onAddFile}
          className="text-sm px-3 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50"
        >
          {t("source.editor.addFile")}
        </button>
        <label className="text-sm px-3 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer">
          {t("source.editor.loadFiles")}
          <input
            type="file"
            multiple
            onChange={onPickFile}
            className="hidden"
          />
        </label>
      </div>
    </>
  );
}
