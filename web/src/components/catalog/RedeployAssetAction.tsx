"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useSWRConfig } from "swr";
import type { AssetDetail } from "@/lib/api";
import type { AuthSession } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { RedeployAgentModal } from "./RedeployAgentModal";
import { RedeployMcpModal } from "./RedeployMcpModal";

type Props = {
  recordId: string;
  asset?: AssetDetail;
  session?: AuthSession;
  onStarted?: () => void;
};

/** Owner redeploy using the existing MCP/Agent routes and authorization. */
export function RedeployAssetAction({
  recordId, asset, session, onStarted,
}: Props) {
  const t = useTranslations("catalog");
  const { mutate } = useSWRConfig();
  const [open, setOpen] = useState(false);
  if (!asset || asset.record_id !== recordId) return null;
  // Current backend supports owner redeploy; no new admin re-registration authority.
  const isOwner = session?.authenticated === true && !!session.principal_id
    && asset.owner_user === session.principal_id;
  if (!isOwner) return null;
  const kind = asset.descriptor_type === "MCP" && asset.source_managed === true
    ? "mcp"
    : asset.descriptor_type === "Agent" && asset.runtime_deployed === true
      ? "agent" : null;
  if (!kind) return null;

  function started() {
    // Re-read observations; accepting a new job never marks a gate or asset complete.
    void mutate((key) => key === "gov/queue" || (
      Array.isArray(key) && (
        key[0] === "my-requests"
        || ((key[0] === "/api/assets" || key[0] === "gov/gates") && key[1] === recordId)
      )
    ));
    onStarted?.();
  }
  const modalProps = {
    recordId,
    assetName: asset.name,
    currentVersion: asset.version,
    onClose: () => setOpen(false),
    onStarted: started,
  };
  return (
    <>
      <Button variant="outline" size="md" onClick={() => setOpen(true)} className="whitespace-nowrap">
        {t("detail.action.redeploy")}
      </Button>
      {open && (kind === "mcp"
        ? <RedeployMcpModal {...modalProps} />
        : <RedeployAgentModal {...modalProps} />)}
    </>
  );
}
