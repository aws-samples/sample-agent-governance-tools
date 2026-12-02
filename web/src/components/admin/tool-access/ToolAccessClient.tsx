"use client";

// 도구별 «호출 주체» 관리 — /admin/tool-access (IA-113, ADR-0099 결정 7).
//
// 이 화면은 ⑦층(그룹·사용자가 이 도구를 부를 자격)과 ④축(이 도구를 승인받은 Agent)을 한
// 화면에서 도구 기준으로 관리해요. `/admin/tool-authorization` 은 ④ 신청 승인 화면이라 축이
// 달라요.
//
// 구조:
//  - 왼쪽: MCP·도구 검색 + 선택. 첫 진입은 불변 registered_at 최신 MCP(동률 ID), 딥링크 우선.
//    등록일 미관측이면 중립 표시 + 결정적 임시 선택.
//  - 오른쪽: 그룹 / 사용자 / Agent 3탭. 같은 검색·체크·chips·다중 부여 UX.
//  - 하단: 탭별 8행 목록 · 필터 total · 기존 정렬 · 공통 회수 팝업.
//
// 판정·문구·검색·정렬·페이지네이션은 전부 `lib/toolAccess.ts` 예요 — 테스트 러너가 `.tsx` 를
// 못 돌려서, 이 파일은 그리기만 해요.

import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import useSWR from "swr";
import { useLocale, useTranslations } from "next-intl";
import {
  TOOL_DRIFT_SWR_KEY,
  listMcpToolDrift,
  type AssetToolDrift,
  type ToolDriftEntry,
} from "@/lib/api";
import {
  anyRegisteredAtObserved,
  filterDriftAssets,
  filterToolEntries,
  resolveSelectedAssetId,
  resolveSelectedToolName,
  toolLabel,
  TOOL_ACCESS_TABS,
  type ToolAccessTab,
} from "@/lib/toolAccess";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { HelpPopover } from "@/components/ui/help-popover";
import {
  EmptyState,
  InlineError,
  LoadError,
  LoadingRows,
  PageHeading,
} from "@/components/admin/access/shared";
import { cn } from "@/lib/ui";
import { ToolGroupUserPanel } from "./ToolGroupUserPanel";
import { ToolAgentPanel } from "./ToolAgentPanel";
import { AccessLoadingProgress } from "@/components/admin/access/AccessLoadingProgress";

