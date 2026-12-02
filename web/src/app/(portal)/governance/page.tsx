import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { MyAccessClient } from "@/components/access/MyAccessClient";
import { Icon } from "@/components/ui/icon";

export default async function GovernancePage() {
  const t = await getTranslations("governance");
  return (
    <div>
      <MyAccessClient />
      <div className="mx-auto mt-9 max-w-6xl border-t border-border pt-5">
        <Link
          href="/admin"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:text-blue-900"
        >
          <Icon name="shield" size={15} />
          {t("portal.adminConsole")}
          <Icon name="external" size={13} />
        </Link>
      </div>
    </div>
  );
}
