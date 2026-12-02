"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { disableCognitoUser, type CognitoUser } from "@/lib/api";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

export function OffboardDialog({
  user,
  onClose,
  onDisabled,
}: {
  user: CognitoUser | null;
  onClose: () => void;
  onDisabled: (revokedGrants: number) => void;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminUsers");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function disable() {
    if (!user) return;
    setBusy(true);
    setError("");
    try {
      const result = await disableCognitoUser(user.sub);
      onDisabled(result.revoked_grants);
      onClose();
    } catch (caught) {
      setError(apiMessage(caught, t("offboard.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={Boolean(user)}
      title={t("offboard.title")}
      description={
        user
          ? t("offboard.description", { name: user.name || user.email })
          : undefined
      }
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("action.cancel")}
          </Button>
          <Button type="button" variant="destructive" onClick={disable} disabled={busy}>
            {busy ? t("offboard.submitting") : t("offboard.submit")}
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("offboard.note")}</p>
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
    </Modal>
  );
}
