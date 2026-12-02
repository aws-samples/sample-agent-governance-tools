import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as codebuild from "aws-cdk-lib/aws-codebuild";
import { Construct } from "constructs";

/** Worker maximum permissions. Principal tags are assigned only by the API. */
export function createBuildBoundary(
  scope: Construct, stage: string, artifacts: s3.IBucket, tooling: s3.IBucket,
): iam.ManagedPolicy {
  const stack = cdk.Stack.of(scope);
  const buildId = "${aws:PrincipalTag/BuildId}";
  const sourceBucket = "${aws:PrincipalTag/SourceBucket}";
  const sourcePrefix = "${aws:PrincipalTag/SourcePrefix}";
  return new iam.ManagedPolicy(scope, "BuildWorkerBoundary", {
    managedPolicyName: `agora-build-boundary-${stage}`,
    statements: [
      new iam.PolicyStatement({
        actions: ["s3:GetObjectVersion"],
        resources: [`arn:${stack.partition}:s3:::${sourceBucket}/${sourcePrefix}*`],
      }),
      new iam.PolicyStatement({
        actions: ["s3:GetObject"], resources: [tooling.arnForObjects("_tooling/*")],
      }),
      new iam.PolicyStatement({
        actions: ["s3:ListBucket"], resources: [tooling.bucketArn],
        conditions: { StringLike: { "s3:prefix": ["_tooling/*"] } },
      }),
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"],
        resources: [artifacts.arnForObjects(`_build/${buildId}/output/*`)],
      }),
      new iam.PolicyStatement({ actions: ["ecr:GetAuthorizationToken"], resources: ["*"] }),
      new iam.PolicyStatement({
        actions: [
          "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage",
          "ecr:PutImage", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload",
        ],
        resources: [
          `arn:${stack.partition}:ecr:${stack.region}:${stack.account}:repository/agora-build-${stage}/${buildId}`,
        ],
      }),
      new iam.PolicyStatement({
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [
          `arn:${stack.partition}:logs:${stack.region}:${stack.account}:log-group:/agora/build/${stage}/${buildId}:log-stream:*`,
        ],
      }),
    ],
  });
}

export function grantBuildControl(
  scope: Construct, stage: string, api: iam.IRole | undefined,
  project: codebuild.IProject, boundary: iam.IManagedPolicy,
): void {
  if (!api) return;
  const stack = cdk.Stack.of(scope);
  const roles = `arn:${stack.partition}:iam::${stack.account}:role/agora/build/${stage}/*`;
  api.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: ["iam:CreateRole"], resources: [roles],
    conditions: { StringEquals: { "iam:PermissionsBoundary": boundary.managedPolicyArn } },
  }));
  api.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: ["iam:TagRole", "iam:GetRole", "iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:DeleteRole"],
    resources: [roles],
  }));
  api.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: ["iam:PassRole"], resources: [roles],
    conditions: { StringEquals: { "iam:PassedToService": "codebuild.amazonaws.com" } },
  }));
  api.addToPrincipalPolicy(new iam.PolicyStatement({
    // BatchGetBuilds authorizes against the project ARN (not a build ARN).
    actions: ["codebuild:StartBuild", "codebuild:BatchGetProjects", "codebuild:BatchGetBuilds"],
    resources: [project.projectArn],
  }));
  api.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: ["ecr:CreateRepository", "ecr:DescribeRepositories", "ecr:DescribeImages", "ecr:TagResource",
              "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:SetRepositoryPolicy"],
    resources: [`arn:${stack.partition}:ecr:${stack.region}:${stack.account}:repository/agora-build-${stage}/*`],
  }));
  api.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: ["logs:CreateLogGroup", "logs:PutRetentionPolicy", "logs:TagResource"],
    resources: [`arn:${stack.partition}:logs:${stack.region}:${stack.account}:log-group:/agora/build/${stage}/*`],
  }));
}
