"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import useSWR from "swr";
import {
  getInstallInstruction,
  detectOs,
  type AssetCard,
  type InstallInstruction,
  type SearchResult,
  type DescriptorType,
} from "@/lib/api";
import { ASSET_TYPE_META, SECTION_ORDER, TYPE_FILTER_OPTIONS } from "@/lib/assetTypes";
import { CatalogSection } from "@/components/CatalogSection";
import { TopDownloads } from "@/components/catalog/TopDownloads";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";

export function CatalogGrid() {
  const t = useTranslations("catalog");
  const params = useSearchParams();
  const q = params.get("q")?.trim() ?? "";

  const [typeFilter, setTypeFilter] = useState("");
  const [install, setInstall] = useState<InstallInstruction | null>(null);
  const [copied, setCopied] = useState(false);
  const { success, error: toastError } = useToast();

  // 검색 모드: q가 있으면 /api/search를 SWR로. (검색은 랭킹순 단일 리스트)
  const searchParams = new URLSearchParams();
  if (q) searchParams.set("q", q);
  if (typeFilter) searchParams.set("type", typeFilter);
  const searchUrl = `/api/search?${searchParams.toString()}`;
  const { data: searchResults, isLoading: searchLoading } = useSWR<SearchResult[]>(
    q ? ["/api/search", q, typeFilter] : null,
    () => fetch("/api/backend" + searchUrl).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }),
  );

  async function openInstall(asset: AssetCard | SearchResult) {
    try {
      const ins = await getInstallInstruction(asset.record_id, { tool: "claude", os: detectOs() });
      setInstall(ins);
      setCopied(false);
    } catch {
      // 예전엔 조용히 넘겼는데, 버튼이 죽은 것처럼 보여서 알림을 띄워요.
      toastError(t("install.loadFailed"), t("install.loadFailedFromDetail"));
    }
  }

  async function copyInstall() {
    if (install?.command) {
      try {
        await navigator.clipboard.writeText(install.command);
      } catch {
        // 권한 거부·비보안 컨텍스트 — 조용히 실패하면 버튼이 죽은 것처럼 보여요.
        toastError(
          t("copy.installCommand.failure"),
          t("copy.failureDetail"),
        );
        return;
      }
      success(t("copy.installCommand.success"));
      setCopied(true);
    }
  }

  const sections = typeFilter
    ? SECTION_ORDER.filter((s) => s.type === typeFilter)
    : SECTION_ORDER;

  return (
    <div>
      <div className="mb-6">
        <div className="mb-1 text-xs text-muted-foreground">
          {t.rich("browse.breadcrumb", {
            current: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
          })}
        </div>
        <h1 className="text-2xl font-bold tracking-tight">
          {q ? t("browse.searchTitle", { query: q }) : t("browse.title")}
        </h1>
        <p className="mt-1 text-muted-foreground">
          {t("browse.subtitle")}
        </p>
      </div>

      <div className="mb-8 flex items-center gap-3">
        <span className="text-sm text-muted-foreground">{t("browse.typeFilterLabel")}</span>
        <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">{t("browse.typeFilterAll")}</option>
          {TYPE_FILTER_OPTIONS.map((t) => (
            <option key={t} value={t}>{ASSET_TYPE_META[t]?.label || t}</option>
          ))}
        </Select>
      </div>

      {q ? (
        // 검색 결과 — 단일 리스트(랭킹순)
        searchLoading ? (
          <div className="py-16 text-center text-muted-foreground">{t("loading")}</div>
        ) : !searchResults || searchResults.length === 0 ? (
          <div className="py-16 text-center text-muted-foreground">
            {t("browse.noResults")}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {searchResults.map((asset) => {
              const meta = ASSET_TYPE_META[asset.descriptor_type as DescriptorType];
              return (
                <a key={asset.record_id} href={`/catalog/assets/${asset.record_id}`} className="group block">
                  <Card className="flex h-full flex-col transition-all group-hover:border-slate-300 group-hover:shadow-md">
                    <div className="flex flex-1 flex-col p-5">
                      <div className="mb-3 flex items-center justify-between">
                        {meta && <Badge variant="type" className={meta.pill}>{meta.label}</Badge>}
                        <span className="text-xs text-muted-foreground">v{asset.version}</span>
                      </div>
                      <h3 className="mb-1 font-semibold text-card-foreground">{asset.name}</h3>
                      <p className="mb-3 line-clamp-2 text-sm text-muted-foreground">
                        {asset.description?.trim() || t("noDescription")}
                      </p>
                    </div>
                  </Card>
                </a>
              );
            })}
          </div>
        )
      ) : (
        // 둘러보기 — 타입별 섹션 페이징
        <>
          <TopDownloads />
          <div className="space-y-10">
            {sections.map((section) => (
              <CatalogSection
                key={section.type}
                type={section.type as DescriptorType}
                label={section.label}
                onInstall={openInstall}
              />
            ))}
          </div>
        </>
      )}

      <Modal
        open={Boolean(install)}
        size="lg"
        title={t("install.modalTitle")}
        description={install?.note}
        onClose={() => setInstall(null)}
        footer={
          <>
            {install?.command && (
              <Button size="md" onClick={copyInstall}>
                {copied ? t("install.copied") : t("install.copy")}
              </Button>
            )}
            <Button variant="outline" size="md" onClick={() => setInstall(null)}>
              {t("install.close")}
            </Button>
          </>
        }
      >
        {install?.command ? (
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
            {install.command}
          </pre>
        ) : (
          <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-700">
            {t("install.pending")}
          </div>
        )}
      </Modal>
    </div>
  );
}
