"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations, useLocale } from "next-intl";
import useSWR from "swr";
import { getManualReviewList, type ReviewAsset } from "@/lib/api/manualReview";
import { ADMIN_QUEUE } from "@/lib/adminNav";
import { registryStatusBadgeClass } from "@/lib/governance";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/ui";
import { ownerLabel } from "@/lib/principalLabel";

type SortKey = "name" | "status" | "registered_at";
type SortState = { key: SortKey; dir: "asc" | "desc" };
const STATUS_ORDER: Record<string, number> = {DRAFT:0,PENDING_APPROVAL:1,APPROVED:2,REJECTED:3,DEPRECATED:4};
function sortValue(item: ReviewAsset, key: SortKey): string | number {
  if (key === "name") return item.name.toLowerCase();
  if (key === "status") return STATUS_ORDER[item.status] ?? 99;
  return item.registered_at ?? "";
}

export function QueueClient({inventory=false}: {inventory?: boolean}) {
  const t=useTranslations("adminQueue");
  const tm=useTranslations("admin.minimal");
  const locale=useLocale();
  const {data,error,isLoading,isValidating,mutate}=useSWR("manual-review-list",getManualReviewList,
    {shouldRetryOnError:false,revalidateOnFocus:false});
  const [q,setQ]=useState("");
  const [status,setStatus]=useState("");
  const [sort,setSort]=useState<SortState>({key:"registered_at",dir:"desc"});
  const items=useMemo(()=>data?.items ?? [],[data]);
  const filtered=useMemo(()=>items.filter(item=>(!status || item.status===status)
    && item.name.toLowerCase().includes(q.trim().toLowerCase())),[items,q,status]);
  const sorted=useMemo(()=>[...filtered].sort((a,b)=>{
    const av=sortValue(a,sort.key),bv=sortValue(b,sort.key);
    const cmp=av<bv?-1:av>bv?1:0;
    return sort.dir==="asc"?cmp:-cmp;
  }),[filtered,sort]);
  const pending=items.filter(item=>item.status==="PENDING_APPROVAL").length;
  const toggleSort=(key:SortKey)=>setSort(current=>({key,dir:current.key===key && current.dir==="asc"?"desc":"asc"}));
  return <div>
    <div className="mb-5"><h1 className="text-2xl font-bold tracking-tight">{inventory?tm("inventory"):t("queue.title")}</h1></div>
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <FilterSelect label={t("queue.column.status")} value={status} onChange={setStatus}
        options={[["",t("queue.filter.all")],...Object.keys(STATUS_ORDER).map(code=>[code,t(`registryStatus.${code}`)] as [string,string])]} />
      <div className="ml-auto w-56"><Input aria-label={t("queue.searchPlaceholder")} placeholder={t("queue.searchPlaceholder")} value={q} onChange={e=>setQ(e.target.value)} /></div>
      <Button variant="outline" size="sm" disabled={isValidating} onClick={()=>void mutate()}>{tm("refresh")}</Button>
    </div>
    {data?.possibly_truncated && <p role="status" className="mb-3 text-sm text-amber-700">{tm("truncated")}</p>}
    {isLoading?<TableSkeleton />:error?<Card role="alert" className="p-6 text-sm text-red-700">{t("queue.loadError")}</Card>
      :filtered.length===0?<Card className="p-12 text-center text-muted-foreground">{items.length===0?t("queue.emptyAll"):t("queue.emptyFiltered")}</Card>
      :<div>
        <div className="mb-2 text-right text-sm text-muted-foreground">{t("queue.counts",{total:items.length,pending})}</div>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead><tr className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
              <SortTh label={t("queue.column.asset")} col="name" sort={sort} onSort={toggleSort}/>
              <Th>{t("queue.column.type")}</Th><SortTh label={t("queue.column.status")} col="status" sort={sort} onSort={toggleSort}/>
              <Th>{t("review.meta.version")}</Th><SortTh label={t("queue.column.registeredAt")} col="registered_at" sort={sort} onSort={toggleSort}/>
            </tr></thead>
            <tbody>{sorted.map(item=><tr key={item.record_id} className="border-b border-border last:border-0 hover:bg-accent/40">
              <Td><Link href={`${ADMIN_QUEUE}/${encodeURIComponent(item.record_id)}`} className="font-semibold text-blue-700 hover:underline">{item.name}</Link>
                <div data-testid="queue-owner" className="text-[11px] text-muted-foreground">{t("review.meta.owner")}: {ownerLabel(item, locale).primary || t("queue.ownerUnknown")}</div></Td>
              <Td className="text-muted-foreground">{item.descriptor_type}</Td>
              <Td><Badge variant="type" className={registryStatusBadgeClass(item.status)}>{item.status in STATUS_ORDER?t(`registryStatus.${item.status}`):item.status}</Badge></Td>
              <Td className="text-muted-foreground">{item.version}</Td>
              <Td className="whitespace-nowrap text-[12px] text-muted-foreground">{fmtDateOnly(locale,item.registered_at ?? "")}</Td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>}
  </div>;
}

function FilterSelect({
  label, value, onChange, options,
}: {
  label: string; value: string; onChange: (v: string) => void; options: [string, string][];
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">{label}</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </div>
  );
}

// 등록/갱신일자 표시 — KST 기준 날짜만(YYYY-MM-DD, 시각 제외). 값 없으면 —.
// 표준 ISO 타임스탬프면 KST 날짜를 표시하고, 혹시 파싱 안 되는 값이 와도
// 앞 날짜(YYYY-MM-DD)만이라도 보여주는 방어적 폴백을 둬요.
// 시각 «표기» 는 로케일을 따라가요 — `ko-KR` 로 고정하면 영어 화면에 「오전」이 새요.
// 타임존은 계속 `Asia/Seoul` 이에요(감사 추적이 저장소 전체에서 KST 기준).
function fmtDateOnly(locale: string, iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!isNaN(d.getTime())) {
    return new Intl.DateTimeFormat(locale, {
      timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(d).replace(/\. /g, "-").replace(/\.$/, "");
  }
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})/);   // 파싱 불가 → 날짜 부분만
  return m ? m[1] : "—";
}

function Th({ children, className }: { children: React.ReactNode; className?: string }) {
  return <th className={cn("px-4 py-2.5 font-medium", className)}>{children}</th>;
}

// 클릭 정렬 가능한 헤더 셀 — 정렬 중인 열에 방향 화살표(↑/↓)를 붙여요.
function SortTh({
  label, col, sort, onSort, className,
}: {
  label: string; col: SortKey; sort: SortState; onSort: (k: SortKey) => void; className?: string;
}) {
  const active = sort.key === col;
  return (
    <th aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={cn("px-4 py-2.5 font-medium", className)}>
      <button
        type="button"
        onClick={() => onSort(col)}
        className={cn(
          "inline-flex items-center gap-1 hover:text-foreground",
          active && "text-foreground",
        )}
      >
        {label}
        <span className="text-[10px]">{active ? (sort.dir === "asc" ? "↑" : "↓") : ""}</span>
      </button>
    </th>
  );
}
function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={cn("px-4 py-3 align-middle", className)}>{children}</td>;
}
function TableSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="h-14 animate-pulse rounded-lg bg-muted/50" />
      ))}
    </div>
  );
}
