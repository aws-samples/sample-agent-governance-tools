import type { Locale } from "./config";

// 메시지 카탈로그를 로드해요.
//
// 카탈로그를 로케일마다 «한 파일» 로 두지 않고 namespace 로 쪼갠 이유는 세 가지예요.
//   ① 화면이 많아서 한 파일이면 수천 줄이 되고, 병행 브랜치가 매번 같은 파일에서 충돌해요.
//   ② namespace 가 화면 경계와 1:1 이라, 어떤 문구가 어디서 쓰이는지 파일 이름으로 알아요.
//   ③ namespace 하나가 «작업 소유권» 단위예요. 여러 사람이 동시에 화면을 옮길 때
//      각자 자기 namespace 파일만 건드리면 카탈로그 충돌이 0 이에요.
//
// ⚠️ 새 namespace 를 더할 때는 아래 `NAMESPACES` 에 이름을 넣고 `ko`·`en` 양쪽에 같은 이름의
// 파일을 만들어요. 한쪽만 만들면 빌드가 아니라 «런타임» 에 그 로케일에서만 키가 비어요 —
// 그래서 `catalogParity.test.ts` 가 두 로케일의 키 집합과 파일 존재를 함께 단정해요.
export const NAMESPACES = [
  // ── 공용 ────────────────────────────────────────────────────────────────
  "common", // 버튼·상태·개수 등 화면을 가로지르는 문구. 여기에 화면 전용 문구를 넣지 마세요.
  "nav", // 사이드바·상단바 메뉴 이름 (lib/nav.ts, lib/adminNav.ts, Sidebar, AdminSidebar)
  "auth", // 로그인 화면, 세션 컨트롤
  "errors", // 에러 문구 테이블 (lib/playground/invokeErrorMessage, lib/auth/login-errors)
  // 백엔드가 코드로 내려보내는 시스템·오류 메시지. ⚠️ 손으로 고치지 마세요 —
  // ko 는 `api/message-codes.json` 에서 생성하고, 대조는 messageCodeCatalog.test.ts 가 해요.
  "messageCodes",

  // ── 포털 ────────────────────────────────────────────────────────────────
  "catalog", // 자산 카탈로그·상세·둘러보기, components/catalog/*, DescriptorView, CatalogGrid
  "publish", // 등록 위저드 (catalog/publish/**)
  "requests", // 내 요청, 플러그인 묶음(bundles) 포털 화면
  "playground", // Playground 대화·활동 트리·실행 설정, lib/playground/*
  "initializr", // Agent Initializr (initializr, initializr-strands)
  "governance", // 거버넌스 화면, 정책 인벤토리
  "monitoring", // 모니터링 화면과 그 모델 (lib/monitoring/model.ts)
  "runtime", // 런타임 화면, 재배포 모달
  "evaluation", // 평가 화면

  // ── 관리자 콘솔 ─────────────────────────────────────────────────────────
  "admin", // 콘솔 홈·대시보드·설정·카테고리·공용 셸 (다른 admin* 에 속하지 않는 것)
  "adminQueue", // 심사 대기열 (admin/queue/**)
  "adminTools", // 도구 레지스트리·민감도·드리프트 (admin/tools/**)
  "adminUsers", // 사용자 관리 (admin/users/**)
  "adminBundles", // 플러그인 묶음 심사 (admin/bundles/**)
  "adminAudit", // 호출 감사 (admin/audit-calls/**)
  "adminInventory", // 자산 인벤토리 (admin/inventory/**, admin/authorization-inventory/**)
  "adminGatewayPolicies", // Gateway 정책 콘솔 (admin/gateway-policies/**)
  "adminCapabilitySets", // capability set 화면 (admin/capability-sets/**)
  "authorization", // 도구 인가 — agent 도구 승인·사용자 권한 부여 (admin/authorization, tool-access, grants, agents, access)
  "connectors", // 아웃바운드 커넥터·repo 연결 (admin/connectors, admin/connection)
] as const;

export type Namespace = (typeof NAMESPACES)[number];

export type Messages = Record<string, unknown>;

