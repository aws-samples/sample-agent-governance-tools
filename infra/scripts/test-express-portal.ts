import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { ExpressPortalStack } from "../lib/express-portal-stack";

const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-express-test-"));
try {
  const app = new cdk.App({ outdir });
  const role = "arn:aws:iam::123456789012:role/fixture-api";
  const props = {
    stage: "dev" as const,
    env: { account: "123456789012", region: "us-east-1" },
    backendTaskRoleArn: role,
    sessionTableName: "fixture-sessions",
    builtinExecutionRoleArn: role,
    builtinRecordingBucket: "fixture-recording",
    agentSharedPolicyArn: "arn:aws:iam::123456789012:policy/fixture-shared",
    agentPermissionsBoundaryArn: "arn:aws:iam::123456789012:policy/fixture-boundary",
    m2OAuthGatewayMode: "ENFORCE" as const,
    forceTraceSampling: false,
    backendEnv: { AGORA_GOV_TABLE: "fixture-gov", AGORA_AUTH_MODE: "none", AGORA_POLLER_ENABLED: "0" },
    webEnv: { AGORA_WEB_AUTH_MODE: "none", AGORA_AUTH_SESSION_TABLE: "fixture-sessions" },
    backendPublicUrl: "https://api.example.test",
    webBaseUrl: "https://web.example.test",
  };
  const template = Template.fromStack(new ExpressPortalStack(app, "Express", props));
  template.resourceCountIs("AWS::ECS::ExpressGatewayService", 2);
  const services = template.findResources("AWS::ECS::ExpressGatewayService");
  const backend = services.Backend.Properties;
  const web = services.Web.Properties;
  const env = (service: any) => Object.fromEntries(
    service.PrimaryContainer.Environment.map((entry: any) => [entry.Name, entry.Value]),
  );
  assert.equal(backend.TaskRoleArn, role);
  assert.notEqual(web.TaskRoleArn, role);
  assert.equal(env(backend).AGORA_AUTH_MODE, "cognito");
  assert.equal(env(backend).AGORA_POLLER_ENABLED, "1");
  assert.equal(env(backend).AGORA_SCANNER, undefined);
  assert.equal(env(web).AGORA_WEB_AUTH_MODE, "cognito");
  assert.equal(env(web).AGORA_API_URL, "https://api.example.test");
  assert.equal(env(web).AGORA_WEB_BASE_URL, "https://web.example.test");
  assert.equal(env(backend).AGORA_WEB_BASE_URL, "https://web.example.test");
  assert.equal(backend.PrimaryContainer.ContainerPort, 9100);
  assert.equal(web.PrimaryContainer.ContainerPort, 3000);
  for (const service of [backend, web]) {
    assert.deepEqual(service.ScalingTarget, { MaxTaskCount: 1, MinTaskCount: 1 });
    assert.equal(service.NetworkConfiguration.Subnets.length, 2);
  }
  // Container ingress is managed by Express Mode; never publish task ports here.
  assert.equal(Object.keys(template.findResources("AWS::EC2::SecurityGroupIngress")).length, 0);
  template.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 0);
  const policies = Object.values(template.findResources("AWS::IAM::Policy"));
  const statements = policies.flatMap(policy => policy.Properties.PolicyDocument.Statement);
  assert.ok(statements.some(statement =>
    JSON.stringify(statement.Action) === JSON.stringify([
      "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem",
    ]) && JSON.stringify(statement.Resource).includes("fixture-sessions"),
  ));
  const updateService = statements.find(statement =>
    statement.Action === "ecs:UpdateService",
  );
  assert.ok(updateService, "Express provisioning must be allowed to update its ECS services");
  assert.equal(updateService.Resource.length, 2);
  assert.ok(JSON.stringify(updateService.Resource).includes("agora-express-dev/agora-backend-dev"));
  assert.ok(JSON.stringify(updateService.Resource).includes("agora-express-dev/agora-web-dev"));
  assert.ok(!JSON.stringify(updateService.Resource).includes("*"));
  const rollbackAlarms = statements.find(statement =>
    Array.isArray(statement.Action) && statement.Action.includes("cloudwatch:DeleteAlarms"),
  );
  assert.ok(rollbackAlarms, "Express must be able to clean up its rollback alarms");
  assert.equal(rollbackAlarms.Resource.length, 2);
  assert.ok(!JSON.stringify(rollbackAlarms.Resource).includes("*"));
  assert.ok(services.Web.DependsOn.includes("Backend"),
    "Provision shared Express infrastructure sequentially");
  const invalidApp = new cdk.App({ outdir: path.join(outdir, "invalid") });
  for (const url of ["http://api.example.test", "https://user:pass@example.test", "https://api.example.test/path"]) {
    assert.throws(() => new ExpressPortalStack(invalidApp, `Invalid${invalidApp.node.children.length}`, {
      ...props, backendPublicUrl: url,
    }), /HTTPS origins/);
  }
  console.log("Express portal TLS configuration, role separation and authentication assertions passed (offline)");
} finally {
  fs.rmSync(outdir, { recursive: true, force: true });
}
