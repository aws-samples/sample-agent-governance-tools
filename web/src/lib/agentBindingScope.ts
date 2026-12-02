/**
 * agent 도구 승인 전용 화면의 경계 고지.
 *
 * 두 화면은 agent 의 도구 승인(binding)만 쓰고, 사람·그룹 권한(grant)을 만들거나 정확한 키로
 * 확인하지 않아요. READ 자동 부여도 배포 job 의 best-effort 단계라 이 문구가 행별 결과를
 * 보증하지 않아요.
 *
 * 문구는 `messages/{ko,en}/authorization.json` 이 소유해요 — 순수 모듈이라 `t()` 를 부를 수
 * 없어서 «키» 만 들고 있어요(`src/i18n/AGENTS.md` 규칙 3). `href` 는 문구가 아니라 좌표라
 * 여기 남아요.
 */
export const AGENT_BINDING_SCOPE_NOTICE = {
  titleKey: "agentTools.scopeNotice.title",
  bodyKey: "agentTools.scopeNotice.body",
  followUpKey: "agentTools.scopeNotice.followUp",
  href: "/admin/tool-authorization",
  linkLabelKey: "agentTools.scopeNotice.linkLabel",
} as const;
