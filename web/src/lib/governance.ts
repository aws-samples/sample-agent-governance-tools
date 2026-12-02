// 거버넌스 콘솔 UI 상수 (단일 출처).
// 백엔드 seed.py 의 area 키·라이선스 화이트리스트·실행형태·등급과 1:1 매핑돼요.
// 화면설계 §4-A 의 한글 라벨을 여기서 관리해요 (백엔드는 영문 키만 저장).
//
// ── i18n (2026-09-09) ────────────────────────────────────────────────────────
//
// 이 파일은 순수 모듈이라 `useTranslations`·`getTranslations` 를 부를 수 없어요
// (`src/i18n/AGENTS.md` 규칙 3). 그래서 두 가지를 같이 제공해요.
//
//   ① `labelKey` — `messages/{ko,en}/governance.json` 의 `tool.*` 키. 렌더 지점에서
//      `useTranslations("governance")` 로 풀어요.
//   ② 라벨 함수의 **선택 인자 `t`** — `areaLabel(area, t)` 처럼 넘기면 번역된 문구가,
//      안 넘기면 지금까지와 똑같은 한국어 문구가 나와요.
//
// ⚠️ 아래 `label` 한국어 문구를 «지우지 않은» 이유: 이 파일의 소비자 10개가 전부 다른
// namespace 의 화면이고(admin queue·tools·inventory·dashboard·settings, catalog 자산 상세),
// 지금 병행 작업 중이에요. `label` 을 키로 바꿔 버리면 그 화면들이 아무 에러 없이
// `tool.area.secret` 같은 «키 이름» 을 렌더해요. 그래서 추가만 했어요.
//
// ⚠️ 그동안은 한국어 문구가 이 파일과 ko 카탈로그 두 곳에 있어요. 한쪽만 고치면 화면이
// 로케일에 따라 다른 말을 해요 — 문구를 고칠 때 **반드시 둘 다** 고치세요. 소비자가 모두
// `labelKey`/`t` 로 옮겨간 뒤에 `label` 열을 지우면 이 중복이 사라져요.

/** 라벨 함수에 넘기는 번역기. `useTranslations("governance")` 의 반환값을 그대로 넘겨요. */
export type GovernanceTranslate = (key: string) => string;

/** 라벨 한 칸 — 값(백엔드 키) · 한국어 문구 · 카탈로그 키. */
export type GovernanceOption = {
  /** 백엔드로 오가는 값이에요. **번역 대상 아니에요.** */
  value: string;
  /** ⚠️ 한국어 고정 문구. 새 호출부는 `labelKey` 를 `t()` 로 풀어요. */
  label: string;
  /** `governance` namespace 의 메시지 키. */
  labelKey: string;
};

/** finding 영역 12종 — 백엔드 GovTool.area 키 ↔ 화면설계 §4-A 한글 라벨. */
export const AREA_OPTIONS: GovernanceOption[] = [
  { value: "secret", label: "시크릿 스캔", labelKey: "tool.area.secret" },
  { value: "sast", label: "SAST/악성패턴", labelKey: "tool.area.sast" },
  { value: "mcp_poison", label: "MCP tool poisoning", labelKey: "tool.area.mcp_poison" },
  { value: "sbom_cve", label: "SBOM+CVE", labelKey: "tool.area.sbom_cve" },
  { value: "signing", label: "코드서명", labelKey: "tool.area.signing" },
  { value: "pii", label: "PII 정적스캔", labelKey: "tool.area.pii" },
  { value: "llm_redteam", label: "LLM 레드팀", labelKey: "tool.area.llm_redteam" },
  { value: "license", label: "라이선스 검사", labelKey: "tool.area.license" },
  { value: "iac", label: "IaC 보안", labelKey: "tool.area.iac" },
  { value: "container", label: "컨테이너 스캔", labelKey: "tool.area.container" },
  { value: "dependency", label: "의존성 감사", labelKey: "tool.area.dependency" },
  { value: "custom", label: "커스텀", labelKey: "tool.area.custom" },
];

/** 라이선스 화이트리스트 — 백엔드 models.ALLOWED_LICENSES 와 동일. */
export const ALLOWED_LICENSES = [
  "MIT",
  "Apache-2.0",
  "LGPL-2.1",
  "LGPL-3.0",
  "BSD-3-Clause",
] as const;

/** 실행형태 — 백엔드 GovTool.exec_kind. */
export const EXEC_KIND_OPTIONS: GovernanceOption[] = [
  { value: "offline", label: "오프라인 바이너리", labelKey: "tool.execKind.offline" },
  { value: "cli", label: "CLI", labelKey: "tool.execKind.cli" },
  { value: "service", label: "서비스(REST)", labelKey: "tool.execKind.service" },
];

