import * as assert from "node:assert/strict";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { CatalogStorageStack } from "../lib/catalog-storage-stack";
import { RuntimeDeployStack } from "../lib/runtime-deploy-stack";

const app = new cdk.App({ outdir: "/private/tmp/agora-build-isolation-synth" });
const env = { account: "123456789012", region: "us-east-1" };
const storage = new CatalogStorageStack(app, "IsolatedStorage", { stage: "dev", env });
const runtime = new RuntimeDeployStack(app, "IsolatedRuntime", {
  stage: "dev", env, apiExecutionRole: storage.apiExecutionRole,
});
const template = Template.fromStack(runtime);
const resources = template.toJSON().Resources;
const project = Object.values(template.findResources("AWS::CodeBuild::Project"))[0].Properties;
const policies = Object.values(template.findResources("AWS::IAM::ManagedPolicy"));
const boundary = policies.find(resource =>
  resource.Properties.ManagedPolicyName === "agora-build-boundary-dev",
)?.Properties.PolicyDocument;
assert.ok(boundary);
const text = JSON.stringify(boundary);
assert.ok(text.includes("${aws:PrincipalTag/BuildId}"));
assert.ok(text.includes("${aws:PrincipalTag/SourcePrefix}"));
assert.ok(!text.includes("releases/"));
const workerActions = boundary.Statement.flatMap((s: { Action: string | string[] }) =>
  typeof s.Action === "string" ? [s.Action] : s.Action,
);
assert.ok(!workerActions.some((action: string) => /^(iam:|sts:|codebuild:)/.test(action)));
const backendBoundary = Object.entries(resources).find(
  ([id]) => id.startsWith("BackendPermissionBoundary"),
)?.[1] as { Properties: { PolicyDocument: { Statement: Array<{ Effect: string; Action: string | string[] }> } } };
assert.ok(backendBoundary);
const backendAllows = backendBoundary.Properties.PolicyDocument.Statement.filter(s => s.Effect === "Allow");
assert.ok(!backendAllows.some(s =>
  (Array.isArray(s.Action) ? s.Action : [s.Action]).some(action => /^(s3:|agent-registry:)/.test(action)),
));

const artifact = Object.values(template.findResources("AWS::S3::Bucket")).find(resource =>
  JSON.stringify(resource.Properties.LifecycleConfiguration ?? {}).includes("_build/"),
);
assert.equal(artifact?.Properties.VersioningConfiguration.Status, "Enabled");
assert.ok(!JSON.stringify(artifact?.Properties.LifecycleConfiguration).includes("releases/"));
assert.ok(project.Source.BuildSpec.includes("OUTPUT_PREFIX"));
assert.ok(!project.Source.BuildSpec.includes("$ASSET_ID/$VERSION/artifact.zip"));
assert.ok(project.Source.BuildSpec.includes("$ECR_URI:$IMAGE_TAG"));

const projectRole = project.ServiceRole["Fn::GetAtt"][0];
const attached = Object.values(template.findResources("AWS::IAM::Policy")).filter(
  resource => (resource.Properties.Roles ?? []).some((role: { Ref?: string }) => role.Ref === projectRole),
);
const statements = attached.flatMap(resource => resource.Properties.PolicyDocument.Statement);
assert.ok(statements.some(s => s.Effect === "Deny" && s.Action.includes("s3:*") && s.Action.includes("ecr:*")));
assert.ok(!statements.some(s => s.Effect === "Allow" && JSON.stringify(s.Action).includes("s3:")));

// IAM policy limits count non-whitespace characters. Resolve tokens with actual
// account/region values; remaining intrinsic JSON is conservatively counted.
for (const [id, resource] of Object.entries(resources) as Array<[string, { Type: string; Properties: { PolicyDocument?: unknown } }]>) {
  if (resource.Type === "AWS::IAM::ManagedPolicy") {
    console.log(id, JSON.stringify(resource.Properties.PolicyDocument).length);
    assert.ok(JSON.stringify(resource.Properties.PolicyDocument).length <= 6144,
      "Managed policy exceeds the IAM 6,144-character limit");
  }
}
const storageTemplate = Template.fromStack(storage);
const apiPolicies = Object.values(storageTemplate.findResources("AWS::IAM::Policy"));
const apiInlineBytes = apiPolicies.reduce(
  (total, resource) => total + JSON.stringify(resource.Properties.PolicyDocument).length, 0,
);
assert.ok(apiInlineBytes <= 10240, `API inline policy quota exceeded: ${apiInlineBytes}`);
const apiStatements = apiPolicies.flatMap(resource => resource.Properties.PolicyDocument.Statement);
const statementFor = (action: string) => apiStatements.find(statement =>
  (Array.isArray(statement.Action) ? statement.Action : [statement.Action]).includes(action),
);
assert.deepEqual(statementFor("codebuild:BatchGetBuilds")?.Resource,
  statementFor("codebuild:StartBuild")?.Resource,
  "BatchGetBuilds authorization requires the project ARN, not an individual build ARN");
const identitySecrets = statementFor("secretsmanager:CreateSecret");
const identityServiceRole = statementFor("iam:CreateServiceLinkedRole");
assert.ok(JSON.stringify(identityServiceRole?.Resource).includes(
  "AWSServiceRoleForBedrockAgentCoreRuntimeIdentity",
));
assert.equal(identityServiceRole?.Condition.StringEquals["iam:AWSServiceName"],
  "runtime-identity.bedrock-agentcore.amazonaws.com");
assert.notEqual(identityServiceRole?.Resource, "*");
assert.ok(identitySecrets, "AgentCore Identity creation requires managed-secret lifecycle permissions");
assert.ok(JSON.stringify(identitySecrets.Resource).includes(
  "secret:bedrock-agentcore-identity!default/oauth2/agora-agent-",
));
assert.notEqual(identitySecrets.Resource, "*");
for (const action of ["secretsmanager:PutSecretValue", "secretsmanager:GetSecretValue",
  "secretsmanager:DeleteSecret"]) {
  assert.ok(identitySecrets.Action.includes(action));
}
for (const statement of apiStatements) {
  const actions: string[] = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
  if (actions.some(action => action.startsWith("codebuild:") || action === "ecr:CreateRepository")) {
    assert.notEqual(statement.Resource, "*");
    assert.notDeepEqual(statement.Resource, ["*"]);
  }
}
console.log("Build isolation infrastructure assertions passed (offline, no AWS policy simulation)");
