import * as iam from "aws-cdk-lib/aws-iam";
import { Stack } from "aws-cdk-lib";
import { Construct } from "constructs";

/**
 * Maximum permissions for deployed MCP Lambda and Gateway invocation roles.
 * Source/package retrieval belongs to the deployment control plane. Runtime code
 * receives no shared artifact-bucket or Registry permissions from this boundary.
 */
export function createBackendPermissionBoundary(
  scope: Construct,
  stage: string,
): iam.ManagedPolicy {
  const stack = Stack.of(scope);
  const regionalAccountCondition = {
    StringEquals: {
      "aws:RequestedRegion": stack.region,
      "aws:PrincipalAccount": stack.account,
    },
  };

  return new iam.ManagedPolicy(scope, "BackendPermissionBoundary", {
    // roleName 과 같은 이유로 물리 이름을 지정하지 않아요(계정 전역 유일 제약).
    description:
      `Maximum permissions for Agora deployed-artifact roles (${stage}).`,
    document: new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          sid: "DenyPrivilegeEscalationAndDestruction",
          effect: iam.Effect.DENY,
          actions: [
            "iam:*",
            "organizations:*",
            "sts:AssumeRole",
            // IAM action 문법은 서비스 네임스페이스 와일드카드를 허용하지 않아요
            // ("*:Delete*" 는 무효), 그래서 파괴 계열을 서비스별로 열거해요.
            "bedrock:Delete*",
            "bedrock-agentcore:Delete*",
            "cloudformation:Delete*",
            "codebuild:Delete*",
            "cognito-idp:Delete*",
            // Deny data-store infrastructure destruction explicitly.
            "dynamodb:DeleteTable",
            "dynamodb:DeleteTableReplica",
            "dynamodb:DeleteBackup",
            "dynamodb:DeleteResourcePolicy",
            "ec2:Delete*",
            "ecr:Delete*",
            "ecs:Delete*",
            "events:Delete*",
            "lambda:Delete*",
            "logs:Delete*",
            "s3:Delete*",
            "secretsmanager:Delete*",
            "states:Delete*",
            "kms:ScheduleKeyDeletion",
          ],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          sid: "AllowRuntimeLogs",
          actions: [
            "logs:CreateLogGroup",
            "logs:CreateLogStream",
            "logs:PutLogEvents",
          ],
          resources: [
            `arn:${stack.partition}:logs:${stack.region}:${stack.account}:log-group:*`,
          ],
          conditions: regionalAccountCondition,
        }),
        new iam.PolicyStatement({
          // Lambda active tracing 이 켜지면 실행 롤로 세그먼트를 보내요. 리소스 단위
          // 권한을 지원하지 않는 API 라 `*` 예요(공유 boundary 와 같은 이유).
          sid: "AllowXRayTracing",
          actions: ["xray:PutTraceSegments", "xray:PutTelemetryRecords"],
          resources: ["*"],
          conditions: regionalAccountCondition,
        }),
        new iam.PolicyStatement({
          // McpGatewayExecRole 이 Gateway → 백엔드 Lambda 아웃바운드에 써요.
          sid: "AllowRuntimeLambdaInvocation",
          actions: ["lambda:InvokeFunction", "lambda:InvokeFunctionUrl"],
          resources: [
            `arn:${stack.partition}:lambda:${stack.region}:${stack.account}:function:agora-mcp-${stage}-*`,
          ],
          conditions: regionalAccountCondition,
        }),
      ],
    }),
  });
}
