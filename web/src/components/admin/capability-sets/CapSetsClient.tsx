"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import useSWR from "swr";
import {
  createAccessConnection,
  listAccessCapabilityList,
  listAccessConnections,
  listAccessGrants,
  putAccessCapabilities,
  seedCapabilityPresets,
  updateAccessConnection,
  type AccessCapability,
  type AccessCapabilityList,
  type AccessConnection,
  type AccessGrant,
} from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import {
  EmptyState,
  Field,
  FormActions,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
  SectionHeading,
  StatusBadge,
  capsOf,
  isConflict,
  parseList,
  textAreaClass,
} from "@/components/admin/access/shared";
import {
  accessCapabilityCacheKey,
  accessCapabilityItems,
} from "@/lib/adminAccessCapabilities";
import { cn } from "@/lib/ui";
import { ResyncPanel } from "./ResyncPanel";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

// 권한 그룹 정의 (/admin/capability-sets) — 기존 access/ 의 connections 탭을
// 분리하고 의미를 재정의했어요. 레코드는 동일한 CONNECTION#<id> 지만
// "업무 시스템 연결"이 아니라 "MCP tool 이 요구하는 권한 그룹"으로 읽어요
// (docs/design/admin-console-spec.md §4.5).
//
// UI 에서 숨기는 필드 5개 — 어떤 코드도 읽지 않고, DB·SaaS 직결이라는 잘못된 그림을
// 만들어요. 필드를 지우지는 않아요(기존 레코드가 그대로 읽혀야 하고 백엔드 변경 0이 목표).
//   kind            → "capability_set" 고정
//   credential_mode → "mcp" 고정
//   target          → 그룹 이름 (ConnectionCreate 필수값이라 이름을 재사용)
//   role_arn        → 전송 생략
//   external_id_ref → 전송 생략
//   enforcement     → 기본값(fine_grained). 판정은 항상 fine_grained 처럼 동작해요
//
// 시안에는 "설명" 입력이 있지만 Connection 레코드에 설명 필드가 없어요. 입력을 조용히
// 버리거나 target 을 설명 저장소로 돌려쓰는 대신, 설계(§4.5)대로 target=이름만 보내고
// 설명 입력은 두지 않아요. capability 별 description 이 이미 의미를 담아요.
const FIXED_KIND = "capability_set";
const FIXED_CREDENTIAL_MODE = "mcp";