/** 대상 자산 타입 — 백엔드 GovTool.target_asset_types. */
export const ASSET_TYPE_OPTIONS: GovernanceOption[] = [
  { value: "mcp", label: "MCP", labelKey: "tool.assetType.mcp" },
  { value: "agent", label: "agent", labelKey: "tool.assetType.agent" },
  { value: "skill", label: "skill", labelKey: "tool.assetType.skill" },
];

/** 보안 등급 3종 (최소/표준/강화) — 백엔드 TierCell.tier 키. */
export const TIERS: GovernanceOption[] = [
  { value: "minimal", label: "최소", labelKey: "tool.tier.minimal" },
  { value: "standard", label: "표준", labelKey: "tool.tier.standard" },
  { value: "strong", label: "강화", labelKey: "tool.tier.strong" },
];

/** 등급 셀 enforcement 3종 — 백엔드 TierCell.enforcement. */
export const ENFORCEMENT_OPTIONS: GovernanceOption[] = [
  { value: "off", label: "—", labelKey: "tool.enforcement.off" },
  { value: "warn", label: "경고", labelKey: "tool.enforcement.warn" },
  { value: "required", label: "필수", labelKey: "tool.enforcement.required" },
];

const AREA_LABELS = new Map(AREA_OPTIONS.map((a) => [a.value, a]));
const EXEC_LABELS = new Map(EXEC_KIND_OPTIONS.map((e) => [e.value, e]));
const ASSET_TYPE_LABELS = new Map(ASSET_TYPE_OPTIONS.map((t) => [t.value, t]));

/** 등록된 값이면 `t` 유무에 따라 번역 문구 또는 한국어 문구를, 아니면 원값을 돌려줘요. */
function resolve(
  option: GovernanceOption | undefined,
  fallback: string,
  t?: GovernanceTranslate,
): string {
  if (!option) return fallback;
  return t ? t(option.labelKey) : option.label;
}

/** area 키 → 라벨 (미등록 키는 그대로 노출). */
export function areaLabel(area: string, t?: GovernanceTranslate): string {
  return resolve(AREA_LABELS.get(area), area, t);
}

/** area 키 → 메시지 키 (미등록 키는 `null`). */
export function areaLabelKey(area: string): string | null {
  return AREA_LABELS.get(area)?.labelKey ?? null;
}

/** exec_kind 키 → 라벨. */
export function execKindLabel(kind: string, t?: GovernanceTranslate): string {
  return resolve(EXEC_LABELS.get(kind), kind, t);
}

/** exec_kind 키 → 메시지 키 (미등록 키는 `null`). */
export function execKindLabelKey(kind: string): string | null {
  return EXEC_LABELS.get(kind)?.labelKey ?? null;
}

/** 대상 자산 타입 키 → 라벨 (mcp→MCP 등, 미등록 키는 그대로). */
export function assetTypeLabel(assetType: string, t?: GovernanceTranslate): string {
  return resolve(ASSET_TYPE_LABELS.get(assetType), assetType, t);
}

/** 대상 자산 타입 키 → 메시지 키 (미등록 키는 `null`). */
export function assetTypeLabelKey(assetType: string): string | null {
  return ASSET_TYPE_LABELS.get(assetType)?.labelKey ?? null;
}

/** 라이선스 허용 여부 (프론트 사전 검증 — 서버도 422 로 재검증). */
export function isLicenseAllowed(lic: string): boolean {
  return (ALLOWED_LICENSES as readonly string[]).includes(lic);
}

/**
 * 이름 → slug 미리보기 (공백→하이픈, 소문자, 영숫자·하이픈만).
 * 백엔드 models.slugify 와 동일 규칙 — 등록 전 tool_id 를 미리 보여주려고 재현했어요.
 * (커밋 7f1cf9b 교훈: 공백 이름이 AWS 리소스명에서 깨지는 이슈 방지.)
 */