export function ToolAccessClient() {
  const t = useTranslations("authorization");
  const locale = useLocale();
  const { data, error, isLoading, isValidating } = useSWR(TOOL_DRIFT_SWR_KEY, listMcpToolDrift);
  const [locked, setLocked] = useState(false);
  const [lockedSelection, setLockedSelection] = useState<{
    asset: AssetToolDrift; tool: ToolDriftEntry;
  } | null>(null);
  const selectionLock = useRef(false);

  const assets = useMemo(() => data?.assets ?? [], [data?.assets]);

  // 딥링크(`?asset=&tool=`) — 초기값으로만 읽어요. 이후 선택은 사람의 조작이에요.
  const params = useSearchParams();
  const linkedAssetId = params.get("asset") ?? "";
  const linkedToolName = params.get("tool") ?? "";

  const [assetQuery, setAssetQuery] = useState("");
  // 사용자가 자산을 명시적으로 고르면 그 값이 우선. 비어 있으면 초기 선택 규칙을 따라요.
  const [pickedAssetId, setPickedAssetId] = useState("");
  const [pickedToolName, setPickedToolName] = useState("");
  const [toolTouched, setToolTouched] = useState(false);

  const registeredAtObserved = anyRegisteredAtObserved(assets);
  const { assetId: resolvedAssetId, linkedMissing } = resolveSelectedAssetId(
    assets,
    linkedAssetId,
  );
  const activeAssetId = pickedAssetId || resolvedAssetId;
  // A background catalog update must not unmount a pending mutation or its cancel dialog.
  const asset = lockedSelection?.asset ?? assets.find((item) => item.record_id === activeAssetId) ?? assets[0];
  const selectedAssetId = asset?.record_id ?? "";

  const tools = useMemo(
    () =>
      [...(asset?.tools ?? [])].sort((a, b) =>
        a.tool_name.localeCompare(b.tool_name, locale),
      ),
    [asset?.tools, locale],
  );

  // 도구는 사용자가 건드리기 전까지 딥링크(`?tool=`)를 따라요.
  const resolvedToolName = resolveSelectedToolName(tools, linkedToolName);
  const activeToolName = toolTouched ? pickedToolName : resolvedToolName || pickedToolName;
  const selectedTool = lockedSelection?.tool ?? tools.find((tool) => tool.tool_name === activeToolName);

  const visibleAssets = useMemo(
    () => filterDriftAssets(assets, assetQuery),
    [assets, assetQuery],
  );
  const visibleTools = useMemo(
    () => filterToolEntries(tools, assetQuery, asset),
    [tools, assetQuery, asset],
  );

  function selectAsset(id: string) {
    if (selectionLock.current) return;
    setPickedAssetId(id);
    setPickedToolName("");
    setToolTouched(true);
  }
  function selectTool(name: string) {
    if (selectionLock.current) return;
    setPickedToolName(name);
    setToolTouched(true);
  }

  return (
    <div className="min-w-0">
      <PageHeading
        title={t("toolAccess.page.title")}
        description={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {t("toolAccess.page.description")}
            <HelpPopover label={t("toolAccess.page.helpLabel")}>
              <p>
                {t.rich("toolAccess.page.help1", {
                  strong: (chunks) => <strong>{chunks}</strong>,
                })}
              </p>
              <p className="mt-2">{t("toolAccess.page.help2")}</p>
            </HelpPopover>
          </span>
        }
      />
      {(isLoading || isValidating) && <AccessLoadingProgress label={t("toolAccess.toolsLoading")} />}
      {error && <div className="mb-4"><LoadError message={t("toolAccess.toolsLoadError")} /></div>}

      {isLoading && !data ? (
        <LoadingRows label={t("toolAccess.toolsLoading")} />
      ) : !data ? null : assets.length === 0 && !lockedSelection ? (
        <EmptyState
          title={t("toolAccess.noAssets.title")}
          description={t("toolAccess.noAssets.description")}
        />
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
          {linkedMissing && (
            <div className="lg:col-span-2">
              <InlineError message={t("toolAccess.linkedAssetMissing")} />
            </div>
          )}
          {!registeredAtObserved && (
            <div className="lg:col-span-2">
              <p
                role="status"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800"
              >
                {t("toolAccess.redesign.registeredAtUnobserved")}
              </p>
            </div>
          )}

          <ToolSelector
            disabled={locked}
            assets={visibleAssets}
            allAssets={assets}
            tools={visibleTools}
            query={assetQuery}
            onQuery={(value) => { if (!selectionLock.current) setAssetQuery(value); }}
            selectedAssetId={selectedAssetId}
            selectedToolName={selectedTool?.tool_name ?? ""}
            onSelectAsset={selectAsset}
            onSelectTool={selectTool}
          />

          {!selectedTool ? (
            <section className="min-w-0 rounded-lg border border-border p-4">
              <h2 className="mb-3 text-sm font-semibold">
                {t("toolAccess.redesign.mcpSectionTitle")}
              </h2>
              <EmptyState
                title={t("toolAccess.pickTool.title")}
                description={t("toolAccess.pickTool.description")}
              />
            </section>
          ) : (
            <ToolPanels
              key={`${selectedAssetId}::${selectedTool.tool_name}`}
              assetId={selectedAssetId}
              assetName={asset?.asset_name ?? ""}
              tool={selectedTool}
              targetMode={asset?.target_mode}
              unavailable={Boolean(error)}
              onLock={(value) => {
                selectionLock.current = value;
                setLocked(value);
                setLockedSelection(value && asset ? { asset, tool: selectedTool } : null);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ToolSelector({
  disabled,
  assets,
  allAssets,
  tools,
  query,
  onQuery,
  selectedAssetId,
  selectedToolName,
  onSelectAsset,
  onSelectTool,
}: {
  disabled: boolean;
  assets: AssetToolDrift[];
  allAssets: AssetToolDrift[];
  tools: ToolDriftEntry[];
  query: string;
  onQuery: (value: string) => void;
  selectedAssetId: string;
  selectedToolName: string;
  onSelectAsset: (id: string) => void;
  onSelectTool: (name: string) => void;
}) {
  const t = useTranslations("authorization");
  const selectedAssetVisible = assets.some((a) => a.record_id === selectedAssetId);
  return (
    <aside className="space-y-3 rounded-lg border border-border p-3">
      <h2 className="text-sm font-semibold">{t("toolAccess.redesign.mcpSectionTitle")}</h2>
      <div>
        <label htmlFor="tool-access-search" className="sr-only">
          {t("toolAccess.redesign.mcpSearchLabel")}
        </label>
        <Input
          id="tool-access-search"
          disabled={disabled}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder={t("toolAccess.redesign.mcpSearchPlaceholder")}
        />
      </div>

      {assets.length === 0 ? (
        <p className="text-[11.5px] text-muted-foreground">
          {t("toolAccess.redesign.searchNoResults")}
        </p>
      ) : (
        <div className="max-h-[240px] divide-y divide-border overflow-auto rounded-md border border-border">
          {assets.map((item) => (
            <button
              key={item.record_id}
              type="button"
              disabled={disabled}
              onClick={() => onSelectAsset(item.record_id)}
              className={cn(
                "flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent",
                item.record_id === selectedAssetId && "bg-accent",
              )}
            >
              <span className="min-w-0 truncate text-[12px] font-medium">{item.asset_name}</span>
              <Badge variant="outline" className="shrink-0">
                {item.tools.length}
              </Badge>
            </button>
          ))}
        </div>
      )}

      <div className="text-[12px] font-medium">{t("toolAccess.toolListLabel")}</div>
      {!selectedAssetVisible ? (
        <p className="text-[11.5px] text-muted-foreground">
          {t("toolAccess.redesign.searchNoResults")}
        </p>
      ) : tools.length === 0 ? (
        <p className="text-[11.5px] text-muted-foreground">
          {allAssets.length === 0
            ? t("toolAccess.noToolsInLedger")
            : t("toolAccess.redesign.searchNoResults")}
        </p>
      ) : (
        <div className="max-h-[300px] divide-y divide-border overflow-auto rounded-md border border-border">
          {tools.map((tool) => (
            <button
              key={tool.tool_name}
              type="button"
              disabled={disabled}
              onClick={() => onSelectTool(tool.tool_name)}
              className={cn(
                "flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent",
                tool.tool_name === selectedToolName && "bg-accent",
              )}
            >
              <span className="min-w-0 truncate font-mono text-[12px]">{tool.tool_name}</span>
              {tool.state === "MISSING" && (
                <Badge variant="type" className="shrink-0 bg-amber-100 text-amber-800">
                  {t("toolAccess.missingUpstream")}
                </Badge>
              )}
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

function ToolPanels({
  assetId,
  assetName,
  tool,
  targetMode,
  unavailable,
  onLock,
}: {
  assetId: string;
  assetName: string;
  tool: ToolDriftEntry;
  targetMode?: AssetToolDrift["target_mode"];
  unavailable: boolean;
  onLock: (value: boolean) => void;
}) {
  const t = useTranslations("authorization");
  const operationId = tool.tool_name;
  const label = toolLabel(assetName, operationId);
  const [tab, setTab] = useState<ToolAccessTab>("group");
  // 탭 사이에서 busy 를 공유해 이동 중 조작을 막아요.
  const [busy, setBusy] = useState(false);
  const mutationLock = useRef(false);
  const beginMutation = () => {
    if (mutationLock.current || unavailable) return false;
    mutationLock.current = true;
    setBusy(true);
    onLock(true);
    return true;
  };
  const endMutation = () => {
    mutationLock.current = false;
    setBusy(false);
    onLock(false);
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="rounded-lg border border-border px-3 py-2.5">
        <div className="font-mono text-[13px] font-semibold">{operationId}</div>
        <div className="text-[11.5px] text-muted-foreground">
          {assetName || assetId}
          {targetMode
            ? ` · ${
                targetMode === "deployed"
                  ? t("toolAccess.targetMode.deployed")
                  : t("toolAccess.targetMode.connected")
              }`
            : ""}
        </div>
      </div>

      <div role="tablist" aria-label={t("toolAccess.history.title")} className="flex gap-1 border-b border-border">
        {TOOL_ACCESS_TABS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            disabled={busy}
            onClick={() => { if (!busy) setTab(value); }}
            className={cn(
              "border-b-2 px-3 py-2 text-sm font-semibold disabled:opacity-50",
              tab === value
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`toolAccess.redesign.tabs.${value}`)}
          </button>
        ))}
      </div>

      {tab === "agent" ? (
        <ToolAgentPanel
          assetId={assetId}
          operationId={operationId}
          tool={label}
          busy={busy}
          unavailable={unavailable}
          beginMutation={beginMutation}
          endMutation={endMutation}
        />
      ) : (
        <ToolGroupUserPanel
          key={tab}
          mode={tab}
          assetId={assetId}
          assetName={assetName}
          operationId={operationId}
          tool={label}
          targetMode={targetMode}
          busy={busy}
          unavailable={unavailable}
          beginMutation={beginMutation}
          endMutation={endMutation}
        />
      )}
    </div>
  );
}
