"use client";

import { useTranslations } from "next-intl";
import type { TrustSummary } from "@/lib/api/types";
import { TONE_CLASSES } from "@/lib/trust";
import { Badge } from "@/components/ui/badge";

const STATUS_CLASSES = {
  approved: TONE_CLASSES.success,
  rejected: TONE_CLASSES.danger,
  deprecated: TONE_CLASSES.neutral,
  pending: TONE_CLASSES.progress,
};

export function TrustBadge({ trust }: { trust?: TrustSummary | null }) {
  const t = useTranslations("admin.minimal");
  if (!trust) return null;
  const key = trust.verdict === "approved" ? "approved"
    : trust.verdict === "rejected" ? "rejected"
      : trust.verdict === "deprecated" ? "deprecated" : "pending";

  return (
    <Badge
      variant="type"
      className={`min-h-7 shrink-0 whitespace-nowrap border px-2.5 py-1 ${STATUS_CLASSES[key]}`}
    >
      {t(key)}
    </Badge>
  );
}