export function slugifyPreview(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const STATUS_OPTIONS: GovernanceOption[] = [
  { value: "active", label: "활성", labelKey: "tool.status.active" },
  { value: "staged", label: "준비", labelKey: "tool.status.staged" },
];

const STATUS_LABELS = new Map(STATUS_OPTIONS.map((s) => [s.value, s]));

/** status → 라벨. */
export function statusLabel(status: string, t?: GovernanceTranslate): string {
  return resolve(STATUS_LABELS.get(status), status, t);
}

/** status → 메시지 키 (미등록 값은 `null`). */
export function statusLabelKey(status: string): string | null {
  return STATUS_LABELS.get(status)?.labelKey ?? null;
}

const TIER_LABELS = new Map(TIERS.map((t) => [t.value, t]));

/** tier 키 → 라벨 (minimal→최소 등). */
export function tierLabel(tier: string, t?: GovernanceTranslate): string {
  return resolve(TIER_LABELS.get(tier), tier, t);
}

/** tier 키 → 메시지 키 (미등록 값은 `null`). */
export function tierLabelKey(tier: string): string | null {
  return TIER_LABELS.get(tier)?.labelKey ?? null;
}

const ENFORCEMENT_LABELS = new Map(ENFORCEMENT_OPTIONS.map((e) => [e.value, e]));

/** enforcement → 라벨. */
export function enforcementLabel(enf: string, t?: GovernanceTranslate): string {
  return resolve(ENFORCEMENT_LABELS.get(enf), enf, t);
}

/** enforcement → 메시지 키 (미등록 값은 `null`). */
export function enforcementLabelKey(enf: string): string | null {
  return ENFORCEMENT_LABELS.get(enf)?.labelKey ?? null;
}

/** 게이트 단계 상태 4종 → 아이콘·라벨·색상 (화면설계 §3: ○◐✓✗).
 *
 * ⚠️ Record 의 **키**(`pass`·`not_applicable` 등)는 백엔드가 기록하는 상태값이에요.
 * 번역 대상이 아니고, 화면에 보이는 것은 `label`(또는 `labelKey`) 뿐이에요.
 *
 * ⚠️ `not_applicable` 과 `unknown` 은 «통과가 아니다» 를 서로 다른 이유로 말해요 —
 * `not_applicable` 은 검사 대상이 아예 없다(분모에서 빠짐), `unknown` 은 적용 여부를 관측하지
 * 못했다(통과 아님, 자동승인 차단). 두 문구를 합치지 마세요.
 */
export const GATE_STATE_META: Record<
  string,
  { icon: string; label: string; labelKey: string; cls: string }
> = {
  pending: {
    icon: "○",
    label: "대기중",
    labelKey: "tool.gateState.pending",
    cls: "text-muted-foreground",
  },
  running: {
    icon: "◐",
    label: "진행중",
    labelKey: "tool.gateState.running",
    cls: "text-blue-500",
  },
  pass: {
    icon: "✓",
    label: "PASS",
    labelKey: "tool.gateState.pass",
    cls: "text-emerald-600",
  },
  fail: {
    icon: "✗",
    label: "FAIL",
    labelKey: "tool.gateState.fail",
    cls: "text-red-600",
  },
  // 스캔은 됐지만 이 도구는 scan-runner에 없어 실제 검사되지 않음(통과 아님).
  not_run: {
    icon: "⊘",
    label: "미실행",
    labelKey: "tool.gateState.not_run",
    cls: "text-slate-400",
  },
  // 이 자산엔 이 도구의 검사 대상이 아예 없음(소스 없는 자산의 소스 기반 도구). 통과도 실패도 아님.
  not_applicable: {
    icon: "—",
    label: "해당 없음",
    labelKey: "tool.gateState.not_applicable",
    cls: "text-slate-400",
  },
  // 적용 여부를 관측하지 못함. 통과가 아니며 자동승인을 막아요.
  unknown: {
    icon: "?",
    label: "미해석",
    labelKey: "tool.gateState.unknown",
    cls: "text-amber-700",
  },
};

/** 위험도 → 색상 배지 클래스. */
export function riskBadgeClass(risk: string | null): string {
  switch (risk) {
    case "high": return "bg-red-100 text-red-800";
    case "medium": return "bg-amber-100 text-amber-800";
    case "low": return "bg-yellow-100 text-yellow-800";
    case "none": return "bg-emerald-100 text-emerald-700";
    default: return "bg-slate-100 text-slate-500";  // 미스캔(null)
  }
}

// verdict 문구 — 키는 백엔드 값이라 번역 대상이 아니에요.
const VERDICT_LABELS: Record<string, { label: string; labelKey: string }> = {
  none: { label: "미설정", labelKey: "tool.verdict.none" },
  pending: { label: "검토중", labelKey: "tool.verdict.pending" },
  "auto-approve": { label: "자동 APPROVE", labelKey: "tool.verdict.auto-approve" },
  "auto-reject": { label: "자동 REJECT", labelKey: "tool.verdict.auto-reject" },
  // 사람의 최종 결정(effective_verdict) — 스캔 게이트보다 우선 표시.
  approved: { label: "승인", labelKey: "tool.verdict.approved" },
  "approved-override": {
    label: "승인됨 (override)",
    labelKey: "tool.verdict.approved-override",
  },
  rejected: { label: "반려", labelKey: "tool.verdict.rejected" },
  deprecated: { label: "폐기", labelKey: "tool.verdict.deprecated" },
};

/** 아직 스캔되지 않은 자산의 문구 — verdict 값이 아니라 «미관측» 이에요. */
const VERDICT_UNSCANNED = { label: "미스캔", labelKey: "tool.verdict.unscanned" };

/** 진행상태 verdict → 라벨. */
export function verdictLabel(
  verdict: string,
  scanned: boolean,
  t?: GovernanceTranslate,
): string {
  const key = verdictLabelKey(verdict, scanned);
  if (key === null) return verdict;
  if (t) return t(key);
  if (!scanned && verdict === "pending") return VERDICT_UNSCANNED.label;
  return VERDICT_LABELS[verdict].label;
}

/** 진행상태 verdict → 메시지 키 (미등록 값은 `null`). */
export function verdictLabelKey(verdict: string, scanned: boolean): string | null {
  if (!scanned && verdict === "pending") return VERDICT_UNSCANNED.labelKey;
  return VERDICT_LABELS[verdict]?.labelKey ?? null;
}

/** 진행상태 verdict → 텍스트 색상 클래스. 사람 결정/자동 판정을 색으로 구분해요. */
export function verdictClass(verdict: string): string {
  switch (verdict) {
    case "approved":
    case "approved-override": return "text-emerald-700";   // 승인(override 포함)
    case "auto-approve": return "text-blue-600";
    case "rejected": return "text-red-700";
    case "auto-reject": return "text-amber-600";           // 자동 reject(사람 결정 전) — 경고색
    case "deprecated": return "text-slate-400";
    default: return "text-foreground";                     // pending/none/미스캔
  }
}

const COMPUTE_LABELS = new Map<string, GovernanceOption>([
  ["lambda", { value: "lambda", label: "Lambda", labelKey: "tool.compute.lambda" }],
  ["fargate", { value: "fargate", label: "Fargate", labelKey: "tool.compute.fargate" }],
]);

/** compute 키 → 라벨. */
export function computeLabel(compute: string, t?: GovernanceTranslate): string {
  return resolve(COMPUTE_LABELS.get(compute), compute, t);
}

/** compute 키 → 메시지 키 (미등록 값은 `null`). */
export function computeLabelKey(compute: string): string | null {
  return COMPUTE_LABELS.get(compute)?.labelKey ?? null;
}

// registry 라이프사이클 status 문구. 키는 백엔드 값이라 번역 대상이 아니에요.
const REGISTRY_STATUS_LABELS: Record<string, { label: string; labelKey: string }> = {
  DRAFT: { label: "초안", labelKey: "tool.registryStatus.DRAFT" },
  PENDING_APPROVAL: { label: "심사중", labelKey: "tool.registryStatus.PENDING_APPROVAL" },
  APPROVED: { label: "승인", labelKey: "tool.registryStatus.APPROVED" },
  REJECTED: { label: "반려", labelKey: "tool.registryStatus.REJECTED" },
  DEPRECATED: { label: "폐기", labelKey: "tool.registryStatus.DEPRECATED" },
};

/**
 * registry 라이프사이클 status → 라벨.
 * 백엔드 값: DRAFT | PENDING_APPROVAL | APPROVED | REJECTED | DEPRECATED.
 * (governance.ts 상단 statusLabel(active/staged)과는 다른 축이라 별도 함수예요.)
 */
export function registryStatusLabel(status: string, t?: GovernanceTranslate): string {
  const entry = REGISTRY_STATUS_LABELS[status];
  if (!entry) return status;   // 미등록 값은 원문 그대로 노출
  return t ? t(entry.labelKey) : entry.label;
}

/** registry 라이프사이클 status → 메시지 키 (미등록 값은 `null`). */
export function registryStatusLabelKey(status: string): string | null {
  return REGISTRY_STATUS_LABELS[status]?.labelKey ?? null;
}

/**
 * registry 라이프사이클 status → 색상 배지 클래스.
 * riskBadgeClass 의 색 관례를 따라요(빨강/노랑/초록/회색). 새 색 시스템은 만들지 않아요.
 */
export function registryStatusBadgeClass(status: string): string {
  switch (status) {
    case "DRAFT": return "bg-slate-100 text-slate-600";       // 회색(초안)
    case "PENDING_APPROVAL": return "bg-amber-100 text-amber-800"; // 노랑(심사중)
    case "APPROVED": return "bg-emerald-100 text-emerald-700"; // 초록(승인)
    case "REJECTED": return "bg-red-100 text-red-800";         // 빨강(반려)
    case "DEPRECATED": return "bg-slate-100 text-slate-500";   // 뮤트(폐기)
    default: return "bg-slate-100 text-slate-500";             // 미등록 값도 뮤트
  }
}
