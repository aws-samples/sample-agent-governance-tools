#!/usr/bin/env node
import * as fs from "node:fs";
import * as cdk from "aws-cdk-lib";
import { ExpressPortalStack } from "../lib/express-portal-stack";
import { pickPortalBackendEnv } from "../lib/portal-env";

const configPath = process.env.AGORA_PORTAL_CONFIG;
if (!configPath) throw new Error("AGORA_PORTAL_CONFIG must name a deployment configuration JSON file");
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
for (const key of [
  "account", "region", "apiRoleArn", "sessionTableName", "builtinExecutionRoleArn",
  "builtinRecordingBucket", "agentSharedPolicyArn", "agentPermissionsBoundaryArn",
]) {
  if (typeof config[key] !== "string" || !config[key]) throw new Error(`Missing ${key}`);
}
if (!["dev", "prod"].includes(config.stage)) throw new Error("stage must be dev or prod");
const app = new cdk.App();
const webKeys = [
  "AGORA_AUTH_REGION", "AGORA_AUTH_COGNITO_CLIENT_ID", "AGORA_AUTH_COGNITO_USER_POOL_ID",
  "AGORA_AUTH_COGNITO_DOMAIN", "AGORA_AUTH_SESSION_TABLE",
];
const webEnv: Record<string, string> = {};
for (const key of webKeys) {
  if (!config.webEnv?.[key]) throw new Error(`Missing webEnv.${key}`);
  webEnv[key] = config.webEnv[key];
}
new ExpressPortalStack(app, `AgoraPortalExpress-${config.stage}`, {
  ...config,
  env: { account: config.account, region: config.region },
  backendTaskRoleArn: config.apiRoleArn,
  backendEnv: pickPortalBackendEnv(config.backendEnv),
  webEnv,
  m2OAuthGatewayMode: "ENFORCE",
  forceTraceSampling: false,
  backendPublicUrl: config.backendPublicUrl ?? "https://placeholder.invalid",
  webBaseUrl: config.webBaseUrl ?? "https://placeholder.invalid",
});
