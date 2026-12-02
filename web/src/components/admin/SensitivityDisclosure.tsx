"use client";

import { useTranslations } from "next-intl";
import { SensitivityBadge } from "@/components/SensitivityBadge";
import { Badge } from "@/components/ui/badge";
import {
  sensitivitySourceMessageKey,
  type SensitivityObservationStatus,
  type SensitivitySource,
} from "@/lib/sensitivitySource";
import { cn } from "@/lib/ui";

export function SensitivityDisclosure({
  sensitivity,
  source,
  status,
  className,
}: {
  sensitivity?: string;
  source?: SensitivitySource;
  status?: SensitivityObservationStatus;
  className?: string;
}) {
  const t = useTranslations("adminTools");
  const messageKey = sensitivitySourceMessageKey(sensitivity, source, status);

  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}>
      {status === "unknown" ? (
        <Badge
          variant="type"
          className="shrink-0 bg-slate-200 text-slate-700"
        >
          {t("disclosure.unobservedBadge")}
        </Badge>
      ) : (
        <SensitivityBadge sensitivity={sensitivity} />
      )}
      {messageKey && (
        <p className="min-w-0 break-words text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground">{t("disclosure.sourceLabel")}</span>{" "}
          {t(messageKey)}
        </p>
      )}
    </div>
  );
}
