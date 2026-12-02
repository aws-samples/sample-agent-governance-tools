/** Offline policy audit. Synthesizes resources only; never deploys or calls AWS. */
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { AwsSolutionsChecks } from "cdk-nag";
import { CatalogStorageStack } from "../lib/catalog-storage-stack";
import { GovernanceStorageStack } from "../lib/governance-storage-stack";
import { RuntimeDeployStack } from "../lib/runtime-deploy-stack";
import { RuntimeAuthorizationStack } from "../lib/runtime-authorization-stack";
import { IdentityStack } from "../lib/identity-stack";
import { M2OAuthGatewayStack } from "../lib/m2-oauth-gateway-stack";
import { ExpressPortalStack } from "../lib/express-portal-stack";

const outdir = path.resolve(process.argv[2] || "../.handoff/security-audit-cdk");
const app = new cdk.App({ outdir });
cdk.Validations.of(app).addPlugins(new AwsSolutionsChecks(app));
const env = {account: "123456789012", region: "us-east-1"};
const stage = "prod";
const storage = new CatalogStorageStack(app, "Catalog", {stage, env, registryId: "fixtureregistry"});
new GovernanceStorageStack(app, "Review", {stage, env, apiExecutionRole: storage.apiExecutionRole});
const runtime = new RuntimeDeployStack(app, "Runtime", {stage, env, apiExecutionRole: storage.apiExecutionRole});
const identity = new IdentityStack(app, "Identity", {stage, env, apiExecutionRole: storage.apiExecutionRole, webBaseUrl: "https://portal.example.test"});
const discovery = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_fixture/.well-known/openid-configuration";
new M2OAuthGatewayStack(app, "Gateway", {
  stage, env, apiExecutionRole: storage.apiExecutionRole, identityDataTableName: "fixture-identity",
  humanCognitoClientIds: ["fixture-client"], humanCognitoUserPoolId: "us-east-1_fixture",
  humanCognitoDiscoveryUrl: discovery, policyEngineMode: "ENFORCE", attachRequestInterceptor: true,
});
new RuntimeAuthorizationStack(app, "Authorization", {
  stage, env, catalogTable: storage.catalogTable, artifactsBucket: storage.artifactsBucket,
  identityDataTable: identity.identityDataTable, registryId: "fixtureregistry", registryNamespace: "agent-registry",
  workloadCognitoDiscoveryUrl: discovery, workloadCognitoClientId: "fixture-workload", workloadCognitoScope: "fixture/invoke",
  // IAM/configuration are real constructs. Packaging is independently tested;
  // no dependency download or container build is needed to inspect these policies.
  code: lambda.Code.fromInline("def handler(event, context): return {}"),
});
new ExpressPortalStack(app, "Portal", {
  stage, env, backendTaskRoleArn: "arn:aws:iam::123456789012:role/fixture-api",
  sessionTableName: "fixture-sessions", builtinExecutionRoleArn: runtime.builtinToolExecutionRoleArn,
  builtinRecordingBucket: runtime.builtinRecordingBucketName, agentSharedPolicyArn: runtime.agentRuntimeSharedPolicyArn,
  agentPermissionsBoundaryArn: runtime.runtimePermissionBoundaryArn, m2OAuthGatewayMode: "ENFORCE", forceTraceSampling: false,
  backendEnv: {AGORA_GOV_TABLE: "fixture-gov"}, webEnv: {AGORA_AUTH_SESSION_TABLE: "fixture-sessions"},
  backendPublicUrl: "https://api.example.test", webBaseUrl: "https://portal.example.test",
});
app.synth();
console.log(`Policy audit assembly: ${outdir}`);
