"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { AGENT_BINDING_SCOPE_NOTICE } from "@/lib/agentBindingScope";

export function AgentBindingScopeNotice() {
  const t = useTranslations("authorization");

  return (
    <div
      role="note"
      className="mb-4 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-950"
    >
      <p>
        <strong>{t(AGENT_BINDING_SCOPE_NOTICE.titleKey)}</strong>{" "}
        {t(AGENT_BINDING_SCOPE_NOTICE.bodyKey)}
      </p>
      <p className="mt-1 text-xs text-blue-900">
        {t(AGENT_BINDING_SCOPE_NOTICE.followUpKey)}{" "}
        <Link
          href={AGENT_BINDING_SCOPE_NOTICE.href}
          className="font-semibold text-primary hover:underline"
        >
          {t(AGENT_BINDING_SCOPE_NOTICE.linkLabelKey)}
        </Link>
      </p>
    </div>
  );
}
