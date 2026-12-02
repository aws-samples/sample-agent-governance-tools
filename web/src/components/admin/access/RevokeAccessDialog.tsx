"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

/** The same selection list, question, and actions on both access screens. */
export function RevokeAccessDialog({
  targets,
  busy,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: {
  targets: { id: string; label: string }[] | null;
  busy: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("authorization");
  return (
    <Modal
      open={Boolean(targets?.length)}
      title={t("toolAccess.redesign.revokeConfirmTitle")}
      busy={busy}
      onClose={onCancel}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            {t("toolAccess.redesign.cancel")}
          </Button>
          <Button variant="destructive" disabled={busy || confirmDisabled} onClick={onConfirm}>
            {t("toolAccess.redesign.revoke")}
          </Button>
        </>
      }
    >
      <ul className="max-h-60 space-y-2 overflow-auto text-sm">
        {targets?.map((target) => <li key={target.id} className="break-words">{target.label}</li>)}
      </ul>
      <p className="mt-4 text-sm">{t("toolAccess.redesign.revokeConfirmQuestion")}</p>
    </Modal>
  );
}
