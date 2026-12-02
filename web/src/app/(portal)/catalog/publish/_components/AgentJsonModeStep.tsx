"use client";

import type { ChangeEventHandler } from "react";
import { useTranslations } from "next-intl";

import { textareaClass } from "./styles";

// JSON 예시는 «메시지 밖» 의 상수예요. ICU 는 `{`·`}` 를 인자 문법으로 읽어서 카탈로그
// 문자열에 그대로 넣으면 런타임에 파싱이 깨져요. 로케일과 무관한 값이라 번역 대상도
// 아니고요 — 문장만 카탈로그에 두고 이 값을 인자로 넣어요.
const CARD_EXAMPLE = '{"name":"my-agent","protocolVersion":"0.3.0",...}';

type AgentJsonModeStepProps = {
  cardText: string;
  cardValid: boolean;
  onCardTextChange: (value: string) => void;
  onPickCard: ChangeEventHandler<HTMLInputElement>;
};

export function AgentJsonModeStep({
  cardText,
  cardValid,
  onCardTextChange,
  onPickCard,
}: AgentJsonModeStepProps) {
  const t = useTranslations("publish");

  return (
    <>
      <p className="text-slate-600 mb-2">
        {t.rich("agentJson.intro", {
          mono: (chunks) => (
            <span className="font-mono text-slate-700">{chunks}</span>
          ),
        })}
      </p>
      <p className="text-sm text-slate-500 mb-4">{t("agentJson.hint")}</p>

      <div className="border border-slate-200 rounded-lg p-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium text-slate-700">
            agent-card.json
          </span>
          <label className="text-xs px-2 py-1 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer">
            {t("agentJson.loadFile")}
            <input
              type="file"
              accept=".json,application/json"
              onChange={onPickCard}
              className="hidden"
            />
          </label>
        </div>
        <textarea
          value={cardText}
          onChange={(event) => onCardTextChange(event.target.value)}
          placeholder={t("agentJson.placeholder", { example: CARD_EXAMPLE })}
          rows={8}
          className={textareaClass}
        />
        {cardText.trim() && !cardValid && (
          <p className="text-xs text-red-600 mt-1">{t("agentJson.invalid")}</p>
        )}
        {cardValid && (
          <p className="text-xs text-emerald-700 mt-1">{t("agentJson.valid")}</p>
        )}
      </div>
    </>
  );
}
