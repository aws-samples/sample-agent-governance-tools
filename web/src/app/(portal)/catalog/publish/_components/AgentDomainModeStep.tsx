"use client";

import { useTranslations } from "next-intl";

import type { AgentConnectTestResult } from "@/lib/api";

import { inputClass } from "./styles";

type AgentDomainModeStepProps = {
  domain: string;
  connecting: boolean;
  card: AgentConnectTestResult | null;
  error: string;
  onDomainChange: (value: string) => void;
  onConnect: () => void;
};

export function AgentDomainModeStep({
  domain,
  connecting,
  card,
  error,
  onDomainChange,
  onConnect,
}: AgentDomainModeStepProps) {
  const t = useTranslations("publish");

  return (
    <>
      <p className="text-slate-600 mb-2">{t("agentDomain.intro")}</p>
      <p className="text-sm text-slate-500 mb-4">{t("agentDomain.hint")}</p>

      <div className="border border-slate-200 rounded-lg p-4">
        <span className="text-sm font-medium text-slate-700 mb-2 block">
          {t("agentDomain.sectionLabel")}
        </span>
        <div className="flex gap-2">
          <input
            value={domain}
            onChange={(event) => onDomainChange(event.target.value)}
            placeholder={t("agentDomain.placeholder")}
            className={inputClass}
          />
          <button
            type="button"
            onClick={onConnect}
            disabled={connecting || !domain.trim()}
            className="px-4 py-2 bg-slate-900 text-white rounded-lg hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
          >
            {connecting ? t("action.connecting") : "connect"}
          </button>
        </div>
        <p className="text-xs text-slate-400 mt-1">
          {t.rich("agentDomain.wellKnown", {
            mono: (chunks) => <span className="font-mono">{chunks}</span>,
          })}
        </p>
        {error && (
          <div className="text-sm text-red-600 bg-red-50 p-2 rounded mt-2">
            {error}
          </div>
        )}
        {card && (
          <div className="mt-3 space-y-2">
            <div className="text-sm text-emerald-700 bg-emerald-50 p-2 rounded">
              {/* 세 값 모두 `string | null` 이에요. 예전엔 JSX 가 `null` 을 빈 자리로
                  렌더했는데, ICU 인자는 문자열이어야 해서 같은 「빈 자리」를 명시해요. */}
              {t("agentDomain.success", {
                name: card.name ?? "",
                version: card.version ?? "",
                protocol: card.protocol_version ?? "",
              })}
            </div>
            {card.skills.length > 0 && (
              <div>
                <div className="text-xs text-slate-500 mb-1">
                  {t("agentDomain.skillCount", { count: card.skills.length })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {card.skills.map((skill) => (
                    <code
                      key={skill.id}
                      className="font-mono text-xs text-slate-700 bg-slate-100 px-2 py-1 rounded"
                      title={skill.description}
                    >
                      {skill.name}
                    </code>
                  ))}
                </div>
              </div>
            )}
            {card.security_schemes.length > 0 && (
              <div className="text-xs text-amber-700 bg-amber-50 p-2 rounded">
                {t("agentDomain.authRequired", {
                  schemes: card.security_schemes.join(", "),
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
