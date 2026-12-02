import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as s3 from "aws-cdk-lib/aws-s3";
import { RuntimeAuthorizationStack } from "../lib/runtime-authorization-stack";

function resolvePartition(value: unknown): any {
  if (Array.isArray(value)) return value.map(resolvePartition);
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (object.Ref === "AWS::Partition") return "aws";
    if ("Fn::Join" in object) {
      const [separator, parts] = object["Fn::Join"] as [string, unknown[]];
      const resolved = parts.map(resolvePartition);
      assert.ok(resolved.every(part => typeof part === "string"));
      return resolved.join(separator);
    }
    return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, resolvePartition(item)]));
  }
  return value;
}

const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-authorizer-test-"));
try {
  const app = new cdk.App({ outdir });
  const env = { account: "123456789012", region: "us-east-1" };
  const fixtures = new cdk.Stack(app, "Fixtures", { env });
  new iam.Role(fixtures, "ApiRole", {
    assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
  });
  const props = {
    stage: "dev" as const, env,
    catalogTable: dynamodb.Table.fromTableName(fixtures, "Catalog", "fixture-catalog"),
    identityDataTable: dynamodb.Table.fromTableName(fixtures, "Identity", "fixture-identity"),
    artifactsBucket: s3.Bucket.fromBucketName(fixtures, "Source", "fixture-source"),
    registryId: "fixture-registry",
    workloadCognitoDiscoveryUrl: "https://issuer.example/.well-known/openid-configuration",
    workloadCognitoClientId: "fixture-client",
    workloadCognitoScope: "agora/authorize",
    // No asset bundling, dependency downloads, context lookups, or AWS calls.
    code: lambda.Code.fromInline("def handler(event, context): return {}"),
  };
  const evidence: Record<string, unknown> = {};
  const stacks = ["agent-registry", "bedrock-agentcore"].map(namespace => ({
    namespace,
    stack: new RuntimeAuthorizationStack(app, namespace, {
      ...props, registryNamespace: namespace,
    }),
  }));
  for (const { namespace, stack } of stacks) {
    const template = Template.fromStack(stack);
    const roles = template.findResources("AWS::IAM::Role");
    assert.equal(Object.keys(roles).length, 1);
    const [roleId, role] = Object.entries(roles)[0];
    assert.equal(role.Properties.ManagedPolicyArns, undefined);
    assert.deepEqual(role.Properties.AssumeRolePolicyDocument.Statement, [{
      Action: "sts:AssumeRole", Effect: "Allow",
      Principal: { Service: "lambda.amazonaws.com" },
    }]);
    const fn = Object.values(template.findResources("AWS::Lambda::Function"))[0];
    assert.deepEqual(fn.Properties.Role, { "Fn::GetAtt": [roleId, "Arn"] });
    assert.equal(fn.Properties.Environment.Variables.AGORA_AUTHORIZATION_MODE, "agent_policy");
    template.hasResourceProperties("AWS::Lambda::Url", { AuthType: "AWS_IAM" });
    template.hasResourceProperties("AWS::Lambda::Permission", {
      Action: "lambda:InvokeFunctionUrl", Principal: env.account,
      FunctionUrlAuthType: "AWS_IAM",
    });
    template.hasResourceProperties("AWS::Lambda::Permission", {
      Action: "lambda:InvokeFunction", Principal: env.account,
      InvokedViaFunctionUrl: true,
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    assert.equal(policies.length, 1);
    assert.deepEqual(policies[0].Properties.Roles, [{ Ref: roleId }]);
    const statements = resolvePartition(policies[0].Properties.PolicyDocument.Statement);
    assert.equal(statements.length, 6);
    const identityArn = `arn:aws:dynamodb:us-east-1:${env.account}:table/fixture-identity`;
    const catalogArn = `arn:aws:dynamodb:us-east-1:${env.account}:table/fixture-catalog`;
    const expected = [
      ["ReadAuthorizationLedger", "dynamodb:GetItem", identityArn, ["AGENT#*", "DELEGATION#*"]],
      ["WriteNonceAndAudit", "dynamodb:PutItem", identityArn, ["WORKLOAD#*", "INVOCATION#*"]],
      ["ReadRegistryAux", "dynamodb:GetItem", catalogArn, ["AUX#*"]],
    ] as const;
    for (const [sid, action, resource, keys] of expected) {
      assert.deepEqual(statements.find((s: { Sid: string }) => s.Sid === sid), {
        Sid: sid, Effect: "Allow", Action: action, Resource: resource,
        Condition: {
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": keys },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      });
    }
    const registry = statements.find((s: { Sid: string }) => s.Sid === "ReadConfiguredRegistryRecords");
    const registryArn = `arn:aws:${namespace}:us-east-1:${env.account}:registry/fixture-registry`;
    assert.deepEqual(registry, {
      Sid: "ReadConfiguredRegistryRecords", Effect: "Allow",
      Action: `${namespace}:GetRegistryRecord`,
      Resource: namespace === "agent-registry"
        ? `${registryArn}/record/*`
        : [registryArn, `${registryArn}/record/*`],
    });
    const groupArn = `arn:aws:logs:us-east-1:${env.account}:log-group:/aws/lambda/agora-runtime-authorizer-dev`;
    assert.deepEqual(statements.find((s: { Sid: string }) => s.Sid === "CreateOwnLogGroup"), {
      Sid: "CreateOwnLogGroup", Effect: "Allow", Action: "logs:CreateLogGroup", Resource: groupArn,
    });
    assert.deepEqual(statements.find((s: { Sid: string }) => s.Sid === "WriteOwnLogs"), {
      Sid: "WriteOwnLogs", Effect: "Allow",
      Action: ["logs:CreateLogStream", "logs:PutLogEvents"], Resource: `${groupArn}:log-stream:*`,
    });
    evidence[namespace] = resolvePartition(policies[0].Properties.PolicyDocument);
  }
  const invalidApp = new cdk.App({ outdir: path.join(outdir, "invalid") });
  for (const registryId of ["", "*", "fixture?", "fixture/other", " fixture "]) {
    assert.throws(() => new RuntimeAuthorizationStack(invalidApp, `Invalid${invalidApp.node.children.length}`, {
      ...props, registryId, registryNamespace: "agent-registry",
    }), /registryId/);
  }
  assert.throws(() => new RuntimeAuthorizationStack(invalidApp, "InvalidNamespace", {
    ...props, registryNamespace: "other-service",
  }), /namespace/);
  if (process.argv[2]) {
    fs.writeFileSync(process.argv[2], JSON.stringify(evidence, null, 2) + "\n");
  }
  console.log("Runtime authorization role and IAM Function URL assertions passed (offline, both namespaces)");
} finally {
  fs.rmSync(outdir, { recursive: true, force: true });
}
