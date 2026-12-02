// 자산 타입(descriptor_type) 메타 — 카탈로그·상세 페이지가 공유하는 단일 출처예요.
// UI 원칙: pill(라운드 배지)은 태그/타입 칩 표현에만 써요.
//
// 백엔드 DescriptorType(api/src/agora/registry/models.py)와 1:1:
//   MCP · Agent · Agent Skills · App · Model · Custom

export interface AssetTypeMeta {
  /** 화면 표시 라벨. 브랜드 낱말이라 로케일에 무관해요(번역 대상 아님). */
  label: string;
  /** 타입 칩 pill 색 (Tailwind 유틸 클래스) */
  pill: string;
  /**
   * 한 줄 성격 설명의 «메시지 키» (상세 페이지 등에서 보조 노출).
   *
   * 이 모듈은 컴포넌트가 아니라 `t()` 를 부를 수 없어서 문구 대신 키를 돌려줘요
   * (`src/i18n/AGENTS.md` 규칙 3). 키는 `catalog` namespace 기준 상대 경로예요.
   */
  blurbKey: string;
}

// ⚠️ 이 Record 의 «키» 는 백엔드 `descriptor_type` 값이에요 — 화면 문구가 아니라 데이터라
// 번역하지 않아요. 번역 대상은 `blurbKey` 가 가리키는 카탈로그 문구뿐이에요.
export const ASSET_TYPE_META: Record<string, AssetTypeMeta> = {
  Agent: {
    label: "Agent",
    pill: "bg-purple-100 text-purple-800",
    blurbKey: "assetType.blurb.agent",
  },
  MCP: {
    label: "MCP Tool",
    pill: "bg-blue-100 text-blue-800",
    blurbKey: "assetType.blurb.mcp",
  },
  "Agent Skills": {
    label: "Skill",
    pill: "bg-emerald-100 text-emerald-800",
    blurbKey: "assetType.blurb.agentSkills",
  },
  App: {
    label: "App",
    pill: "bg-amber-100 text-amber-800",
    blurbKey: "assetType.blurb.app",
  },
  Model: {
    label: "Model",
    pill: "bg-rose-100 text-rose-800",
    blurbKey: "assetType.blurb.model",
  },
  Custom: {
    label: "Custom",
    pill: "bg-slate-100 text-slate-700",
    blurbKey: "assetType.blurb.custom",
  },
};

// 카탈로그 타입 필터 드롭다운 옵션 (빈 값 = 전체)
// App·Model은 화면에서 제외해요 — ASSET_TYPE_META에는 남겨둬서 기존 자산이 생겨도
// 배지·설명은 정상 렌더돼요(백엔드 DescriptorType도 그대로 유지).
export const TYPE_FILTER_OPTIONS = ["MCP", "Agent Skills", "Agent"] as const;

// 카탈로그 섹션 표시 순서 (우선순위: agent → MCP → skill)
export const SECTION_ORDER: { type: string; label: string }[] = [
  { type: "Agent", label: "Agent" },
  { type: "MCP", label: "MCP Tool" },
  { type: "Agent Skills", label: "Skill" },
];
