import { JSON_HEADERS, request } from "./client";
export type ReviewAsset = {
  record_id: string; name: string; descriptor_type: string; version: string;
  status: string; owner_user: string; owner_team: string; description: string;
  updated_at?: string; registered_at?: string;
  owner_name?: string; owner_email?: string; owner_label_reason?: string | null;
};
export type ReviewList = { items: ReviewAsset[]; possibly_truncated: boolean };
export type OverlapReview = {
 state: "not_reviewed" | "reviewing" | "reviewed" | "failed"; count: number;
 band: "high" | "medium" | "low" | null; error?: string; compared?: number; reviewed_at?: string;
 candidates: {record_id:string;name:string;band:"high"|"medium"|"low";asset_type:string;version:string;score:number;reasons:string[]}[];
};
export type ReviewDetail = {asset:ReviewAsset;overlap:OverlapReview;decisions:{ts:string;principal:string;decision:string;reason:string}[]};
export const getReviewPermissions=()=>request<{roles:string[];can:{review:boolean}}>("/api/governance/me");
export const runOverlapReview=(id:string)=>request<OverlapReview>(`/api/governance/queue/${encodeURIComponent(id)}/overlap-review`,{method:"POST"});
export const getManualReviewList = () => request<ReviewList>("/api/governance/queue");
export const getManualReview = (id: string) => request<ReviewDetail>(`/api/governance/queue/${encodeURIComponent(id)}`);
export const decideManualReview = (id: string, decision: "approve" | "reject", reason: string) =>
  request(`/api/governance/queue/${encodeURIComponent(id)}/${decision}`, {
    method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ reason }),
  });
