#!/usr/bin/env python3
"""Read this deployment's CloudFormation outputs into a credential-free portal config."""
import argparse
import json
from pathlib import Path

import boto3

parser = argparse.ArgumentParser()
parser.add_argument("--profile", required=True)
parser.add_argument("--account", required=True)
parser.add_argument("--region", default="us-east-1")
parser.add_argument("--stage", choices=("dev", "prod"), default="dev")
parser.add_argument("--registry-id", required=True)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
session = boto3.Session(profile_name=args.profile, region_name=args.region)
if session.client("sts").get_caller_identity()["Account"] != args.account:
    raise SystemExit("Caller account does not match --account")
cloudformation = session.client("cloudformation")


def outputs(name):
    stack = cloudformation.describe_stacks(StackName=f"{name}-{args.stage}")["Stacks"][0]
    if stack["StackStatus"] not in ("CREATE_COMPLETE", "UPDATE_COMPLETE"):
        raise RuntimeError(f"{name}: {stack['StackStatus']}; configuration is not ready")
    return {entry["OutputKey"]: entry["OutputValue"] for entry in stack["Outputs"]}


catalog = outputs("AgoraCatalogStorage")
identity = outputs("AgoraIdentity")
runtime = outputs("AgoraRuntimeDeploy")
governance = outputs("AgoraGovernanceScanTools")
authorization = outputs("AgoraRuntimeAuthorization")
resources = cloudformation.list_stack_resources(
    StackName=f"AgoraCatalogStorage-{args.stage}",
)["StackResourceSummaries"]
role_name = next(item["PhysicalResourceId"] for item in resources
                 if item["LogicalResourceId"] == "ApiExecutionRole6C67842D")
role_arn = session.client("iam").get_role(RoleName=role_name)["Role"]["Arn"]
backend = {
    "AGORA_STAGE": args.stage, "AGORA_REGION": "us-east-1",
    "AGORA_REGISTRY_NAMESPACE": "agent-registry", "AGORA_REGISTRY_ID": args.registry_id,
    "AGORA_TABLE_NAME": catalog["CatalogTableName"],
    "AGORA_BUCKET_NAME": catalog["ArtifactsBucketName"],
    "AGORA_SOURCE_REGION": args.region,
    "AGORA_IDENTITY_TABLE": identity["IdentityDataTableName"],
    "AGORA_IDENTITY_REGION": args.region,
    "AGORA_AUTH_COGNITO_ISSUER": identity["HumanCognitoIssuer"],
    "AGORA_AUTH_COGNITO_CLIENT_ID": identity["HumanCognitoClientId"],
    "AGORA_DEPLOY_REGION": args.region,
    "AGORA_DEPLOY_GATEWAY_ID": catalog["M2OAuthGatewayId"],
    "AGORA_DEPLOY_JOBS_TABLE": runtime["DeployJobsTable"],
    "AGORA_DEPLOY_EXEC_ROLE_ARN": runtime["LambdaExecRoleArn"],
    "AGORA_DEPLOY_AGENT_EXEC_ROLE_ARN": runtime["AgentRuntimeExecRoleArn"],
    "AGORA_DEPLOY_ECR_URI": runtime["EcrUri"],
    "AGORA_DEPLOY_CODEBUILD_PROJECT": runtime["CodeBuildProject"],
    "AGORA_DEPLOY_ARTIFACT_BUCKET": runtime["ArtifactBucket"],
    "AGORA_DEPLOY_COGNITO_DISCOVERY_URL": runtime["CognitoDiscoveryUrl"],
    "AGORA_DEPLOY_COGNITO_CLIENT_ID": runtime["CognitoClientId"],
    "AGORA_DEPLOY_COGNITO_HUMAN_CLIENT_ID": identity["HumanCognitoClientId"],
    "AGORA_DEPLOY_COGNITO_SCOPE": f"https://agora-mcp-{args.stage}/invoke",
    "AGORA_DEPLOY_COGNITO_TOKEN_URL": runtime["CognitoTokenUrl"],
    "AGORA_RUNTIME_AUTHORIZATION_URL": authorization["RuntimeAuthorizationUrl"],
    "AGORA_M2_OAUTH_COGNITO_USER_POOL_ID": identity["HumanUserPoolId"],
    "AGORA_M2_OAUTH_DISCOVERY_URL": catalog["M2OAuthDiscoveryUrl"],
    "AGORA_M2_OAUTH_TOKEN_URL": identity["HumanCognitoDomain"] + "/oauth2/token",
    "AGORA_M2_OAUTH_SCOPE": catalog["M2OAuthScope"],
    "AGORA_M2_OAUTH_GATEWAY_ID": catalog["M2OAuthGatewayId"],
    "AGORA_M2_OAUTH_GATEWAY_URL": catalog["M2OAuthGatewayUrl"],
    "AGORA_M2_OAUTH_GATEWAY_ARN": catalog["M2OAuthGatewayArn"],
    "AGORA_M2_OAUTH_POLICY_ENGINE_ARN": catalog["M2OAuthPolicyEngineArn"],
    "AGORA_GOV_TABLE": governance["GovTableName"],
}
config = {
    "account": args.account, "region": args.region, "stage": args.stage,
    "apiRoleArn": role_arn,
    "sessionTableName": identity["HumanAuthSessionTableName"],
    "builtinExecutionRoleArn": runtime["BuiltinToolExecRoleArn"],
    "builtinRecordingBucket": runtime["BuiltinRecordingBucket"],
    "agentSharedPolicyArn": runtime["AgentRuntimeSharedPolicyArn"],
    "agentPermissionsBoundaryArn": runtime["PermissionBoundaryArn"],
    "backendEnv": backend,
    "webEnv": {
        "AGORA_AUTH_REGION": args.region,
        "AGORA_AUTH_COGNITO_CLIENT_ID": identity["HumanCognitoClientId"],
        "AGORA_AUTH_COGNITO_USER_POOL_ID": identity["HumanUserPoolId"],
        "AGORA_AUTH_COGNITO_DOMAIN": identity["HumanCognitoDomain"],
        "AGORA_AUTH_SESSION_TABLE": identity["HumanAuthSessionTableName"],
    },
}
# Preserve endpoint readbacks when refreshing only the shared AWS coordinates.
if args.output.exists():
    previous = json.loads(args.output.read_text())
    if any(previous.get(key) != config[key] for key in ("account", "region", "stage")):
        raise SystemExit("Existing configuration belongs to a different deployment")
    for key in ("backendPublicUrl", "webBaseUrl"):
        if key in previous:
            config[key] = previous[key]
args.output.write_text(json.dumps(config, indent=2) + "\n")
print(f"Saved configuration without credential values: {args.output}")
