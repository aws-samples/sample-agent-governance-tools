import { Stack } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";

/** Resource-independent list calls are separate from mutating permissions. */
export function grantPortalControlPermissions(role: iam.IRole, stack: Stack, stage: string): void {
  const arn = (service: string, resource: string) =>
    `arn:${stack.partition}:${service}:${stack.region}:${stack.account}:${resource}`;
  const regional = { StringEquals: {
    "aws:RequestedRegion": stack.region, "aws:PrincipalAccount": stack.account,
  }};
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalAgentCoreDiscovery",
    actions: [
      "bedrock-agentcore:ListAgentRuntimes", "bedrock-agentcore:ListMemories",
      "bedrock-agentcore:ListBrowsers", "bedrock-agentcore:ListCodeInterpreters",
      "bedrock-agentcore:ListOauth2CredentialProviders",
      "bedrock-agentcore:ListGateways",
    ],
    resources: ["*"], conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalAgentCoreRuntimeLifecycle",
    actions: ["bedrock-agentcore:CreateAgentRuntime", "bedrock-agentcore:GetAgentRuntime",
      "bedrock-agentcore:UpdateAgentRuntime", "bedrock-agentcore:DeleteAgentRuntime",
      "bedrock-agentcore:TagResource", "bedrock-agentcore:ListTagsForResource"],
    resources: [arn("bedrock-agentcore", "runtime/*")], conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalRuntimeDefaultEndpointPrerequisite",
    actions: [
      "bedrock-agentcore:CreateAgentRuntimeEndpoint",
      "bedrock-agentcore:DeleteAgentRuntimeEndpoint",
    ],
    // The parent API checks this dependent permission separately. The ARN
    // fixes account and region without requiring additional request context.
    resources: [arn("bedrock-agentcore", "runtime/*")],
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalAgentMemoryLifecycle",
    actions: ["bedrock-agentcore:CreateMemory", "bedrock-agentcore:GetMemory",
      "bedrock-agentcore:DeleteMemory", "bedrock-agentcore:TagResource",
      "bedrock-agentcore:ListTagsForResource"],
    resources: [arn("bedrock-agentcore", "memory/*")], conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalRuntimeGeneratedIdentityPrerequisite",
    actions: [
      "bedrock-agentcore:CreateWorkloadIdentity",
      "bedrock-agentcore:DeleteWorkloadIdentity",
    ],
    // Runtime creates an identity named after its generated runtime ID,
    // independently of the app's explicit agora-agent-* outbound identity.
    resources: [arn("bedrock-agentcore",
      "workload-identity-directory/default/workload-identity/*")],
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalDefaultTokenVaultPrerequisite",
    actions: ["bedrock-agentcore:CreateTokenVault"],
    resources: [arn("bedrock-agentcore", "token-vault/default")],
    conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalAgentIdentityLifecycle",
    actions: [
      "bedrock-agentcore:CreateOauth2CredentialProvider", "bedrock-agentcore:GetOauth2CredentialProvider",
      "bedrock-agentcore:DeleteOauth2CredentialProvider", "bedrock-agentcore:CreateWorkloadIdentity",
      "bedrock-agentcore:GetWorkloadIdentity", "bedrock-agentcore:UpdateWorkloadIdentity",
      "bedrock-agentcore:DeleteWorkloadIdentity", "bedrock-agentcore:GetWorkloadAccessToken",
      "bedrock-agentcore:GetResourceOauth2Token", "bedrock-agentcore:TagResource",
    ],
    resources: [
      arn("bedrock-agentcore", "token-vault/default"),
      arn("bedrock-agentcore", "token-vault/default/oauth2credentialprovider/agora-agent-*"),
      arn("bedrock-agentcore", "workload-identity-directory/default"),
      arn("bedrock-agentcore", "workload-identity-directory/default/workload-identity/agora-agent-*"),
    ], conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalMcpLambdaLifecycle",
    actions: ["lambda:CreateFunction", "lambda:GetFunction", "lambda:GetPolicy",
      "lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration", "lambda:DeleteFunction",
      "lambda:AddPermission", "lambda:RemovePermission", "lambda:InvokeFunction",
      "lambda:CreateFunctionUrlConfig", "lambda:GetFunctionUrlConfig"],
    resources: [arn("lambda", `function:agora-mcp-${stage}-*`)], conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalModelInference",
    actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
    resources: [
      arn("bedrock", "inference-profile/*"), arn("bedrock", "application-inference-profile/*"),
      `arn:${stack.partition}:bedrock:*::foundation-model/*`,
    ],
    conditions: { StringEquals: { "aws:PrincipalAccount": stack.account } },
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalLogDiscovery",
    actions: ["logs:DescribeLogGroups", "logs:GetQueryResults", "logs:StopQuery"],
    resources: ["*"], conditions: regional,
  }));
  role.addToPrincipalPolicy(new iam.PolicyStatement({
    sid: "PortalOwnedLogAccess",
    actions: ["logs:CreateLogGroup", "logs:PutRetentionPolicy", "logs:DescribeLogStreams",
      "logs:GetLogEvents", "logs:FilterLogEvents", "logs:StartQuery"],
    resources: [
      arn("logs", "log-group:/aws/bedrock-agentcore/*"),
      arn("logs", `log-group:/aws/lambda/agora-*-${stage}*`),
      arn("logs", `log-group:/agora/build/${stage}/*`),
      arn("logs", `log-group:AgoraPortalExpress-${stage}-*`),
      arn("logs", "log-group:aws/spans*"),
    ], conditions: regional,
  }));
}
