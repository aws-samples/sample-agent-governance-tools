import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import { Construct } from "constructs";
import { Stage } from "./catalog-storage-stack";

/** Legacy input shape retained only to give existing callers a safe migration error. */
export interface PortalStackProps extends cdk.StackProps {
  readonly stage: Stage;
  /** 백엔드 task role(공유 apiExecutionRole; 신뢰정책에 ecs-tasks.amazonaws.com 추가됨). */
  readonly backendTaskRole: iam.IRole;
  /** 웹 SSR이 쓰는 세션 테이블 이름(이 스택과 같은 리전 = 서울). */
  readonly sessionTableName: string;
  /** RuntimeDeployStack-owned execution role used by CUSTOM builtin resources. */
  readonly builtinExecutionRoleArn: string;
  /** RuntimeDeployStack-owned Browser recording bucket. */
  readonly builtinRecordingBucket: string;
  readonly agentSharedPolicyArn: string;
  readonly agentPermissionsBoundaryArn: string;
  /** [E] Actual M2 OAuth Gateway policy mode selected by the CDK app context. */
  readonly m2OAuthGatewayMode: "LOG_ONLY" | "ENFORCE";
  /** [E] This stage owns the account/region shared aws/spans subscription. */
  /** [E] Request Sampled=1 for supported Runtime invocation paths. */
  readonly forceTraceSampling: boolean;
  /** 백엔드 SHARED 좌표. PER-ENV 운영값은 이 스택이 결정적으로 주입해요. */
  readonly backendEnv: Record<string, string>;
  /** 웹 런타임 env. AGORA_API_URL은 백엔드 내부 DNS로 스택이 덮어써요. */
  readonly webEnv: Record<string, string>;
}

/** The HTTP-origin deployment cannot be synthesized or implicitly migrated. */
export class PortalStack extends cdk.Stack {
  public readonly webBaseUrl = "";
  constructor(scope: Construct, id: string, props: PortalStackProps) {
    super(scope, id, props);
    throw new Error(
      "The legacy HTTP PortalStack is retired. Use bin/portal-express.ts with " +
      "explicit HTTPS service configuration. Existing stacks require a reviewed migration; " +
      "no legacy resources were synthesized for deletion or replacement.",
    );
  }
}
