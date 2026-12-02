"use client";

// Agora 카탈로그에 등록된 MCP를 호출하는 Agent 소스의 형식 가이드(ADR-0025).
// 어느 파일에 어떤 MCP 정보가 있어야 Agora가 배포 시 MCP를 찾아 연결하는지 안내해요.
import { useState } from "react";
import { useTranslations } from "next-intl";

import { Modal } from "@/components/ui/modal";

export function AgentFormatGuideButton() {
  const t = useTranslations("publish");
  const [open, setOpen] = useState(false);

  // 리치 텍스트 태그는 한 곳에서 만들어요. 문장을 조각으로 쪼개면 영어에서 어순이 깨져요.
  const mono = (chunks: React.ReactNode) => (
    <span className="font-mono">{chunks}</span>
  );
  const bold = (chunks: React.ReactNode) => (
    <span className="font-semibold">{chunks}</span>
  );

  // `where` 는 파일 경로라 번역 대상이 아니에요 — `.env` 행만 「복사」라는 낱말을 품고
  // 있어서 그 한 칸만 카탈로그에서 가져와요.
  const rows: Array<{ where: string; what: React.ReactNode }> = [
    {
      where: "agora-policy.json",
      what: t.rich("agentGuide.rows.policy", { mono }),
    },
    {
      where: "agent-card.json",
      what: t.rich("agentGuide.rows.card", { mono }),
    },
    {
      where: t("agentGuide.rows.envWhere"),
      what: t.rich("agentGuide.rows.env", { mono }),
    },
    {
      where: "agent/tools.py · agent/handler.py",
      what: t("agentGuide.rows.code"),
    },
  ];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <span aria-hidden>ⓘ</span> {t("agentGuide.button")}
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t("agentGuide.title")}
        description={t("agentGuide.description")}
        footer={
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-accent"
          >
            {t("action.close")}
          </button>
        }
      >
        <div className="space-y-3 text-sm text-card-foreground">
          <p>{t.rich("agentGuide.rule1", { mono, b: bold })}</p>
          <p>{t.rich("agentGuide.rule2", { mono, b: bold })}</p>

          <div className="overflow-hidden rounded-lg border border-border">
            <table className="w-full text-left">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">
                    {t("agentGuide.tableWhere")}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t("agentGuide.tableWhat")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row) => (
                  <tr key={row.where} className="align-top">
                    <td className="px-3 py-2 font-mono text-xs text-foreground whitespace-nowrap">
                      {row.where}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {row.what}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-muted-foreground">
            {t.rich("agentGuide.nameMatch", { b: bold })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("agentGuide.initializr")}
          </p>
        </div>
      </Modal>
    </>
  );
}
