"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { useTranslations, useLocale } from "next-intl";
import {
  ALL_USERS_SWR_KEY,
  deleteAccessGrant,
  listAccessConnections,
  listAccessGrants,
  listAllCognitoUsers,
  type AccessConnection,
  type AccessGrant,
  type CognitoUser,
} from "@/lib/api";
import {
  filterAccessGrants,
  grantRevokeAvailability,
  grantSubjectPresentation,
  grantTargetPresentation,
  ASSET_NAMES_NOT_REQUESTED,
  grantUsersBySub,
} from "@/lib/adminGrants";
import { subjectText, targetText } from "@/lib/grantPresentation";
import { toolGrantGroupLabelKey } from "@/lib/toolAccess";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  EmptyState,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
  StatusBadge,
  TagList,
  effectiveGrantStatus,
  formatEpoch,
} from "@/components/admin/access/shared";
import { useApiErrorMessage } from "@/lib/api/useApiErrorMessage";

// 사용자 권한 (/admin/grants) — ⑦ grant 를 **필터 없이 전역으로** 조회하고 회수하는 화면이에요.
//
// 판정은 전부 `@/lib/adminGrants` 의 순수 함수예요. 컴포넌트는 그리기만 해요 —
// 테스트 러너가 `.tsx` 를 못 돌리니까요(`web/package.json` 의 test 목록에 `.tsx` 가 0개).
//
// ⚠️ **문구의 출처가 둘이에요.** 화면 전용 문구는 `messages/{ko,en}/authorization.json` 에
// 있고, `grantSubjectPresentation`·`grantTargetPresentation` 이 돌려주는 «한국어 고정» 라벨은
// 그 함수를 함께 쓰는 `/admin/users` 패널이 아직 i18n 이 안 돼서 라이브러리에 남아 있어요
// (`@/lib/adminGrants` 머리말). 그래서 이 화면은 그 라벨을 그리지 않고, 같은 함수가 돌려주는
// **구조**(`kind`·`nameStatus`·`assetId`)로 번역된 문구를 다시 골라요. 두 화면이 같은 판정을
// 쓰되 각자 자기 로케일로 말해요.
//
// ⚠️ **부여는 여기서 못 해요.** `POST /api/admin/access-grants` 와 `.../{id}/reissue` 는 둘 다
// `HTTPException(410)` 이에요(ADR-0099 결정 2). 그래서 부여 폼을 지웠고, 대신 **비활성 버튼 +
// 이유** 를 남겨요 — 버튼까지 지우면 「이 화면에서 부여할 수 없다」가 화면에서 안 보여요.

