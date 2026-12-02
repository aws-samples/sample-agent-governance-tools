import * as assert from "node:assert/strict";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { CatalogStorageStack } from "../lib/catalog-storage-stack";
import { M2OAuthGatewayStack } from "../lib/m2-oauth-gateway-stack";

const app = new cdk.App({ outdir: "/private/tmp/agora-public-scope-synth" });
const env = { account: "123456789012", region: "us-east-1" };
const storage = new CatalogStorageStack(app, "ScopeStorage", { stage: "dev", env });
const gateway = new M2OAuthGatewayStack(app, "ScopeGateway", {
  stage: "dev", env, identityDataTableName: "fixture-identity",
  apiExecutionRole: storage.apiExecutionRole,
  humanCognitoClientIds: ["fixture-client"],
  humanCognitoUserPoolId: "us-east-1_fixture",
  humanCognitoDiscoveryUrl: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_fixture/.well-known/openid-configuration",
  policyEngineMode: "ENFORCE", attachRequestInterceptor: true,
});
const storageTemplate = Template.fromStack(storage);
const gatewayTemplate = Template.fromStack(gateway);
const storageText = JSON.stringify(storageTemplate.toJSON());
const apiStatements = Object.values(storageTemplate.toJSON().Resources)
  .filter((r: any) => ["AWS::IAM::Policy", "AWS::IAM::ManagedPolicy"].includes(r.Type))
  .flatMap((r: any) => r.Properties.PolicyDocument.Statement);
const clientPolicy = apiStatements.find((s: any) =>
  [s.Action].flat().includes("cognito-idp:ListUserPoolClients"));
assert.ok(clientPolicy, "Agent client lifecycle permissions must exist");
assert.ok(JSON.stringify(clientPolicy.Resource).includes("userpool/us-east-1_fixture"),
  "Agent clients must use the configured authorizer pool, not the unused generated pool");
const scopedPolicyManagement = apiStatements.find((s: any) =>
  [s.Action].flat().includes("bedrock-agentcore:ManageResourceScopedPolicy"));
assert.ok(scopedPolicyManagement, "Resource-scoped policy creation needs target authorization");
assert.ok([scopedPolicyManagement.Action].flat().includes("bedrock-agentcore:InvokeGateway"),
  "CreatePolicy validates the target Gateway through InvokeGateway");
assert.ok(JSON.stringify(scopedPolicyManagement.Resource).includes("Gateway"));
assert.ok(!JSON.stringify(scopedPolicyManagement.Resource).includes("*"));
assert.ok(!storageText.includes("AgoraBundle-"));
assert.ok(!storageText.includes("AgoraConnection-"));
assert.ok(storageText.includes("secret:bedrock-agentcore-identity!default/oauth2/agora-agent-*"));
assert.ok(!storageText.includes("StsBrokerDemo"));
storageTemplate.resourceCountIs("AWS::Logs::ResourcePolicy", 1);
const tracePolicy = JSON.stringify(Object.values(
  storageTemplate.findResources("AWS::Logs::ResourcePolicy"),
)[0].Properties.PolicyDocument);
for (const expected of [
  "xray.amazonaws.com", "logs:PutLogEvents", "aws:SourceAccount", "aws:SourceArn",
  "123456789012", "log-group:aws/spans:", "log-group:/aws/application-signals/data:",
]) assert.ok(tracePolicy.includes(expected));
gatewayTemplate.resourceCountIs("AWS::BedrockAgentCore::Gateway", 1);
gatewayTemplate.resourceCountIs("AWS::BedrockAgentCore::GatewayTarget", 0);
gatewayTemplate.resourceCountIs("AWS::DynamoDB::Table", 0);
const resources = gatewayTemplate.findResources("AWS::BedrockAgentCore::Gateway");
const props = Object.values(resources)[0].Properties;
assert.equal(props.PolicyEngineConfiguration.Mode, "ENFORCE");
assert.ok(props.InterceptorConfigurations.length > 0);
console.log("Public scope and scoped trace-ingestion infrastructure assertions passed (offline synth)");
