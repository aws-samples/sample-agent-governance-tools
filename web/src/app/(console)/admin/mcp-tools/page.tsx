import { getTranslations } from "next-intl/server";
import { McpToolDriftPanel } from "@/components/admin/tools/McpToolDriftPanel";

export default async function McpToolsPage() {
  const t = await getTranslations("adminTools");
  return <section className="space-y-5"><h1 className="text-2xl font-bold">{t("page.tab.mcpDrift")}</h1><McpToolDriftPanel /></section>;
}
