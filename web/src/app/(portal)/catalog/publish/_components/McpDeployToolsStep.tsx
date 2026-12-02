"use client";

import { useTranslations } from "next-intl";

import type { McpToolPreview } from "@/lib/api";
import { SensitivityBadge } from "@/components/SensitivityBadge";

type McpDeployToolsStepProps = {
  loading: boolean;
  tools: McpToolPreview[];
  error: string;
  submitting: boolean;
  selected: Set<string>;
  onToggle: (name: string) => void;
  onPrevious: () => void;
  onDeploy: (selectedTools: string[]) => void;
};

export function McpDeployToolsStep({
  loading,
  tools,
  error,
  submitting,
  selected,
  onToggle,
  onPrevious,
  onDeploy,
}: McpDeployToolsStepProps) {
  const t = useTranslations("publish");
  const selectedTools = tools
    .filter((tool) => selected.has(tool.name))
    .map((tool) => tool.name);

  return (
    <div>
      <p className="text-slate-600 mb-1">{t("deployTools.intro")}</p>
      <p className="text-sm text-slate-500 mb-4">
        {/* 2026-09-06: 「Agent × Tool」을 사이드바에서 숨겼어요. 등록자가 그 이름을 찾아
            헤매지 않게 «지금 사이드바에 있는» 화면으로 안내를 바꿨어요 — 같은 ④층을 닫는
            화면이에요. 숨긴 메뉴 이름을 안내문에 남겨 두면 화면이 없는 길을 가리켜요.
            ⚠️ 이 문장 안의 메뉴 경로는 사이드바 메뉴 이름(`nav`·`authorization`
            namespace)과 «같은 낱말» 이어야 해요. 한쪽만 고치면 화면에 없는 길을
            가리키게 돼요. */}
        {t.rich("deployTools.approvalHint", { b: (chunks) => <b>{chunks}</b> })}
      </p>

      {loading ? (
        <p className="text-sm text-slate-500">{t("deployTools.loading")}</p>
      ) : error ? (
        <div className="text-sm text-amber-700 bg-amber-50 p-3 rounded-lg">
          {t("deployTools.previewFailed", { error })}
        </div>
      ) : tools.length === 0 ? (
        <div className="text-sm text-amber-700 bg-amber-50 p-3 rounded-lg">
          {t.rich("deployTools.noTools", {
            mono: (chunks) => <span className="font-mono">{chunks}</span>,
          })}
        </div>
      ) : (
        <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
          {tools.map((t) => (
            <label
              key={t.name}
              className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-slate-50"
            >
              <input
                type="checkbox"
                checked={selected.has(t.name)}
                onChange={() => onToggle(t.name)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600"
              />
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-slate-800">
                    {t.name}
                  </span>
                  <SensitivityBadge
                    sensitivity={t.sensitivity}
                    rationale={t.sensitivityRationale}
                  />
                </span>
                {t.description && (
                  <span className="mt-0.5 block text-slate-500">
                    {t.description}
                  </span>
                )}
                {t.sensitivityRationale && (
                  <span className="mt-0.5 block text-xs text-slate-400">
                    {t.sensitivityRationale}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onPrevious}
          className="px-4 py-2 border border-slate-300 rounded-lg hover:bg-slate-50"
        >
          {t("action.previous")}
        </button>
        <button
          type="button"
          onClick={() => onDeploy(selectedTools)}
          disabled={submitting || loading || (tools.length > 0 && selectedTools.length === 0)}
          className="px-4 py-2 bg-slate-900 text-white rounded-lg hover:bg-slate-700 disabled:opacity-40"
        >
          {submitting ? t("deployTools.submitting") : t("deployTools.submit")}
        </button>
        {tools.length > 0 && (
          <span className="text-xs text-slate-500">
            {t("deployTools.selectedCount", {
              selected: selectedTools.length,
              total: tools.length,
            })}
          </span>
        )}
      </div>
    </div>
  );
}
