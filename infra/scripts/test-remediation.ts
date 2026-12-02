import * as assert from "node:assert/strict";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { CatalogStorageStack } from "../lib/catalog-storage-stack";
import { RuntimeDeployStack } from "../lib/runtime-deploy-stack";
import { GovernanceStorageStack } from "../lib/governance-storage-stack";
import { PortalStack, PortalStackProps } from "../lib/portal-stack";

const env = { account: "123456789012", region: "us-east-1" };
const app = new cdk.App({ outdir: "/private/tmp/agora-remediation-synth" });
const storage = new CatalogStorageStack(app, "Storage", { stage: "dev", env, registryId: "fixture" });
const runtime = new RuntimeDeployStack(app, "Runtime", {
  stage: "dev", env, apiExecutionRole: storage.apiExecutionRole,
});
const scan = new GovernanceStorageStack(app, "Scan", {
  stage: "dev", env, apiExecutionRole: storage.apiExecutionRole,
});
const resources = Template.fromStack(storage).toJSON().Resources;
const policies = Object.values(resources).filter(
  (r: any) => ["AWS::IAM::Policy", "AWS::IAM::ManagedPolicy"].includes(r.Type),
) as any[];
const allows = policies.flatMap(r => r.Properties.PolicyDocument.Statement).filter(s => s.Effect === "Allow");
const runtimeEndpoint = allows.find(s => [s.Action].flat().includes("bedrock-agentcore:CreateAgentRuntimeEndpoint"));
assert.ok(runtimeEndpoint,
  "Runtime creation also authorizes its default endpoint");
assert.ok(JSON.stringify(runtimeEndpoint.Resource).includes(":us-east-1:123456789012:runtime/*"));
assert.equal(runtimeEndpoint.Condition, undefined,
  "Dependent endpoint authorization uses the scoped ARN without additional context keys");
assert.ok([runtimeEndpoint.Action].flat().includes("bedrock-agentcore:DeleteAgentRuntimeEndpoint"));
const sharedClientRead = allows.find(s => s.Action === "cognito-idp:DescribeUserPoolClient");
assert.ok(sharedClientRead, "Runtime selfcheck must read the shared MCP client configuration");
assert.ok(!JSON.stringify(sharedClientRead.Resource).includes("*"));
const generatedIdentity = allows.find(s => s.Sid === "PortalRuntimeGeneratedIdentityPrerequisite");
assert.deepEqual(generatedIdentity.Action, [
  "bedrock-agentcore:CreateWorkloadIdentity",
  "bedrock-agentcore:DeleteWorkloadIdentity",
]);
assert.ok(JSON.stringify(generatedIdentity.Resource).includes(
  ":us-east-1:123456789012:workload-identity-directory/default/workload-identity/*"));
const tokenVault = allows.find(s => [s.Action].flat().includes("bedrock-agentcore:CreateTokenVault"));
assert.ok(tokenVault, "OAuth provider creation needs the default token-vault prerequisite");
assert.ok(JSON.stringify(tokenVault.Resource).includes(":token-vault/default"));
assert.ok(!JSON.stringify(tokenVault.Resource).includes("*"),
  "Token-vault creation must remain scoped to the default vault");
for (const statement of allows) {
  const actions: string[] = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
  assert.ok(!actions.some(a => ["s3:*", "dynamodb:*", "cognito-idp:*", "bedrock-agentcore:*",
    "kms:Decrypt", "kms:GenerateDataKey", "ecs:RunTask"].includes(a)));
  if (actions.includes("lambda:UpdateFunctionCode")) {
    assert.ok(JSON.stringify(statement.Resource).includes("function:agora-mcp-dev-"));
  }
  if (actions.includes("agent-registry:UpdateRegistryRecord")) {
    assert.ok(JSON.stringify(statement.Resource).includes("registry/fixture"));
  }
}
const runtimeResources = Template.fromStack(runtime).toJSON().Resources;
const boundary: any = Object.entries(runtimeResources).find(
  ([id]) => id.startsWith("IsolatedAgentPermissionBoundary"),
)?.[1];
assert.ok(boundary);
const text = JSON.stringify(boundary.Properties.PolicyDocument);
assert.ok(text.includes("${aws:PrincipalTag/agora:artifact-key}"));
assert.ok(text.includes("${aws:PrincipalTag/agora:previous-artifact-key}"));
assert.ok(!text.includes("s3:List*"));
assert.ok(!text.includes("agent-registry:GetRegistryRecord"));
const shared: any = Object.entries(runtimeResources).find(
  ([id]) => id.startsWith("AgentRuntimeSharedPolicy"),
)?.[1];
assert.ok(!JSON.stringify(shared.Properties.PolicyDocument).includes("s3:GetObject"));
const reviewTemplate = Template.fromStack(scan);
reviewTemplate.resourceCountIs("AWS::DynamoDB::Table", 1);
for (const type of ["AWS::Lambda::Function", "AWS::StepFunctions::StateMachine",
  "AWS::ECS::Cluster", "AWS::S3::Bucket", "AWS::EC2::VPC"]) {
  reviewTemplate.resourceCountIs(type, 0);
}
// This path must fail before synthesizing any HTTP origin or replacing an old stack.
assert.throws(() => new PortalStack(app, "Retired", { env } as PortalStackProps), /retired/);
for (const [id, resource] of Object.entries(runtimeResources) as [string, any][]) {
  if (resource.Type === "AWS::IAM::ManagedPolicy") {
    assert.ok(JSON.stringify(resource.Properties.PolicyDocument).length <= 6144,
      `${id} exceeds the managed policy size budget`);
  }
}
console.log("Scoped API/runtime permissions, log retention and retired HTTP path assertions passed");
const reviewResources = reviewTemplate.toJSON().Resources;
assert.equal(reviewResources.GovTable8EDB0E91.Type, "AWS::DynamoDB::Table");
assert.equal(reviewResources.GovTable8EDB0E91.DeletionPolicy, "Retain");
assert.equal(reviewResources.GovTable8EDB0E91.UpdateReplacePolicy, "Retain");
assert.ok(!JSON.stringify(reviewResources).includes("states:StartExecution"));
