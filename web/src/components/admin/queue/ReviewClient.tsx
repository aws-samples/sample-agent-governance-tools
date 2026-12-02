"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import useSWR from "swr";
import { ApiError, getAsset, getCognitoUser, type AssetDetail } from "@/lib/api";
import { getManualReview, decideManualReview, getReviewPermissions, runOverlapReview, type OverlapReview } from "@/lib/api/manualReview";
import { ADMIN_QUEUE } from "@/lib/adminNav";
import { registryStatusBadgeClass } from "@/lib/governance";
import { Icon } from "@/components/ui/icon";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/ui";
import { overlapPresentation, TONE_CLASSES, type TrustTone } from "@/lib/trust";
import { RedeployAssetAction } from "@/components/catalog/RedeployAssetAction";
import { getAuthSession } from "@/lib/auth-client";
import { isEmailOwnerId, ownerPresentation } from "@/lib/assetDetailPresentation";
import { ResponsibilityEditor } from "./ResponsibilityEditor";
import { useToast } from "@/components/ui/toast";

type Translate = (key:string,values?:Record<string,string|number>)=>string;
const REGISTRY_STATUS_CODES=["DRAFT","PENDING_APPROVAL","APPROVED","REJECTED","DEPRECATED"] as const;
function labelOrCode(t:Translate,prefix:string,codes:readonly string[],code:string) {
 return codes.includes(code)?t(`${prefix}.${code}`):code;
}

export function ReviewClient({recordId}:{recordId:string}) {
 const t=useTranslations("adminQueue");
 const tm=useTranslations("admin.minimal");
 const router=useRouter();
 const toast=useToast();
 const {data,error,mutate,isValidating}=useSWR(["manual-review",recordId],()=>getManualReview(recordId),{shouldRetryOnError:false,revalidateOnFocus:false});
 const {data:permissions}=useSWR("gov/me",getReviewPermissions);
 const {data:asset,error:assetError}=useSWR(["/api/assets",recordId],()=>getAsset(recordId),{keepPreviousData:false});
 const {data:session,error:sessionError}=useSWR("/api/auth/session",()=>getAuthSession());
 const [reason,setReason]=useState("");
 const [busy,setBusy]=useState(false);
 const [failure,setFailure]=useState(false);
 const [message,setMessage]=useState("");
 const lock=useRef(false);
 const returnTimer=useRef<ReturnType<typeof setTimeout> | null>(null);
 useEffect(()=>()=>{if(returnTimer.current)clearTimeout(returnTimer.current);},[recordId]);
 const canReview=permissions?.can.review===true;
 async function refresh() {
  try {await mutate(undefined,{revalidate:true,throwOnError:true});setFailure(false);setMessage("");}
  catch {setFailure(true);}
 }
 async function decide(kind:"approve"|"reject") {
  if(lock.current || failure || !canReview || !data || (kind==="reject" && !reason.trim()))return;
  lock.current=true;setBusy(true);setMessage("");
  if(returnTimer.current)clearTimeout(returnTimer.current);
  try {
   await decideManualReview(recordId,kind,reason.trim());
   await mutate(undefined,{revalidate:true,throwOnError:true});
   toast.success(t(kind==="approve"?"review.decide.approvedToast":"review.decide.rejectedToast"),data.asset.name);
   returnTimer.current=setTimeout(()=>router.push(ADMIN_QUEUE),900);
  } catch(e) {
   setFailure(true);setMessage(e instanceof ApiError?e.message:t("review.decide.failed"));
   toast.error(t("review.decide.failedToast"));
  } finally {lock.current=false;setBusy(false);}
 }
 return <div>
  <Link href={ADMIN_QUEUE} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"><Icon name="back" size={14}/>{t("review.back")}</Link>
  <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
   <h1 className="text-2xl font-bold tracking-tight">{t("review.title")} <span className="text-xl text-muted-foreground">{data?.asset.name || recordId}</span></h1>
   <div className="flex flex-wrap items-center gap-2">
    <RedeployAssetAction key={recordId} recordId={recordId} asset={!error && !assetError?asset:undefined} session={!sessionError?session:undefined} onStarted={()=>void mutate()}/>
    <Button variant="outline" size="sm" disabled={busy || isValidating} onClick={()=>void refresh()}>{tm("refresh")}</Button>
   </div>
  </div>
  {error?<Card role="alert" className="p-6 text-sm text-red-700">{tm("error")}</Card>:!data?<div role="status" className="h-40 animate-pulse rounded-xl bg-muted/50" aria-label={t("page.loading")}/>:<div className="space-y-5">
   <AssetMetaCard recordId={recordId} asset={{...data.asset,endpoint:asset?.endpoint ?? null,tags:asset?.tags ?? []}}/>
   <ResponsibilityEditor recordId={recordId} canManage={permissions?.roles.includes("admin")===true} onChanged={()=>mutate()}/>
   <OverlapReviewCard recordId={recordId} overlap={data.overlap} canReview={canReview} onChanged={()=>mutate()}/>
   <Card className="p-5">
    <div className="mb-2 text-sm font-semibold">{t("review.decision.heading")}</div>
    <label className="sr-only" htmlFor="decision-reason">{tm("reason")}</label>
    <textarea id="decision-reason" rows={2} maxLength={4000} value={reason} onChange={e=>setReason(e.target.value)} placeholder={t("review.decision.reasonPlaceholder")}
     className="mb-3 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"/>
    {failure && <div role="alert" className="mb-3 text-sm text-red-600">{message && <p>{message}</p>}<p>{tm("decisionError")}</p></div>}
    <div className="flex justify-end gap-2">
     <Button variant="outline" className="text-red-600" disabled={!canReview || busy || failure || !reason.trim() || data.asset.status==="REJECTED"} onClick={()=>void decide("reject")}>{t("review.decision.reject")}</Button>
     <Button disabled={!canReview || busy || failure || data.asset.status==="APPROVED"} onClick={()=>void decide("approve")}>{t("review.decision.approve")}</Button>
    </div>
    {!canReview && <p className="mt-2 text-right text-[11px] text-muted-foreground">{t("review.decision.needsRole")}</p>}
   </Card>

  </div>}
 </div>;
}

