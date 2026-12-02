"use client";

import { useTranslations } from "next-intl";
import type { TrustSummary } from "@/lib/api/types";
import { overlapPresentation, TONE_CLASSES } from "@/lib/trust";
import { Badge } from "@/components/ui/badge";
import { TrustBadge } from "./TrustBadge";

export function TrustSummaryDetails({ trust }: { trust?: TrustSummary | null; compact?: boolean }) {
  const t = useTranslations("catalog");
  const overlap = overlapPresentation(trust, t);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <TrustBadge trust={trust} />
      {overlap && (
        <Badge
          variant="type"
          aria-label={overlap.ariaLabel}
          className={`min-h-7 shrink-0 whitespace-nowrap border px-2.5 py-1 ${TONE_CLASSES[overlap.tone]}`}
        >
          {overlap.statusLabel}
        </Badge>
      )}
    </div>
  );
}
