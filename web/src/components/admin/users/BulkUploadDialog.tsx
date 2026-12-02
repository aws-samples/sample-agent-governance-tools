"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import {
  commitBulkCognitoUsers,
  validateBulkCognitoUsers,
  type BulkUserResult,
} from "@/lib/api";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

export function BulkUploadDialog({
  open,
  onClose,
  onCommitted,
}: {
  open: boolean;
  onClose: () => void;
  onCommitted: () => void;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminUsers");
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<BulkUserResult | null>(null);
  const [committed, setCommitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setContent(await file.text());
    setResult(null);
    setCommitted(false);
    setError("");
  }

  async function validate() {
    setBusy(true);
    setError("");
    try {
      setResult(await validateBulkCognitoUsers(content));
      setCommitted(false);
    } catch (caught) {
      setError(apiMessage(caught, t("bulk.validateFailed")));
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    setBusy(true);
    setError("");
    try {
      const committedResult = await commitBulkCognitoUsers(content);
      setResult(committedResult);
      setCommitted(true);
      onCommitted();
    } catch (caught) {
      setError(apiMessage(caught, t("bulk.commitFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={t("bulk.title")}
      description={t("bulk.description")}
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {committed ? t("action.close") : t("action.cancel")}
          </Button>
          {!committed && (
            <Button
              type="button"
              onClick={result ? commit : validate}
              disabled={busy || !content || Boolean(result && result.passed === 0)}
            >
              {busy
                ? t("bulk.processing")
                : result
                  ? t("bulk.commit", { count: result.passed })
                  : t("bulk.validate")}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">{t("bulk.fileLabel")}</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => chooseFile(event.target.files?.[0])}
            className="block w-full rounded-lg border border-input bg-card px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium"
          />
        </label>
        {fileName && (
          <p className="text-xs text-muted-foreground">{fileName}</p>
        )}
        {result && (
          <div>
            <div className="mb-2 flex flex-wrap gap-3 text-sm">
              <span>{t("bulk.total", { count: result.total })}</span>
              <span className="text-emerald-700">
                {t("bulk.passed", { count: result.passed })}
              </span>
              <span className="text-red-700">
                {t("bulk.failed", { count: result.failed })}
              </span>
            </div>
            <div className="max-h-64 overflow-auto rounded-lg border border-border">
              <table className="w-full min-w-[440px] text-left text-xs">
                <thead className="sticky top-0 bg-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t("bulk.column.line")}</th>
                    <th className="px-3 py-2 font-medium">{t("bulk.column.email")}</th>
                    <th className="px-3 py-2 font-medium">{t("bulk.column.result")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {result.rows.map((row) => (
                    <tr key={`${row.line}-${row.email}`}>
                      <td className="px-3 py-2">{row.line}</td>
                      <td className="break-all px-3 py-2">{row.email || "-"}</td>
                      <td
                        className={`px-3 py-2 ${
                          row.errors.length ? "text-red-700" : "text-emerald-700"
                        }`}
                      >
                        {/* `row.errors` 는 백엔드가 만든 문장이에요 — 그대로 보여줘요. */}
                        {row.errors.join(" · ") ||
                          (committed ? t("bulk.rowRegistered") : t("bulk.rowPassed"))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    </Modal>
  );
}