// 정적 import 맵 — 번들러가 따라갈 수 있게 리터럴 경로로 적어요. 템플릿 문자열로
// `import(\`../../messages/${locale}/${ns}.json\`)` 처럼 쓰면 Turbopack 이 디렉토리
// 전체를 번들에 넣거나 아예 못 찾아요.
const CATALOGS: Record<Locale, Record<Namespace, () => Promise<{ default: Messages }>>> = {
  ko: {
    common: () => import("../../messages/ko/common.json"),
    nav: () => import("../../messages/ko/nav.json"),
    auth: () => import("../../messages/ko/auth.json"),
    errors: () => import("../../messages/ko/errors.json"),
    messageCodes: () => import("../../messages/ko/messageCodes.json"),
    catalog: () => import("../../messages/ko/catalog.json"),
    publish: () => import("../../messages/ko/publish.json"),
    requests: () => import("../../messages/ko/requests.json"),
    playground: () => import("../../messages/ko/playground.json"),
    initializr: () => import("../../messages/ko/initializr.json"),
    governance: () => import("../../messages/ko/governance.json"),
    monitoring: () => import("../../messages/ko/monitoring.json"),
    runtime: () => import("../../messages/ko/runtime.json"),
    evaluation: () => import("../../messages/ko/evaluation.json"),
    admin: () => import("../../messages/ko/admin.json"),
    adminQueue: () => import("../../messages/ko/adminQueue.json"),
    adminTools: () => import("../../messages/ko/adminTools.json"),
    adminUsers: () => import("../../messages/ko/adminUsers.json"),
    adminBundles: () => import("../../messages/ko/adminBundles.json"),
    adminAudit: () => import("../../messages/ko/adminAudit.json"),
    adminInventory: () => import("../../messages/ko/adminInventory.json"),
    adminGatewayPolicies: () => import("../../messages/ko/adminGatewayPolicies.json"),
    adminCapabilitySets: () => import("../../messages/ko/adminCapabilitySets.json"),
    authorization: () => import("../../messages/ko/authorization.json"),
    connectors: () => import("../../messages/ko/connectors.json"),
  },
  en: {
    common: () => import("../../messages/en/common.json"),
    nav: () => import("../../messages/en/nav.json"),
    auth: () => import("../../messages/en/auth.json"),
    errors: () => import("../../messages/en/errors.json"),
    messageCodes: () => import("../../messages/en/messageCodes.json"),
    catalog: () => import("../../messages/en/catalog.json"),
    publish: () => import("../../messages/en/publish.json"),
    requests: () => import("../../messages/en/requests.json"),
    playground: () => import("../../messages/en/playground.json"),
    initializr: () => import("../../messages/en/initializr.json"),
    governance: () => import("../../messages/en/governance.json"),
    monitoring: () => import("../../messages/en/monitoring.json"),
    runtime: () => import("../../messages/en/runtime.json"),
    evaluation: () => import("../../messages/en/evaluation.json"),
    admin: () => import("../../messages/en/admin.json"),
    adminQueue: () => import("../../messages/en/adminQueue.json"),
    adminTools: () => import("../../messages/en/adminTools.json"),
    adminUsers: () => import("../../messages/en/adminUsers.json"),
    adminBundles: () => import("../../messages/en/adminBundles.json"),
    adminAudit: () => import("../../messages/en/adminAudit.json"),
    adminInventory: () => import("../../messages/en/adminInventory.json"),
    adminGatewayPolicies: () => import("../../messages/en/adminGatewayPolicies.json"),
    adminCapabilitySets: () => import("../../messages/en/adminCapabilitySets.json"),
    authorization: () => import("../../messages/en/authorization.json"),
    connectors: () => import("../../messages/en/connectors.json"),
  },
};

/**
 * 한 로케일의 모든 namespace 를 합쳐 next-intl 이 기대하는 한 덩이로 돌려줘요.
 *
 * 파일 하나가 없거나 깨져도 나머지 화면은 살려요 — 그 namespace 만 비어서 키 이름이
 * 보이고, 서버 로그에 이유가 남아요. 전체를 죽이면 로그인조차 못 해요.
 */
export async function loadMessages(locale: Locale): Promise<Messages> {
  const catalog = CATALOGS[locale];
  const entries = await Promise.all(
    NAMESPACES.map(async (ns) => {
      try {
        const mod = await catalog[ns]();
        return [ns, mod.default] as const;
      } catch (error) {
        console.error(`[i18n] ${locale}/${ns}.json 을 읽지 못했어요`, error);
        return [ns, {}] as const;
      }
    }),
  );
  return Object.fromEntries(entries);
}