function overlapTone(band: OverlapReview["band"]): TrustTone {
  if (band === "high") return "danger";
  if (band === "medium") return "warning";
  return "neutral";
}

function overlapStatusLabel(t: Translate, overlap: OverlapReview): string {
  if (overlap.state === "not_reviewed") return t("review.overlap.notReviewed");
  if (overlap.state === "reviewing") return t("review.overlap.reviewing");
  if (overlap.state === "failed") return t("review.overlap.failed");
  return overlap.count > 0
    ? t("review.overlap.candidates", { count: overlap.count })
    : t("review.overlap.none");
}

function OverlapReviewCard({
  overlap,
  recordId,
  canReview,
  onChanged,
}: {
  overlap: OverlapReview;
  recordId: string;
  canReview: boolean;
  onChanged: () => void | Promise<unknown>;
}) {
  const t = useTranslations("adminQueue");
  const tCatalog = useTranslations("catalog");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reviewing = running || overlap.state === "reviewing";
  // The shared helper resolves catalog-relative keys; queue copy uses adminQueue.
  const presentation = overlapPresentation(
    {
      overlap_state: overlap.state,
      overlap_count: overlap.count,
      overlap_band: overlap.band,
    },
    tCatalog,
  );
  const statusTone = presentation?.tone ?? "neutral";

  async function review() {
    setRunning(true);
    setError(null);
    try {
      await runOverlapReview(recordId);
      await onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("review.overlap.runError"));
    } finally {
      setRunning(false);
    }
  }

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{t("review.overlap.heading")}</span>
            <Badge
              variant="outline"
              className={cn(TONE_CLASSES[statusTone], reviewing && "animate-pulse")}
            >
              {reviewing ? t("review.overlap.reviewing") : overlapStatusLabel(t, overlap)}
            </Badge>
          </div>
          {overlap.state === "reviewed" && overlap.compared !== undefined && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("review.overlap.compared", { count: overlap.compared })}
            </p>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canReview || reviewing}
          onClick={review}
        >
          {reviewing ? t("review.overlap.reviewingBusy") : t("review.overlap.run")}
        </Button>
      </div>

      {overlap.state === "not_reviewed" && (
        <p className="mt-3 text-sm text-muted-foreground">
          {t("review.overlap.notReviewedHint")}
        </p>
      )}
      {/* `overlap.error` 는 서버가 준 문장이라 카탈로그로 옮기지 않아요. */}
      {overlap.state === "failed" && overlap.error && (
        <p className="mt-3 text-sm text-red-700">{overlap.error}</p>
      )}
      {overlap.state === "reviewed" && overlap.candidates.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">
          {t("review.overlap.emptyCandidates")}
        </p>
      )}
      {overlap.candidates.length > 0 && (
        <div className="mt-4 divide-y divide-border border-y border-border">
          {overlap.candidates.map((candidate) => {
            const tone = overlapTone(candidate.band);
            return (
              <div key={candidate.record_id} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/catalog/assets/${encodeURIComponent(candidate.record_id)}`}
                    className="text-sm font-semibold text-foreground hover:underline"
                  >
                    {candidate.name || candidate.record_id}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {candidate.asset_type || t("review.overlap.unknownType")}
                    {candidate.version ? ` · v${candidate.version}` : ""}
                  </span>
                  <span className="ml-auto text-xs font-medium text-foreground">
                    {t("review.overlap.score", { score: candidate.score })}
                  </span>
                  <Badge
                    variant="outline"
                    className={TONE_CLASSES[tone]}
                  >
                    {t(`review.overlap.band.${candidate.band}`)}
                  </Badge>
                </div>
                <p className="mt-1.5 text-[13px] text-muted-foreground">
                  <span className="font-medium text-foreground">{t("review.overlap.reasonsLabel")}</span>
                  {" · "}
                  {/* 근거 문장은 서버가 만든 값이라 그대로 이어 붙여요. */}
                  {candidate.reasons.length > 0
                    ? candidate.reasons.join(" · ")
                    : t("review.overlap.noReasons")}
                </p>
              </div>
            );
          })}
        </div>
      )}
      {error && (
        <p className="mt-2 text-sm text-red-600" role="alert">
          {error}
        </p>
      )}
      {!canReview && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {t("review.overlap.needsRole")}
        </p>
      )}
    </Card>
  );
}

function AssetMetaCard({ asset, recordId }: {
  asset: Pick<AssetDetail, "name" | "descriptor_type" | "owner_user" | "status" | "version" | "endpoint" | "tags">; recordId: string;
}) {
  const t = useTranslations("adminQueue");
  const ownerIsEmail = isEmailOwnerId(asset.owner_user);
  const { data: ownerUser, error: ownerError, isLoading: ownerLoading } = useSWR(
    asset.owner_user && !ownerIsEmail
      ? ["admin/identity/user", asset.owner_user]
      : null,
    () => getCognitoUser(asset.owner_user),
  );
  const owner = ownerPresentation(
    t,
    asset.owner_user,
    ownerUser
      ? { state: "resolved", user: ownerUser }
      : ownerLoading
        ? { state: "loading" }
        : { state: "unknown" },
  );
  const dtype = asset.descriptor_type || "—";
  return (
    <Card className="p-5">
      <div className="mb-3 text-sm font-semibold">{t("review.meta.heading")}</div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {/* 제목이 자산명만 보여주므로 record_id는 여기서 함께 노출해요(지원·문의 시 식별자). */}
        <AssetNameRow name={asset.name} recordId={recordId} />
        <MetaRow label={t("review.meta.type")} value={dtype} />
        <div>
          <dt className="text-xs text-muted-foreground">{t("review.meta.owner")}</dt>
          <dd className="mt-0.5 break-all text-foreground" title={asset.owner_user}>
            {owner.label}
          </dd>
          <dd className={cn(
            "mt-0.5 text-xs",
            owner.state === "unknown" || ownerError
              ? "text-amber-700"
              : "text-muted-foreground",
          )}>
            {owner.detail}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("review.meta.assetStatus")}</dt>
          <dd className="mt-1">
            <Badge data-testid="asset-status" data-status={asset.status} variant="type" className={registryStatusBadgeClass(asset.status)}>
              {labelOrCode(t, "registryStatus", REGISTRY_STATUS_CODES, asset.status)}
            </Badge>
          </dd>
        </div>
        <MetaRow label={t("review.meta.version")} value={asset.version || "—"} />
        {asset.endpoint && <EndpointRow value={asset.endpoint} />}
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted-foreground">{t("review.meta.tags")}</dt>
          <dd className="mt-1 flex flex-wrap gap-1.5">
            {asset.tags.length === 0 ? (
              <span className="text-sm text-muted-foreground">—</span>
            ) : (
              asset.tags.map((t) => (
                <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                  {t}
                </span>
              ))
            )}
          </dd>
        </div>
      </dl>
    </Card>
  );
}

// 이름 행 — "자산이름 (record_id)". id는 mono·뮤트로 보조 정보임을 드러내요.
// 이름이 없거나 id와 같으면(백엔드 _asset_meta가 조회 실패 시 name=record_id로 폴백)
// id만 한 번 보여줘 "abc (abc)" 중복·빈 괄호를 피해요.
function AssetNameRow({ name, recordId }: { name: string; recordId: string }) {
  const t = useTranslations("adminQueue");
  const showId = !!name && name !== recordId;
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{t("review.meta.name")}</dt>
      <dd className="mt-0.5 break-all text-foreground">
        {name || recordId}
        {showId && (
          <span className="ml-1.5 font-mono text-[13px] text-muted-foreground">({recordId})</span>
        )}
      </dd>
    </div>
  );
}

function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 break-all text-foreground", mono && "font-mono text-[13px]")}>{value}</dd>
    </div>
  );
}

// endpoint 전용 행 — 한 줄로 표시(넘치면 가로 스크롤) + 복사 버튼. sm:col-span-2 로 전체 폭 사용.
// 복사 피드백 상태(useState)를 쓰려고 별도 하위 컴포넌트로 분리했어요(훅 규칙 준수).
function EndpointRow({ value }: { value: string }) {
  const t = useTranslations("adminQueue");
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      // 잠깐 뒤 "복사됨" 표시를 원래대로 되돌려요.
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 클립보드 접근 실패(권한/비보안 컨텍스트) 시 조용히 무시해요.
    }
  }

  return (
    <div className="sm:col-span-2">
      <dt className="text-xs text-muted-foreground">{t("review.meta.endpoint")}</dt>
      <dd className="mt-1 flex items-center gap-2">
        <input
          type="text"
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 whitespace-nowrap overflow-x-auto rounded-lg border border-input bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={copy}
          className="shrink-0"
        >
          {copied ? t("review.meta.copied") : t("review.meta.copy")}
        </Button>
      </dd>
    </div>
  );
}
