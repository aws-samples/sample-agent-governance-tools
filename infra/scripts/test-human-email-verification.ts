import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import { Template } from "aws-cdk-lib/assertions";
import { IdentityStack } from "../lib/identity-stack";

const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-email-verification-"));
try {
  const env = { account: "123456789012", region: "us-east-1" };
  const app = new cdk.App({ outdir });
  const api = new cdk.Stack(app, "ApiFixture", { env });
  const role = new iam.Role(api, "ApiRole", {
    assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
  });
  const stack = new IdentityStack(app, "IdentityFixture", {
    stage: "dev", env, apiExecutionRole: role,
  });
  const template = Template.fromStack(stack);
  template.resourceCountIs("AWS::Cognito::UserPool", 1);
  template.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    AutoVerifiedAttributes: ["email"],
    UserAttributeUpdateSettings: {
      AttributesRequireVerificationBeforeUpdate: ["email"],
    },
  });
  const pools = template.findResources("AWS::Cognito::UserPool");
  const pool = Object.values(pools)[0];
  const email = pool.Properties.Schema.find((attribute: { Name: string }) => attribute.Name === "email");
  assert.equal(email.Required, true);
  assert.equal(email.Mutable, true, "Verified email updates remain supported");
  console.log("Human pool preserves email until verified; admin-only signup and mutable email retained.");
} finally {
  fs.rmSync(outdir, { recursive: true, force: true });
}