export function CapSetsClient() {
  const t = useTranslations("adminCapabilitySets");
  const {
    data: groups,
    error,
    isLoading,
    mutate,
  } = useSWR<AccessConnection[]>("admin/access/connections", listAccessConnections);
  const [selectedId, setSelectedId] = useState("");
  const [creating, setCreating] = useState(false);
  const selected =
    groups?.find((item) => item.connection_id === selectedId) ?? groups?.[0] ?? null;

  const { success, error: toastError } = useToast();
  const [seeding, setSeeding] = useState(false);

  async function loadPresets() {
    setSeeding(true);
    try {
      const r = await seedCapabilityPresets();
      await mutate();
      success(
        t("presets.successTitle"),
        t("presets.successDetail", {
          created: r.created.length,
          skipped: r.skipped.length,
        }),
      );
    } catch {
      toastError(t("presets.errorTitle"));
    } finally {
      setSeeding(false);
    }
  }

  return (
    <div className="min-w-0">
      <PageHeading title={t("page.title")} description={t("page.description")} />

      {/* ADR-0099 — capability 라벨(⑤)과 connection ceiling(⑥)이 인가 경로에서 빠졌어요.
          화면을 지우지 않는 이유는 이 화면이 `Connection` 레코드를 **생성·편집할 수 있는 유일한
          화면**이기 때문이에요(ADR-0014 · ADR-0112) — 기존 레코드 조회·되돌림 경로가 여기를
          봐야 해요. 완전 제거는 별 티켓이에요.

          ⚠️ 옛 주석은 「STS credential broker 가 읽는다」를 보존 근거로 적었는데 그건 **미검증**
          이었어요. 2026-09-05 실측: `issue_credentials`·`get_credential_broker` 의 호출부가
          테스트뿐이고 어떤 라우터도 `credential_broker` 를 import 하지 않아요 — broker 는 **어떤
          프로덕션 경로에도 배선돼 있지 않아요.**

          배너를 두는 이유는 「승인은 초록불인데 호출이 거부돼요」를 고치려고 관리자가 여기로 오는
          걸 막는 거예요 — 여기서 무엇을 바꿔도 도구 인가는 달라지지 않아요. */}
      <div
        role="alert"
        className="mb-5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900"
      >
        <b className="block text-[13px]">{t("notice.title")}</b>
        <p className="mt-1 leading-relaxed">
          {t.rich("notice.layers", { b: (chunks) => <b>{chunks}</b> })}
        </p>
        <p className="mt-1 leading-relaxed">
          {t.rich("notice.whyKept", {
            b: (chunks) => <b>{chunks}</b>,
            code: (chunks) => <code>{chunks}</code>,
          })}
        </p>
      </div>

      {isLoading ? (
        <LoadingRows label={t("list.loading")} />
      ) : error ? (
        <LoadError message={t("list.loadError")} />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <SectionHeading
              title={t("list.sectionTitle")}
              description={t("list.sectionDescription")}
            />
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={loadPresets} disabled={seeding}>
                <Icon name="plus" size={14} />
                {seeding ? t("presets.loading") : t("presets.load")}
              </Button>
              <Button size="sm" onClick={() => setCreating((value) => !value)}>
                <Icon name={creating ? "back" : "plus"} size={14} />
                {creating ? t("actions.backToList") : t("actions.addGroup")}
              </Button>
            </div>
          </div>

          {creating ? (
            <CapSetCreateForm
              onCreated={async (created) => {
                setCreating(false);
                setSelectedId(created.connection_id);
                await mutate();
              }}
              onCancel={() => setCreating(false)}
            />
          ) : groups?.length === 0 ? (
            <EmptyState
              title={t("empty.title")}
              description={t("empty.description")}
              action={
                <Button size="sm" onClick={() => setCreating(true)}>
                  <Icon name="plus" size={14} />
                  {t("empty.action")}
                </Button>
              }
            />
          ) : (
            <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(240px,0.72fr)_minmax(0,1.6fr)]">
              <div className="min-w-0 divide-y divide-border rounded-lg border border-border">
                {groups?.map((group) => (
                  <button
                    key={group.connection_id}
                    type="button"
                    aria-pressed={selected?.connection_id === group.connection_id}
                    onClick={() => setSelectedId(group.connection_id)}
                    className={cn(
                      "flex w-full min-w-0 items-start justify-between gap-3 px-4 py-3 text-left first:rounded-t-lg last:rounded-b-lg",
                      selected?.connection_id === group.connection_id
                        ? "bg-blue-50"
                        : "hover:bg-accent/50",
                    )}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">
                        {group.name}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {t("list.ceilingCount", { count: group.ceiling.length })}
                        {group.kind !== FIXED_KIND && ` · ${group.kind}`}
                      </span>
                    </span>
                    <StatusBadge status={group.status} />
                  </button>
                ))}
              </div>

              {selected && (
                <div className="min-w-0 space-y-5">
                  <CapSetEditForm
                    key={`${selected.connection_id}:${selected.updated_at}`}
                    group={selected}
                    onSaved={() => mutate()}
                  />
                  <CapabilityEditor key={selected.connection_id} group={selected} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CapSetCreateForm({
  onCreated,
  onCancel,
}: {
  onCreated: (group: AccessConnection) => void;
  onCancel: () => void;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminCapabilitySets");
  const [name, setName] = useState("");
  const [ceiling, setCeiling] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ceilingItems = parseList(ceiling);
    if (!name.trim()) {
      setError(t("createForm.nameRequired"));
      return;
    }
    if (ceilingItems.length === 0) {
      setError(t("createForm.ceilingRequired"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await createAccessConnection({
        name: name.trim(),
        // 서버 필수값이지만 화면에서는 묻지 않아요 — 고정값·이름 재사용.
        kind: FIXED_KIND,
        credential_mode: FIXED_CREDENTIAL_MODE,
        target: name.trim(),
        ceiling: ceilingItems,
        enforcement: "fine_grained",
      });
      onCreated(created);
    } catch (caught) {
      setError(apiMessage(caught, t("createForm.saveFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="max-w-4xl space-y-5 rounded-lg border border-border p-4 sm:p-5"
    >
      <div>
        <h3 className="text-base font-semibold">{t("createForm.title")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t("createForm.idHint")}</p>
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Field label={t("createForm.nameLabel")} htmlFor="capset-name" required>
          <Input
            id="capset-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("createForm.namePlaceholder")}
            maxLength={120}
            required
          />
        </Field>
        <div className="sm:col-span-2">
          <Field
            label={t("createForm.ceilingLabel")}
            htmlFor="capset-ceiling"
            hint={t("createForm.ceilingHint")}
            required
          >
            <textarea
              id="capset-ceiling"
              value={ceiling}
              onChange={(event) => setCeiling(event.target.value)}
              rows={3}
              placeholder={"invoice.read\ninvoice.approve"}
              className={textAreaClass}
              required
            />
          </Field>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t.rich("createForm.ceilingHelp", {
              mono: (chunks) => (
                <span className="font-mono text-[11px]">{chunks}</span>
              ),
            })}
          </p>
        </div>
      </div>
      <FormActions busy={busy} error={error} onCancel={onCancel} />
    </form>
  );
}

function CapSetEditForm({
  group,
  onSaved,
}: {
  group: AccessConnection;
  onSaved: () => void;
}) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminCapabilitySets");
  const [name, setName] = useState(group.name);
  const [ceiling, setCeiling] = useState(group.ceiling.join("\n"));
  const [status, setStatus] = useState(group.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const { confirm, dialog } = useConfirm();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ceilingItems = parseList(ceiling);
    if (!name.trim() || ceilingItems.length === 0) {
      setError(t("editForm.fieldsRequired"));
      return;
    }
    // 상한을 좁히면 기존 권한이 조용히 끊겨요 (판정 8번 CAPABILITY_OUTSIDE_CEILING).
    // 영향 grant 를 세어 확인 모달에 띄워요 — 조회 API 는 이미 있어서 조합으로 돼요.
    const removed = group.ceiling.filter((item) => !ceilingItems.includes(item));
    if (removed.length > 0) {
      // 조회 실패(unknown)와 0건(none)을 반드시 구분해요. 실패를 "영향 없음"으로
      // 보여주면 admin 이 수백 명의 권한을 끊으면서 안전하다고 오해해요.
      let affected: AccessGrant[] | null = null;
      try {
        affected = (await listAccessGrants()).filter(
          (grant) =>
            grant.connection_id === group.connection_id &&
            grant.status === "ACTIVE" &&
            grant.capabilities.some((cap) => removed.includes(cap)),
        );
      } catch {
        affected = null;
      }
      const impact =
        affected === null
          ? t("narrow.impactUnknown")
          : affected.length > 0
            ? t("narrow.impactAffected", { count: affected.length })
            : t("narrow.impactNone");
      const accepted = await confirm({
        title: t("narrow.title"),
        description: t("narrow.description", {
          removed: removed.join(", "),
          impact,
        }),
        confirmLabel: t("narrow.confirmLabel"),
        variant: "destructive",
      });
      if (!accepted) return;
    }
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      // target 은 이 화면이 만든 그룹(kind="capability_set")일 때만 이름과 맞춰요.
      // 기존 업무 Connection(kind="aws" 등)은 target 이 ARN·DB 식별자이고, 보내면
      // 서버가 resource 를 재파생해(access_router.py:481) 데이터가 손상돼요.
      await updateAccessConnection(group.connection_id, {
        name: name.trim(),
        ...(group.kind === FIXED_KIND ? { target: name.trim() } : {}),
        ceiling: ceilingItems,
        status,
      });
      setSaved(true);
      onSaved();
    } catch (caught) {
      setError(apiMessage(caught, t("editForm.saveFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="min-w-0 rounded-lg border border-border p-4">
      {dialog}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{t("editForm.title")}</h3>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {group.connection_id}
          </p>
        </div>
        <Badge variant="outline">
          {t("list.ceilingCount", { count: group.ceiling.length })}
        </Badge>
      </div>
      {group.kind !== FIXED_KIND && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          {t.rich("editForm.foreignRecord", {
            kind: group.kind,
            b: (chunks) => <b>{chunks}</b>,
            mono: (chunks) => <span className="font-mono">{chunks}</span>,
          })}
        </div>
      )}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field
          label={t("editForm.nameLabel")}
          htmlFor={`capset-edit-name-${group.connection_id}`}
          required
        >
          <Input
            id={`capset-edit-name-${group.connection_id}`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            required
          />
        </Field>
        <Field
          label={t("editForm.statusLabel")}
          htmlFor={`capset-edit-status-${group.connection_id}`}
        >
          <Select
            id={`capset-edit-status-${group.connection_id}`}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            className="w-full"
          >
            <option value="ACTIVE">Active</option>
            <option value="DISABLED">Disabled</option>
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Field
            label={t("editForm.ceilingLabel")}
            htmlFor={`capset-edit-ceiling-${group.connection_id}`}
            hint={t("editForm.ceilingHint")}
            required
          >
            <textarea
              id={`capset-edit-ceiling-${group.connection_id}`}
              value={ceiling}
              onChange={(event) => setCeiling(event.target.value)}
              rows={3}
              className={textAreaClass}
              required
            />
          </Field>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? t("editForm.saving") : t("editForm.save")}
        </Button>
        {saved && (
          <span className="text-xs text-emerald-700">{t("editForm.saved")}</span>
        )}
        {error && <InlineError message={error} />}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t("editForm.disabledNote")}</p>
    </form>
  );
}

type AccessCapabilityDraft = AccessCapability & { operationsText: string };

function CapabilityEditor({ group }: { group: AccessConnection }) {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("adminCapabilitySets");
  // 낙관적 락(결함 #9): 목록과 함께 version을 받아, 저장 시 expected_version으로 되돌려줘요.
  const {
    data,
    error: loadError,
    isLoading,
    mutate,
  } = useSWR<AccessCapabilityList>(
    accessCapabilityCacheKey(group.connection_id),
    () => listAccessCapabilityList(group.connection_id),
  );
  const [draft, setDraft] = useState<AccessCapabilityDraft[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const capabilities = accessCapabilityItems(data);
  const items =
    draft ??
    (capabilities ?? []).map((item) => ({
      ...item,
      operationsText: item.operations.join(", "),
    }));
  const granted = capsOf(capabilities, group.ceiling);

  function update(index: number, patch: Partial<AccessCapabilityDraft>) {
    setDraft(
      items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
    );
    setSaved(false);
  }

  function add() {
    setDraft([
      ...items,
      { name: "", description: "", operations: [], operationsText: "", status: "ACTIVE" },
    ]);
    setSaved(false);
    setError("");
  }

  async function save() {
    const normalized = items.map(({ operationsText, ...item }) => ({
      ...item,
      name: item.name.trim(),
      description: item.description.trim(),
      operations: parseList(operationsText),
    }));
    if (normalized.some((item) => !item.name)) {
      setError(t("capabilities.nameRequired"));
      return;
    }
    if (new Set(normalized.map((item) => item.name)).size !== normalized.length) {
      setError(t("capabilities.nameDuplicate"));
      return;
    }
    const outside = normalized.find((item) => !group.ceiling.includes(item.name));
    if (outside) {
      setError(t("capabilities.outsideCeiling", { name: outside.name }));
      return;
    }
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      // GET에서 받은 version을 expected_version으로 되돌려요 — 그새 다른 admin이 저장했으면
      // 백엔드가 409를 돌려줘요(낙관적 락). 저장 버튼은 로딩이 끝난 뒤에만 보여서 여기서
      // data.version은 항상 정의돼 있어요.
      await putAccessCapabilities(group.connection_id, normalized, data?.version);
      setDraft(null);
      await mutate();
      setSaved(true);
    } catch (caught) {
      if (isConflict(caught)) {
        // 다른 사람이 먼저 저장 — 최신 목록을 다시 불러와 편집 내용을 버려요.
        await mutate();
        setDraft(null);
        setError(t("capabilities.conflict"));
      } else {
        setError(apiMessage(caught, t("capabilities.saveFailed")));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">capability</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("capabilities.description")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={add}
          disabled={isLoading || Boolean(loadError)}
        >
          <Icon name="plus" size={14} />
          capability
        </Button>
      </div>

      {isLoading ? (
        <div className="mt-4">
          <LoadingRows label={t("capabilities.loading")} count={2} />
        </div>
      ) : loadError ? (
        <div className="mt-4">
          <LoadError message={t("capabilities.loadError")} />
        </div>
      ) : items.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
          {t("capabilities.empty")}
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {items.map((item, index) => (
            <div
              key={index}
              className="grid min-w-0 gap-3 border-b border-border pb-3 last:border-0 last:pb-0 sm:grid-cols-2"
            >
              <Field
                label={t("capabilities.nameLabel")}
                htmlFor={`cap-name-${group.connection_id}-${index}`}
              >
                <Input
                  id={`cap-name-${group.connection_id}-${index}`}
                  value={item.name}
                  onChange={(event) => update(index, { name: event.target.value })}
                  placeholder={t("capabilities.namePlaceholder")}
                />
              </Field>
              <Field
                label={t("capabilities.statusLabel")}
                htmlFor={`cap-status-${group.connection_id}-${index}`}
              >
                <Select
                  id={`cap-status-${group.connection_id}-${index}`}
                  value={item.status}
                  onChange={(event) => update(index, { status: event.target.value })}
                  className="w-full"
                >
                  <option value="ACTIVE">Active</option>
                  <option value="DISABLED">Disabled</option>
                </Select>
              </Field>
              <Field
                label={t("capabilities.descriptionLabel")}
                htmlFor={`cap-description-${group.connection_id}-${index}`}
              >
                <Input
                  id={`cap-description-${group.connection_id}-${index}`}
                  value={item.description}
                  onChange={(event) => update(index, { description: event.target.value })}
                  placeholder={t("capabilities.descriptionPlaceholder")}
                />
              </Field>
              <Field
                label={t("capabilities.operationsLabel")}
                htmlFor={`cap-operations-${group.connection_id}-${index}`}
                hint={t("capabilities.operationsHint")}
              >
                <div className="flex min-w-0 gap-2">
                  <Input
                    id={`cap-operations-${group.connection_id}-${index}`}
                    value={item.operationsText}
                    onChange={(event) =>
                      update(index, { operationsText: event.target.value })
                    }
                    placeholder="read, list"
                    className="min-w-0"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setDraft(items.filter((_, itemIndex) => itemIndex !== index))
                    }
                    className="mt-1 shrink-0 text-red-600"
                    aria-label={t("capabilities.deleteAria", {
                      name: item.name || "capability",
                    })}
                  >
                    {t("capabilities.delete")}
                  </Button>
                </div>
              </Field>
            </div>
          ))}
        </div>
      )}

      {!loadError && !isLoading && (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <Button type="button" size="sm" onClick={save} disabled={busy}>
              {busy ? t("capabilities.saving") : t("capabilities.save")}
            </Button>
            {saved && (
              <span className="text-xs text-emerald-700">{t("capabilities.saved")}</span>
            )}
            {error && <InlineError message={error} />}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            {t("capabilities.grantedSummary", {
              granted:
                granted.length > 0
                  ? granted.join(", ")
                  : t("capabilities.grantedNone"),
            })}
          </p>
          {/* `capabilitiesVersion` 은 낙관적 락을 위한 값이었어요 — 재동기화 «쓰기» 가 없어져서
              (IH-162 ③ · ADR-0112) 더 필요하지 않아요. */}
          <ResyncPanel group={group} capabilities={capabilities ?? []} />
        </>
      )}
    </section>
  );
}
