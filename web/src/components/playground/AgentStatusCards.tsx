"use client";

/**
 * 「이 agent 상태」 — 비개발자용 실행 구성 카드 4장 (MO-50).
 *
 * 시안: `docs/design/playground-nonexpert-ui-mockup.html` §1.
 *
 * 판정은 전부 `@/lib/playground/agentStatus` 의 순수 함수가 해요. 이 파일은 그 결과를 그리기만
 * 해요 — 상태 어휘가 화면과 판정 두 곳에 흩어지면 갈라지거든요.
 *
 * ⚠️ 상태 태그는 **카드마다 따로** 붙어요. 화면 전체 모드가 아니에요.
 * ⚠️ `unknown`(확인 중)을 초록으로 그리지 마세요 — 미관측은 통과가 아니에요(ADR-0037 §4).
 */

import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  type AgentStatusCard,
  agentStatusCards,
  type StatusLevel,
} from "@/lib/playground/agentStatus";
import { type AgentRunConfig, isObserved } from "@/lib/playground/runConfig";
import { cn } from "@/lib/ui";

const LEVEL_CLASS: Record<StatusLevel, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-700",
  attention: "border-red-200 bg-red-50 text-red-700",
  // 확인 중은 회색이에요. 초록·주황을 쓰면 통과나 경고로 읽혀요.
  unknown: "border-border bg-muted text-muted-foreground",
};

const CARD_CLASS: Record<StatusLevel, string> = {
  ok: "border-border",
  attention: "border-red-200 bg-red-50/30",
  unknown: "border-border bg-slate-50/50",
};

const TOOL_DOT: Record<string, string> = {
  ok: "bg-emerald-500",
  waiting: "bg-amber-500",
  attention: "bg-red-500",
  unknown: "bg-slate-400",
};

const TOOL_TEXT: Record<string, string> = {
  ok: "text-emerald-700",
  waiting: "text-amber-700",
  attention: "text-red-700",
  unknown: "text-muted-foreground",
};

function StatusCard({ card }: { card: AgentStatusCard }) {
  const t = useTranslations("playground");
  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-xl border p-3",
        card.level ? CARD_CLASS[card.level] : "border-border",
        card.id === "tools" || card.id === "context" ? "sm:col-span-2" : "",
      )}
    >
      <span className="text-[11px] font-semibold text-muted-foreground">{card.title}</span>
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-[15px] font-bold tracking-tight text-foreground">
          {card.value}
        </span>
        {card.level && card.levelLabel && (
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-[10.5px] font-bold",
              LEVEL_CLASS[card.level],
            )}
          >
            {card.levelLabel}
          </span>
        )}
        {card.extraLabel && (
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10.5px] font-bold text-amber-700">
            {card.extraLabel}
          </span>
        )}
      </span>
      {card.support && (
        <span className="text-[11.5px] text-muted-foreground">{card.support}</span>
      )}

      {card.tools.length > 0 && (
        <ul className="mt-1 flex flex-col gap-1">
          {card.tools.map((tool) => (
            <li key={`${tool.source}:${tool.name}`} className="flex items-baseline gap-2 text-xs">
              <span
                aria-hidden="true"
                className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", TOOL_DOT[tool.level])}
              />
              <span className="font-semibold text-foreground">{tool.name}</span>
              <span className="text-[10.5px] text-muted-foreground">{tool.source}</span>
              <span className={cn("ml-auto shrink-0 text-[11px]", TOOL_TEXT[tool.level])}>
                {tool.text}
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* 도구 카드는 `detail` 이 비어 있어요 — 헤일리님 지시(2026-09-12)로 「자세히」를 뺐어요. */}
      {card.detail.length > 0 && (
        <details className="mt-1 border-t border-dashed border-border pt-1.5">
          <summary className="cursor-pointer text-[11.5px] font-semibold text-blue-700">
            {t("status.more")}
          </summary>
          <div className="mt-1.5 rounded-lg border border-border bg-slate-50 p-2">
            {card.detail.map((row) => (
              <div key={row.key} className="flex gap-2 py-px text-[11px]">
                <span className="w-24 shrink-0 text-muted-foreground">{row.key}</span>
                <span className="min-w-0 break-all font-mono text-slate-700">{row.value}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function AgentStatusCards({
  config,
  loading,
  error,
  probing,
  observedAt,
  retryAfter,
  onProbe,
}: {
  config: AgentRunConfig | null;
  loading: boolean;
  error: string;
  probing: boolean;
  observedAt: number | null;
  retryAfter: number | null;
  onProbe: () => void;
}) {
  const t = useTranslations("playground");
  // 시각 표기는 로케일을 따라가요 — `ko-KR` 로 고정하면 영어 화면에 「오후」가 새요.
  const locale = useLocale();
  const formatTime = (value: number) => new Date(value).toLocaleTimeString(locale);

  if (probing && !config) {
    return <p className="px-4 py-3 text-sm text-muted-foreground">{t("panel.probing")}</p>;
  }
  if (loading && !config) {
    return <p className="px-4 py-3 text-sm text-muted-foreground">{t("panel.loading")}</p>;
  }
  if (error && !config) {
    return (
      <div className="flex items-start gap-2 px-4 py-3">
        <p className="min-w-0 flex-1 text-sm text-amber-700">
          {t("panel.unobservedError", { error })}
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={onProbe}
          title={t("panel.retryObservation")}
          aria-label={t("panel.retryObservation")}
          className="h-7 w-7 shrink-0 p-0"
        >
          <Icon name="refresh" size={14} />
        </Button>
      </div>
    );
  }
  if (!config) {
    return <p className="px-4 py-3 text-sm text-muted-foreground">{t("panel.noAgent")}</p>;
  }

  const cards = agentStatusCards(t, config);
  // 헤더는 「관측 자체」의 상태예요. 실체를 못 봤으면 시각을 찍지 않아요 — 찍으면 확인된 것처럼
  // 읽혀요(ADR-0037 §4).
  const stamp = probing
    ? t("panel.observing")
    : observedAt !== null && isObserved(config.observed)
      ? t("status.checkedAt", { time: formatTime(observedAt) })
      : t("status.unchecked");

  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex items-center gap-2">
        <span
          className="text-[11px] text-muted-foreground"
          title={config.observed.reason || undefined}
        >
          {stamp}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={onProbe}
          disabled={probing}
          className="ml-auto h-7 w-7 shrink-0 p-0"
          title={t("panel.reprobe")}
          aria-label={t("panel.reprobe")}
        >
          <Icon name="refresh" size={14} className={probing ? "animate-spin" : ""} />
        </Button>
      </div>
      {retryAfter && (
        <p className="text-xs text-amber-700">
          {t("panel.retryWaiting", { time: formatTime(retryAfter) })}
        </p>
      )}
      {error && (
        <p className="text-xs text-amber-700">{t("panel.observationError", { error })}</p>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {cards.map((card) => (
          <StatusCard key={card.id} card={card} />
        ))}
      </div>
    </div>
  );
}
