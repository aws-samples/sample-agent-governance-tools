import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { CatalogStorageStack } from "../lib/catalog-storage-stack";
import { RuntimeDeployStack } from "../lib/runtime-deploy-stack";

for (const stage of ["dev", "prod"] as const) {
  const app = new cdk.App({ outdir: fs.mkdtempSync(path.join(os.tmpdir(), "agora-access-logs-")) });
  const env = { account: "123456789012", region: "us-east-1" };
  const storage = new CatalogStorageStack(app, "LogStorage", { stage, env });
  const runtime = new RuntimeDeployStack(app, "LogRuntime", {
    stage, env, apiExecutionRole: storage.apiExecutionRole,
  });
  const storageTemplate = Template.fromStack(storage);
  const roleId = storage.getLogicalId(storage.apiExecutionRole.node.defaultChild as cdk.CfnResource);
  const apiStatements = Object.values(storageTemplate.findResources("AWS::IAM::Policy"))
    .filter(policy => policy.Properties.Roles?.some((role: any) => role.Ref === roleId))
    .flatMap(policy => policy.Properties.PolicyDocument.Statement);
  const forbidden = new Set([
    "logs:CreateDelivery", "logs:PutDeliverySource", "logs:PutDeliveryDestination",
    "logs:TagResource", "logs:PutResourcePolicy", "xray:PutResourcePolicy",
    "bedrock-agentcore:CreateBrowser", "bedrock-agentcore:CreateCodeInterpreter",
  ]);
  for (const statement of apiStatements) {
    const actions = [statement.Action].flat();
    assert.ok(!actions.some((action: string) => forbidden.has(action)),
      "Disabled builtins must not grant delivery/resource creation or retagging");
    if (actions.some((action: string) => [
      "logs:DeleteDelivery", "logs:DeleteDeliverySource",
      "bedrock-agentcore:DeleteBrowser", "bedrock-agentcore:DeleteCodeInterpreter",
    ].includes(action))) {
      assert.notEqual(statement.Resource, "*");
      assert.ok(![statement.Resource].flat().includes("*"));
      assert.equal(statement.Condition.StringEquals["aws:ResourceTag/agora:stage"], stage);
      assert.equal(statement.Condition.StringEquals["aws:RequestedRegion"], env.region);
      assert.equal(statement.Condition.StringEquals["aws:PrincipalAccount"], env.account);
    }
    if (actions.includes("logs:DeleteDeliverySource")) {
      assert.ok(JSON.stringify(statement.Resource).includes("delivery-source:agora-browser-*"));
      assert.ok(JSON.stringify(statement.Resource).includes("delivery-source:agora-ci-*"));
    }
  }
  assert.ok(!apiStatements.some(statement => statement.Sid === "PassBuiltinToolExecutionRole"));
  for (const [stack, expectedPrefixes] of [
    [storage, ["source/"]],
    [runtime, ["artifacts/", "tooling/", "recordings/"]],
  ] as const) {
    const template = Template.fromStack(stack);
    const buckets = template.findResources("AWS::S3::Bucket");
    const sources = Object.entries(buckets).filter(([, b]) => b.Properties.LoggingConfiguration);
    assert.deepEqual(
      sources.map(([, b]) => b.Properties.LoggingConfiguration.LogFilePrefix).sort(),
      [...expectedPrefixes].sort(),
    );
    const sinks = Object.entries(buckets).filter(([, b]) => !b.Properties.LoggingConfiguration);
    assert.equal(sinks.length, 1, "A dedicated sink must not log to itself");
    const [sinkId, sink] = sinks[0];
    assert.equal(sink.DeletionPolicy, "Retain");
    assert.equal(sink.UpdateReplacePolicy, "Retain");
    assert.deepEqual(sink.Properties.OwnershipControls.Rules,
      [{ ObjectOwnership: "BucketOwnerEnforced" }]);
    assert.equal(sink.Properties.BucketEncryption.ServerSideEncryptionConfiguration[0]
      .ServerSideEncryptionByDefault.SSEAlgorithm, "AES256");
    assert.equal(sink.Properties.VersioningConfiguration.Status, "Enabled");
    const lifecycle = sink.Properties.LifecycleConfiguration.Rules[0];
    assert.equal(lifecycle.ExpirationInDays, 90);
    assert.equal(lifecycle.NoncurrentVersionExpiration.NoncurrentDays, 30);
    assert.ok(Object.values(sink.Properties.PublicAccessBlockConfiguration).every(v => v === true));
    assert.equal(sink.Properties.AccessControl, undefined, "Log delivery uses policy, not ACLs");

    const policies = Object.values(template.findResources("AWS::S3::BucketPolicy"));
    const policy = policies.find(p => p.Properties.Bucket.Ref === sinkId);
    assert.ok(policy, "The destination requires a scoped delivery policy");
    const statements = policy.Properties.PolicyDocument.Statement;
    const deliveries = statements.filter((s: any) => s.Effect === "Allow");
    assert.equal(deliveries.length, sources.length);
    for (const [sourceId, source] of sources) {
      assert.deepEqual(source.Properties.LoggingConfiguration.DestinationBucketName, { Ref: sinkId });
      const delivery = deliveries.find((s: any) =>
        s.Condition?.ArnLike?.["aws:SourceArn"]?.["Fn::GetAtt"]?.[0] === sourceId);
      assert.ok(delivery, "Every source must have its own delivery condition");
      assert.equal(delivery.Action, "s3:PutObject");
      assert.deepEqual(delivery.Principal, { Service: "logging.s3.amazonaws.com" });
      assert.equal(delivery.Condition.StringEquals["aws:SourceAccount"], env.account);
      assert.ok(JSON.stringify(delivery.Resource).includes(
        source.Properties.LoggingConfiguration.LogFilePrefix + "*"));
    }
    assert.ok(statements.some((s: any) =>
      s.Effect === "Deny" && s.Condition?.Bool?.["aws:SecureTransport"] === "false"));
  }
}
console.log("Private S3 log delivery and retention verified for dev/prod (offline synth)");
