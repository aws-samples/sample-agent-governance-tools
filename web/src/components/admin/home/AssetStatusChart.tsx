"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { AdminAssetStatus } from "@/lib/api/adminConsole";

const ASSET_ORDER = ["MCP", "Skill", "Agent"] as const;

/** The table supplies labels and exact values; decorative bars share one count scale. */
export function AssetStatusChart({ rows }: { rows: AdminAssetStatus[] }) {
  const t = useTranslations("admin");
  const format = useFormatter();
  const orderedRows = ASSET_ORDER.flatMap((type) =>
    rows.filter((row) => row.asset_type === type),
  );
  // Divide before multiplying by 100, avoiding overflow for large counts.
  const maximum = Math.max(1, ...orderedRows.flatMap((row) => [row.requested, row.published]));
  const empty = orderedRows.every((row) => row.requested === 0 && row.published === 0);

  return (
    <>
      {empty && (
        <p className="mb-4 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          {t("home.assets.empty")}
        </p>
      )}
      <table className="w-full table-fixed border-collapse text-sm">
        <caption className="sr-only">{t("home.assets.caption")}</caption>
        <thead>
          <tr>
            <th scope="col" className="w-16 pb-3 text-left text-xs font-medium text-muted-foreground sm:w-24">
              {t("home.assets.type")}
            </th>
            <th scope="col" className="px-2 pb-3 text-left text-xs font-medium sm:px-4">
              <span aria-hidden="true" className="mr-1.5 inline-block size-2 rounded-sm bg-primary" />
              {t("home.assets.requested")}
            </th>
            <th scope="col" className="px-2 pb-3 text-left text-xs font-medium sm:px-4">
              <span aria-hidden="true" className="mr-1.5 inline-block size-2 rounded-full bg-emerald-600" />
              {t("home.assets.published")}
            </th>
          </tr>
        </thead>
        <tbody>
          {orderedRows.map((row) => (
            <tr key={row.asset_type} className="border-t border-border/60">
              <th scope="row" className="py-4 text-left font-semibold">{row.asset_type}</th>
              <td className="px-2 py-4 align-top sm:px-4">
                <p className="mb-2 break-words font-semibold tabular-nums [overflow-wrap:anywhere]">
                  {format.number(row.requested)}
                </p>
                <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-sm bg-muted">
                  <div
                    className="h-full rounded-sm bg-primary"
                    style={{ width: `${(row.requested / maximum) * 100}%` }}
                  />
                </div>
              </td>
              <td className="px-2 py-4 align-top sm:px-4">
                <p className="mb-2 break-words font-semibold tabular-nums [overflow-wrap:anywhere]">
                  {format.number(row.published)}
                </p>
                <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-emerald-600"
                    style={{ width: `${(row.published / maximum) * 100}%` }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