export function GrantsClient() {
  const apiMessage = useApiErrorMessage();
  const t = useTranslations("authorization");
  const {
    data: grants,
    error,
    isLoading,
    mutate,
  } = useSWR<AccessGrant[]>("admin/access-grants", listAccessGrants);
  const { data: connections } = useSWR<AccessConnection[]>(
    "admin/access/connections",
    listAccessConnections,
  );
  const { data: users, error: usersError } = useSWR<CognitoUser[]>(
    ALL_USERS_SWR_KEY,
    listAllCognitoUsers,
  );
  const [actionError, setActionError] = useState("");
  const [revoking, setRevoking] = useState("");
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const { confirm, dialog } = useConfirm();

  const connectionNames = useMemo(
    () => new Map(connections?.map((item) => [item.connection_id, item.name]) ?? []),
    [connections],
  );
  const usersBySub = useMemo(() => grantUsersBySub(users), [users]);

  const visible = useMemo(
    () =>
      filterAccessGrants(grants, {
        query,
        groupFilter,
        connectionNames,
        usersBySub,
        // 검색은 «화면에 보이는 그 글자» 로 해요 — 영어 화면에서 한국어 라벨을 찾게 두면
        // 검색창이 거짓말해요.
        resolveGroupLabel: (groupId) => {
          const key = toolGrantGroupLabelKey(groupId);
          return key ? t(key) : groupId;
        },
      }),
    [grants, groupFilter, query, connectionNames, usersBySub, t],
  );

  async function revoke(grant: AccessGrant) {
    const subject = subjectText(
      t,
      grantSubjectPresentation(grant, usersBySub.get(grant.principal_id)),
    );
    // ⚠️ 이 화면은 자산 인벤토리를 «부르지 않아요». 기본값(`observed: false`)을 쓰면 모든 행이
    // 「아직 읽지 못해서」라는 진행 중 문구를 영구히 달아요 — 기다리면 나온다고 읽혀요.
    const target = targetText(
      t,
      grant,
      grantTargetPresentation(grant, ASSET_NAMES_NOT_REQUESTED),
    );
    const accepted = await confirm({
      title: t("grants.revoke.dialogTitle"),
      description: t("grants.revoke.confirm", {
        subject: subject.label,
        target: target.label,
      }),
      confirmLabel: t("grants.revoke.confirmLabel"),
      variant: "destructive",
    });
    if (!accepted) return;
    setRevoking(grant.grant_id);
    setActionError("");
    try {
      await deleteAccessGrant(grant.grant_id);
      await mutate();
    } catch (caught) {
      setActionError(apiMessage(caught, t("grants.revoke.failed")));
    } finally {
      setRevoking("");
    }
  }

  return (
    <div className="min-w-0">
      {dialog}
      <PageHeading
        title={t("grants.page.title")}
        description={t("grants.page.description")}
      />

      {/* 「회수」가 실제 판정을 바꾼다는 사실을 배너로 올려요.
          근거(직접 확인, 2026-09-06): `access_router.revoke_access_grant` → `put_grant` →
          `store.grant_key_for` 가 만드는 `(PRINCIPAL#|GROUP#, GRANT#<asset>#<operation>)` 은
          `gateway_interceptor._has_tool_grant` → `get_tool_grant` 가 읽는 그 키예요.
          interceptor 는 `status is not GrantStatus.ACTIVE` 를 거부해요. 자세한 근거는
          `@/lib/adminGrants` 머리말에 있어요. */}
      <div
        role="alert"
        className="mb-5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900"
      >
        <b className="block text-[13px]">{t("grants.revokeIsLive.title")}</b>
        <p className="mt-1 leading-relaxed">{t("grants.revokeIsLive.notice")}</p>
        <p className="mt-1.5 leading-relaxed">{t("grants.createGoneNotice")}</p>
      </div>

      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label htmlFor="grant-search" className="sr-only">
            {t("grants.searchLabel")}
          </label>
          <Input
            id="grant-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("grants.searchPlaceholder")}
            className="w-full min-w-0 sm:w-80"
          />
          <label htmlFor="grant-group-filter" className="sr-only">
            {t("grants.groupFilterLabel")}
          </label>
          <Select
            id="grant-group-filter"
            value={groupFilter}
            onChange={(event) => setGroupFilter(event.target.value)}
            className="w-full sm:w-56"
          >
            <option value="">{t("grants.groupFilterAll")}</option>
            {connections?.map((connection) => (
              <option key={connection.connection_id} value={connection.connection_id}>
                {connection.name}
              </option>
            ))}
          </Select>
        </div>
        {/* 비활성 + 이유 — 410 인 경로를 버튼으로 열어 두지 않고, 그렇다고 숨기지도 않아요. */}
        <Button size="sm" disabled title={t("grants.createGoneNotice")}>
          {t("grants.createDisabledLabel")}
        </Button>
      </div>

      {actionError && (
        <div className="mb-4">
          <InlineError message={actionError} />
        </div>
      )}
      {usersError && (
        <div className="mb-4">
          <InlineError message={t("grants.usersLoadError")} />
        </div>
      )}

      {isLoading ? (
        <LoadingRows label={t("grants.loading")} />
      ) : error ? (
        <LoadError message={t("grants.loadError")} />
      ) : grants?.length === 0 ? (
        <EmptyState
          title={t("grants.empty.title")}
          description={t("grants.empty.description")}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          title={t("grants.filteredEmptyTitle")}
          description={t("grants.filteredEmptyHint")}
        />
      ) : (
        <div className="rounded-lg border border-border">
          {/* 열 제목 — 행과 «같은» grid template 이어야 열이 맞아요. `<table>` 이 아니라
              `<div>` grid 라 colSpan 은 없어요(빈 상태·로딩은 별 컴포넌트예요).
              ⚠️ 3열은 «고정폭» 이어야 해요. `auto` 로 두면 각 행이 독립된 grid container 라서
              그 트랙이 «행마다 다른 내용 폭» 에 맞춰지고, 남은 폭이 1·2열에 다르게 배분돼
              **클래스 문자열이 같아도 계산 결과가 갈라져요.** 2026-09-06 브라우저 실측:
              열 제목 `599.9 654.5 19.6` / 회수 버튼 행 `586.9 640.3 46.8` /
              REVOKED 행 `602.7 657.5 13.8` → 대상 열이 헤더 대비 −13px, 행끼리 16px 어긋났어요.
              옛 주석은 「같은 template 이라 어긋나지 않아요」라고 단정했는데 거짓이었어요 —
              이 계열은 **브라우저에서만** 잡혀요. 폭을 바꿀 때 세 grid 를 함께 보세요. */}
          <div className="hidden gap-3 border-b border-border bg-muted/40 px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.2fr)_4rem]">
            <div>{t("grants.table.subject")}</div>
            <div>{t("grants.table.target")}</div>
            <div className="md:text-right">{t("grants.table.revoke")}</div>
          </div>
          <div className="divide-y divide-border">
            {visible.map((grant) => (
              <GrantRow
                key={grant.grant_id}
                grant={grant}
                user={usersBySub.get(grant.principal_id)}
                connectionName={
                  connectionNames.get(grant.connection_id) ?? grant.connection_id
                }
                revoking={revoking === grant.grant_id}
                onRevoke={() => revoke(grant)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function GrantRow({
  grant,
  user,
  connectionName,
  revoking,
  onRevoke,
}: {
  grant: AccessGrant;
  user?: CognitoUser;
  connectionName: string;
  revoking: boolean;
  onRevoke: () => void;
}) {
  const locale = useLocale();
  const t = useTranslations("authorization");
  const subjectPresentation = grantSubjectPresentation(grant, user);
  const subject = subjectText(t, subjectPresentation);
  // ⚠️ 이 화면은 자산 인벤토리를 «부르지 않아요». 기본값(`observed: false`)을 쓰면 모든 행이
  // 「아직 읽지 못해서」라는 진행 중 문구를 영구히 달아요 — 기다리면 나온다고 읽혀요.
  const targetPresentation = grantTargetPresentation(grant, ASSET_NAMES_NOT_REQUESTED);
  const target = targetText(t, grant, targetPresentation);
  const revokable = grantRevokeAvailability(grant);
  const status = effectiveGrantStatus(grant);
  const reasonId = `grant-revoke-reason-${grant.grant_id}`;

  return (
    <div className="grid min-w-0 gap-3 px-4 py-4 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.2fr)_4rem]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="break-words text-sm font-semibold"
            title={subjectPresentation.title}
          >
            {subject.label}
          </span>
          <StatusBadge status={status} />
        </div>
        {subject.detail && (
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {subject.detail}
          </p>
        )}
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {targetPresentation.kind === "legacy" ? (
            <Badge variant="outline" className="max-w-full break-all text-amber-700">
              {target.label}
            </Badge>
          ) : (
            <span
              className="break-all font-mono text-xs"
              title={targetPresentation.title}
            >
              {target.label}
            </span>
          )}
        </div>
        {target.note && (
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {target.note}
          </p>
        )}
        {/* 옛 행이 실제로 들고 있는 값 — 감사용으로 남겨요. 현행 행은 이 둘이 비어 있어요. */}
        {targetPresentation.kind === "legacy" && (
          <div className="mt-1.5">
            {connectionName && (
              <p className="break-all text-xs text-muted-foreground">
                {t("grants.legacyGroupPrefix", { name: connectionName })}
              </p>
            )}
            {grant.capabilities.length > 0 && (
              <div className="mt-1">
                <TagList items={grant.capabilities} />
              </div>
            )}
          </div>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {grant.expires_at
            ? t("grants.expiresAt", { when: formatEpoch(locale, grant.expires_at) })
            : t("grants.noExpiry")}
        </p>
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1 md:items-end">
        {grant.status === "ACTIVE" ? (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={onRevoke}
              disabled={revoking || !revokable.enabled}
              aria-describedby={revokable.enabled ? undefined : reasonId}
              className="text-red-600"
            >
              {revoking ? t("grants.revoke.busy") : t("grants.revoke.confirmLabel")}
            </Button>
            {!revokable.enabled && (
              <p
                id={reasonId}
                className="max-w-[16rem] text-xs leading-relaxed text-muted-foreground md:text-right"
              >
                {t("grants.revoke.legacyBlocked")}
              </p>
            )}
          </>
        ) : (
          <span className="text-xs text-muted-foreground">v{grant.version}</span>
        )}
      </div>
    </div>
  );
}
