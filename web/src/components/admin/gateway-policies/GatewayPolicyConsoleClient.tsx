"use client";

/**
 * Gateway 별 Cedar 정책 콘솔.
 *
 * 왜 있나: 기존 "Cedar 정책" 화면은 원장이 아는 agent 만 대조해요. 그래서 원장 밖 정책은
 * 한 줄도 안 보였어요 — 실측에서 두 Gateway 에 11장이 ENFORCE 로 살아 있는데 화면에는
 * 없었어요. 이 화면은 Gateway 를 출발점으로 잡아요.
 *
 * 화면이 지키는 규칙 두 개:
 *  - **못 본 것을 깨끗함으로 그리지 않아요.** Target 을 못 읽으면 낡음 판정을 안 했다는
 *    사실을 그대로 띄워요(`actions_observed=false`).
 *  - **Agora 가 컴파일하는 정책의 편집은 임시예요.** 다음 배포가 덮어써요. 막지는 않지만
 *    저장 전에 그 사실을 읽게 해요.
 */

import { useMemo, useState, type ReactNode } from "react";
import { gatewayDiagnostic } from "@/lib/gatewayDiagnostic";
import { useTranslations } from "next-intl";
import useSWR from "swr";

import { Icon } from "@/components/ui/icon";
import {
  deleteGatewayPolicy,
  getGatewayPolicies,
  policyTone,
  summarize,
  updateGatewayPolicyCedar,
  type GatewayConsoleEntry,
  type GatewayConsolePolicy,
  type GatewayPolicyReport,
  type PolicyOwnership,
  type PolicyTone,
} from "@/lib/api/gatewayPolicies";
import { cn } from "@/lib/ui";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

// 라벨은 카탈로그(`messages/{ko,en}/adminGatewayPolicies.json` 의 `tone.*`·`ownership.*`)에
// 있어요. 여기 남은 건 색만이에요 — 배지 키가 곧 메시지 키라서 한 쪽만 늘리면 키가 비어요.
const TONE_CLASS: Record<PolicyTone, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-800",
  stale: "border-red-300 bg-red-50 text-red-800",
  unrestricted: "border-amber-300 bg-amber-50 text-amber-900",
  unknown: "border-slate-300 bg-slate-100 text-slate-700",
};

const OWNERSHIP_CLASS: Record<PolicyOwnership, string> = {
  "agora-agent": "border-blue-300 bg-blue-50 text-blue-800",
  "agora-shared": "border-indigo-300 bg-indigo-50 text-indigo-800",
  "agora-domain-rule": "border-violet-300 bg-violet-50 text-violet-800",
  external: "border-slate-300 bg-slate-50 text-slate-700",
};

// 한 문장 안에 강조·코드가 섞인 문구는 키를 쪼개지 않고 next-intl rich text 로 넘겨요.
// 쪼개면 영어에서 어순이 깨져요.
const RICH_TAGS = {
  b: (chunks: ReactNode) => <b>{chunks}</b>,
  code: (chunks: ReactNode) => <code>{chunks}</code>,
};

