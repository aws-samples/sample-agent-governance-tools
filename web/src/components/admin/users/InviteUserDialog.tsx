"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { inviteCognitoUser, type CognitoUser } from "@/lib/api";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

export function InviteUserDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (user: CognitoUser) => void;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminUsers");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [team, setTeam] = useState("");
  const [groups, setGroups] = useState<string[]>(["user"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggleGroup(group: string) {
    setGroups((current) =>
      current.includes(group)
        ? current.filter((item) => item !== group)
        : [...current, group],
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (groups.length === 0) {
      setError(t("invite.groupRequired"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const user = await inviteCognitoUser({ email, name, team, groups });
      onCreated(user);
      onClose();
    } catch (caught) {
      setError(apiMessage(caught, t("invite.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={t("invite.title")}
      description={t("invite.description")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("action.cancel")}
          </Button>
          <Button type="submit" form="invite-user-form" disabled={busy}>
            {busy ? t("invite.submitting") : t("invite.submit")}
          </Button>
        </>
      }
    >
      <form id="invite-user-form" onSubmit={submit} className="space-y-4">
        <Field label={t("field.email")} htmlFor="invite-email">
          <Input
            id="invite-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field label={t("field.name")} htmlFor="invite-name">
          <Input
            id="invite-name"
            required
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label={t("field.team")} htmlFor="invite-team">
          <Input
            id="invite-team"
            value={team}
            onChange={(event) => setTeam(event.target.value)}
          />
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">{t("field.groups")}</legend>
          <div className="flex gap-5">
            {/* 체크박스 라벨은 Cognito 그룹 이름(식별자)이라 번역하지 않아요. */}
            {["user", "admin"].map((group) => (
              <label key={group} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={groups.includes(group)}
                  onChange={() => toggleGroup(group)}
                  className="size-4 accent-primary"
                />
                {group}
              </label>
            ))}
          </div>
        </fieldset>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <label htmlFor={htmlFor} className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}
