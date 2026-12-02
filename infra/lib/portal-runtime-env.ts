import type { PortalStackProps } from "./portal-stack";
import { pickPortalBackendEnv } from "./portal-env";

/** Shared hosted API configuration; runtime ownership flags override input values. */
export function hostedBackendEnvironment(props: PortalStackProps): Record<string, string> {
  if (!props.backendEnv.AGORA_GOV_TABLE?.trim()) {
    throw new Error("AGORA_GOV_TABLE is required for hosted manual approvals");
  }
  return {
  ...pickPortalBackendEnv(props.backendEnv),
  // HP-08: 개발자 .env가 포털 운영 정책을 바꾸지 못하게 스택이 소유해요.
  AGORA_ROLE: "portal",
  AGORA_POLLER_ENABLED: "1",
  // LC-03: MCP 도구 목록 드리프트 관측. 외부(우리 통제 밖) MCP endpoint 로 나가는
  // 트래픽이라 소유 프로세스를 스택이 못박아요 — 개발자 셸이 켜고 끄지 못하게요.
  AGORA_MCP_DRIFT_POLL_ENABLED: "1",
  AGORA_MCP_DRIFT_POLL_INTERVAL: "900",
  AGORA_AUTH_MODE: "cognito",
  AGORA_AUTHORIZATION_MODE: "agent_policy",
  AGORA_M2_OAUTH_GATEWAY_MODE: props.m2OAuthGatewayMode,
  AGORA_RUNTIME_FAIL_CLOSED_ON_UNKNOWN_AUTHORIZATION: "0",
  AGORA_RUNTIME_FAIL_CLOSED_ON_UNKNOWN_BUILTIN_TOOLS: "0",
  AGORA_RUNTIME_FAIL_CLOSED_ON_IDENTITY_OUTBOUND: "1",
  AGORA_RUNTIME_PER_AGENT_ROLES_ENABLED: "1",
  AGORA_RUNTIME_FORCE_TRACE_SAMPLING_ENABLED:
    props.forceTraceSampling ? "1" : "0",
  // Manual approval storage is a deployment output, never a developer-local store.
  AGORA_GOV_TABLE: props.backendEnv.AGORA_GOV_TABLE,
  AGORA_DEPLOY_BUILTIN_EXEC_ROLE_ARN: props.builtinExecutionRoleArn,
  AGORA_DEPLOY_BUILTIN_RECORDING_BUCKET: props.builtinRecordingBucket,
  AGORA_DEPLOY_AGENT_SHARED_POLICY_ARN:
    props.agentSharedPolicyArn,
  AGORA_DEPLOY_AGENT_PERMISSIONS_BOUNDARY_ARN:
    props.agentPermissionsBoundaryArn,
  AGORA_DEV_IDENTITY_CREDENTIAL_TTL_DAYS:
    props.backendEnv.AGORA_DEV_IDENTITY_CREDENTIAL_TTL_DAYS ?? "7",
  AGORA_DEV_IDENTITY_CREDENTIAL_TTL_MAX_DAYS:
    props.backendEnv.AGORA_DEV_IDENTITY_CREDENTIAL_TTL_MAX_DAYS ?? "30",
  AGORA_DEV_IDENTITY_TOKEN_TTL_MINUTES:
    props.backendEnv.AGORA_DEV_IDENTITY_TOKEN_TTL_MINUTES ?? "60",
  };
}