export function GatewayPolicyConsoleClient() {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminGatewayPolicies");
  const { data, error, isLoading, isValidating, mutate } =
    useSWR<GatewayPolicyReport>("admin/identity/gateway-policies", getGatewayPolicies, {
      revalidateOnFocus: false,
      refreshInterval: 0,
    });

  const totals = useMemo(() => {
    if (!data) return null;
    return data.gateways.reduce(
      (acc, gw) => {
        const s = summarize(gw);
        return {
          gateways: acc.gateways + 1,
          policies: acc.policies + s.total,
          stale: acc.stale + s.stale,
          unknown: acc.unknown + s.unknown,
        };
      },
      { gateways: 0, policies: 0, stale: 0, unknown: 0 },
    );
  }, [data]);

  return (
    <div className="mx-auto w-full max-w-[1400px]">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{t("page.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("page.description")}</p>
        </div>
        <button
          type="button"
          onClick={() => void mutate()}
          disabled={isValidating}
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
        >
          <Icon name="refresh" className="h-4 w-4" />
          {isValidating ? t("action.refreshing") : t("action.refresh")}
        </button>
      </header>

      {totals && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label={t("stat.gateways")} value={totals.gateways} />
          <Stat label={t("stat.policies")} value={totals.policies} />
          <Stat
            label={t("stat.stale")}
            value={totals.stale}
            tone={totals.stale ? "bad" : "plain"}
          />
          <Stat
            label={t("stat.unknown")}
            value={totals.unknown}
            tone={totals.unknown ? "warn" : "plain"}
          />
        </div>
      )}

      <details className="mb-5 rounded-md border bg-card px-3 py-2 text-xs">
        <summary className="cursor-pointer font-medium">{t("legend.summary")}</summary>
        <ul className="mt-2 space-y-1 text-muted-foreground">
          <li>{t.rich("legend.stale", RICH_TAGS)}</li>
          <li>{t.rich("legend.unrestricted", RICH_TAGS)}</li>
          <li>{t.rich("legend.unknown", RICH_TAGS)}</li>
          <li>{t.rich("legend.ownership", RICH_TAGS)}</li>
          <li>{t.rich("legend.principal", RICH_TAGS)}</li>
        </ul>
      </details>

      {data?.warnings.length ? (
        <ul className="mb-5 space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {data.warnings.map((w) => (
            <li key={w}>· {gatewayDiagnostic(w, t)}</li>
          ))}
        </ul>
      ) : null}

      {isLoading ? (
        <p className="rounded-md border p-6 text-sm text-muted-foreground">
          {t("state.loading")}
        </p>
      ) : error || !data ? (
        <div className="rounded-md border border-red-300 bg-red-50 p-6 text-sm text-red-800">
          <p className="font-medium">{t("state.errorTitle")}</p>
          <p className="mt-1">
            {apiMessage(error, t("state.errorUnknown"))}
          </p>
        </div>
      ) : data.gateways.length === 0 ? (
        <p className="rounded-md border p-6 text-sm text-muted-foreground">
          {t("state.emptyGateways")}
        </p>
      ) : (
        <div className="space-y-5">
          {data.gateways.map((gw) => (
            <GatewayCard key={gw.gateway_id} entry={gw} onChanged={() => void mutate()} />
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  tone = "plain",
}: {
  label: string;
  value: number;
  tone?: "plain" | "warn" | "bad";
}) {
  const cls =
    tone === "bad"
      ? "text-red-700"
      : tone === "warn"
        ? "text-amber-700"
        : "text-foreground";
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className={cn("text-2xl font-bold tabular-nums", cls)}>{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function GatewayCard({
  entry,
  onChanged,
}: {
  entry: GatewayConsoleEntry;
  onChanged: () => void;
}) {
  const t = useTranslations("adminGatewayPolicies");
  const summary = summarize(entry);
  const modeClass =
    entry.enforcement_mode === "ENFORCE"
      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
      : entry.enforcement_mode === "LOG_ONLY"
        ? "border-amber-300 bg-amber-50 text-amber-900"
        : "border-slate-300 bg-slate-100 text-slate-700";

  return (
    <section className="rounded-lg border bg-card">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{entry.name}</h2>
            <span className={cn("rounded-full border px-2 py-0.5 text-xs font-medium", modeClass)}>
              {entry.enforcement_mode || t("gateway.modeUnknown")}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("gateway.policyCount", { count: summary.total })}
            </span>
            {summary.stale > 0 && (
              <span className="rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-800">
                {t("gateway.staleCount", { count: summary.stale })}
              </span>
            )}
          </div>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {t("gateway.engine", { id: entry.engine_id || t("gateway.engineNone") })}
          </p>
          {entry.target_names.length > 0 && (
            <p className="mt-1 font-mono text-xs text-muted-foreground">
              {t("gateway.targets", { names: entry.target_names.join(" · ") })}
            </p>
          )}
        </div>
      </header>

      {!entry.actions_observed && (
        <p className="border-b bg-slate-50 px-4 py-2 text-xs text-slate-700">
          {t.rich("gateway.actionsNotObserved", RICH_TAGS)}
        </p>
      )}
      {/* 엔진이 없다는 사실은 아래 빈 목록 문구가 이미 말해요. 같은 문장을 두 번 띄우면
          읽는 사람이 서로 다른 두 문제로 착각해요(2026-08-29 브라우저 확인에서 잡혔어요). */}
      {entry.reason && entry.engine_id && (
        <p className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">{gatewayDiagnostic(entry.reason, t)}</p>
      )}

      {entry.policies.length === 0 ? (
        <p className="px-4 py-5 text-sm text-muted-foreground">
          {entry.engine_id
            ? gatewayDiagnostic(entry.reason, t) || t("gateway.noPolicies")
            : t("gateway.noEngine")}
        </p>
      ) : (
        <ul className="divide-y">
          {entry.policies.map((policy) => (
            <PolicyRow
              key={policy.policy_id}
              engineId={entry.engine_id}
              policy={policy}
              actionsObserved={entry.actions_observed}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function PolicyRow({
  engineId,
  policy,
  actionsObserved,
  onChanged,
}: {
  engineId: string;
  policy: GatewayConsolePolicy;
  actionsObserved: boolean;
  onChanged: () => void;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminGatewayPolicies");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(policy.cedar);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  const tone = policyTone(policy, actionsObserved);

  async function save() {
    setBusy("save");
    setMessage("");
    setFailed(false);
    try {
      const result = await updateGatewayPolicyCedar(engineId, policy.policy_id, draft);
      setFailed(!result.ok);
      setMessage(
        result.ok
          ? t("message.saved", { status: result.status })
          : t("message.saveRejected", { status: result.status, reason: result.reason }),
      );
      if (result.ok) setEditing(false);
      onChanged();
    } catch (e) {
      setFailed(true);
      setMessage(apiMessage(e, t("message.saveFailed")));
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    setBusy("delete");
    setMessage("");
    setFailed(false);
    try {
      const result = await deleteGatewayPolicy(engineId, policy.policy_id);
      setFailed(!result.absence_confirmed);
      setMessage(
        result.absence_confirmed ? t("message.deleted") : result.reason,
      );
      setConfirmDelete(false);
      onChanged();
    } catch (e) {
      setFailed(true);
      setMessage(apiMessage(e, t("message.deleteFailed")));
    } finally {
      setBusy("");
    }
  }

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="inline-flex items-center gap-1 font-mono text-sm font-medium hover:underline"
            >
              {/* ICON_PATHS 에 chevron 키가 없어요(nav.ts:125). 문자로 두면 키가 늘거나
                  줄어도 안 깨져요. */}
              <span aria-hidden className="inline-block w-3 text-muted-foreground">
                {open ? "▾" : "▸"}
              </span>
              {policy.name || policy.policy_id}
            </button>
            <span className={cn("rounded-full border px-2 py-0.5 text-xs font-medium", TONE_CLASS[tone])}>
              {t(`tone.${tone}`)}
            </span>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-xs",
                OWNERSHIP_CLASS[policy.ownership],
              )}
            >
              {t(`ownership.${policy.ownership}`)}
            </span>
            {policy.status && policy.status !== "ACTIVE" && (
              <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                {policy.status}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {policy.action_unrestricted
              ? t("policy.actionUnrestricted")
              : t("policy.actionCount", { count: policy.actions.length })}
            {" · "}
            {policy.size_bytes} B
            {policy.created_at ? ` · ${policy.created_at.slice(0, 19).replace("T", " ")}` : ""}
          </p>
          {/* principal 은 낡음의 두 번째 축이에요 — action 은 멀쩡한데 가리키는 봇이
              사라진 정책이 실제로 있어요(옛 PoC). id 를 띄워 관리자가 판단하게 해요.
              존재 여부를 서버가 조회하지는 않아요. */}
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {t("policy.principalLine", {
              type: policy.principal_type || t("policy.principalTypeUnknown"),
              subjects:
                policy.principal_ids.length > 0
                  ? policy.principal_ids.join(", ")
                  : t("policy.principalNone"),
            })}
          </p>
          {policy.stale_actions.length > 0 && (
            <p className="mt-1 rounded border border-red-300 bg-red-50 px-2 py-1 font-mono text-xs text-red-800">
              {t("policy.staleActions", { actions: policy.stale_actions.join(", ") })}
            </p>
          )}
          {policy.read_error && (
            <p className="mt-1 text-xs text-amber-800">
              {t("policy.readError", { message: policy.read_error })}
            </p>
          )}
          {policy.status_reasons.length > 0 && (
            <p className="mt-1 text-xs text-amber-800">{policy.status_reasons.join("; ")}</p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setDraft(policy.cedar);
              setEditing(true);
              setOpen(true);
              setMessage("");
            }}
            disabled={!engineId || !!busy || !!policy.read_error}
            className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
          >
            {t("policy.editCedar")}
          </button>
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            disabled={!engineId || !!busy}
            className="rounded-md border border-red-300 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            {t("policy.delete")}
          </button>
        </div>
      </div>

      {message && (
        <p
          className={cn(
            "mt-2 rounded border px-2 py-1 text-xs",
            failed
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-emerald-300 bg-emerald-50 text-emerald-800",
          )}
        >
          {message}
        </p>
      )}

      {confirmDelete && (
        <div className="mt-2 rounded-md border border-red-300 bg-red-50 p-3 text-xs text-red-900">
          <p className="font-medium">{t("confirm.title")}</p>
          <p className="mt-1">
            {t("confirm.body")}
            {policy.ownership !== "external" && (
              <>
                {" "}
                {t.rich("confirm.compiled", RICH_TAGS)}
              </>
            )}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy === "delete"}
              className="rounded-md bg-red-700 px-3 py-1 font-medium text-white hover:bg-red-800 disabled:opacity-50"
            >
              {busy === "delete" ? t("confirm.deleting") : t("confirm.delete")}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="rounded-md border border-red-300 px-3 py-1"
            >
              {t("action.cancel")}
            </button>
          </div>
        </div>
      )}

      {open && (
        <div className="mt-2">
          {editing ? (
            <>
              {policy.edit_overwritten_by_deploy && (
                <p className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                  {t.rich("edit.overwriteWarning", RICH_TAGS)}
                </p>
              )}
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                spellCheck={false}
                rows={Math.min(24, Math.max(8, draft.split("\n").length + 2))}
                className="w-full rounded-md border bg-background p-3 font-mono text-xs leading-relaxed"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {/* 바이트 수는 «문자열» 로 넘겨요. 숫자로 넘기면 로케일 자릿수 구분자가
                    붙어서 지금 한국어 화면과 달라져요. */}
                {t("edit.sizeHint", {
                  bytes: String(new TextEncoder().encode(draft).length),
                })}
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={busy === "save" || !draft.trim() || draft === policy.cedar}
                  className="rounded-md bg-foreground px-3 py-1 text-xs font-medium text-background disabled:opacity-50"
                >
                  {busy === "save" ? t("edit.saving") : t("edit.save")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setDraft(policy.cedar);
                  }}
                  className="rounded-md border px-3 py-1 text-xs"
                >
                  {t("action.cancel")}
                </button>
              </div>
            </>
          ) : (
            <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed">
              {policy.cedar || t("policy.cedarUnreadable")}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}
