import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";
import type { PortalStackProps } from "./portal-stack";
import { hostedBackendEnvironment } from "./portal-runtime-env";

export interface ExpressPortalStackProps extends Omit<PortalStackProps, "backendTaskRole"> {
  readonly backendTaskRoleArn: string;
  /** Read the AWS-managed service endpoints after initial provisioning, then update. */
  readonly backendPublicUrl: string;
  readonly webBaseUrl: string;
}

function httpsOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Express portal endpoints must be HTTPS origins without credentials");
  }
  return url.origin;
}

/** ECS-hosted portal with AWS-managed HTTPS listeners; no custom DNS prerequisite.
 *
 * Endpoint discovery is a two-pass deployment. Before configuration is complete,
 * placeholder.invalid keeps login/callback routing unusable. Upload test assets
 * only after endpoint readback, configuration update, and anonymous-denial checks.
 */
export class ExpressPortalStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ExpressPortalStackProps) {
    super(scope, id, props);
    const backendUrl = httpsOrigin(props.backendPublicUrl);
    const webUrl = httpsOrigin(props.webBaseUrl);
    const backendRole = iam.Role.fromRoleArn(this, "ApiRole", props.backendTaskRoleArn, {
      mutable: false,
    });
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2, natGateways: 0,
      subnetConfiguration: [{ name: "public", subnetType: ec2.SubnetType.PUBLIC }],
    });
    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc, clusterName: `agora-express-${props.stage}`,
    });
    const infrastructure = new iam.Role(this, "InfrastructureRole", {
      assumedBy: new iam.ServicePrincipal("ecs.amazonaws.com"),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName(
        "service-role/AmazonECSInfrastructureRoleforExpressGatewayServices",
      )],
    });
    // Express provisioning calls UpdateService with this role. The managed
    // policy does not currently include that action (confirmed by CloudTrail).
    // Keep the supplement scoped to these two services and their rollback alarms.
    const serviceNames = ["backend", "web"].map(name => `agora-${name}-${props.stage}`);
    infrastructure.addToPolicy(new iam.PolicyStatement({
      actions: ["ecs:UpdateService"],
      resources: serviceNames.map(name => this.formatArn({
        service: "ecs", resource: "service",
        resourceName: `agora-express-${props.stage}/${name}`,
        arnFormat: cdk.ArnFormat.SLASH_RESOURCE_NAME,
      })),
    }));
    infrastructure.addToPolicy(new iam.PolicyStatement({
      actions: ["cloudwatch:DescribeAlarms", "cloudwatch:DeleteAlarms"],
      resources: serviceNames.map(name => this.formatArn({
        service: "cloudwatch", resource: "alarm",
        resourceName: `agora-express-${props.stage}/${name}/RollbackAlarm`,
        arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
      })),
    }));
    const webRole = new iam.Role(this, "WebRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
    });
    webRole.addToPolicy(new iam.PolicyStatement({
      actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"],
      resources: [this.formatArn({
        service: "dynamodb", resource: "table", resourceName: props.sessionTableName,
      })],
    }));
    const backendEnv = {
      ...hostedBackendEnvironment({ ...props, backendTaskRole: backendRole }),
      AGORA_WEB_BASE_URL: webUrl,
    };
    // Express Mode terminates TLS at its ALB. The container hop stays inside
    // the VPC and is limited to the Express-managed load-balancer security group.
    const service = (
      name: string, directory: string, port: number, healthPath: string,
      role: iam.IRole, environment: Record<string, string>,
    ) => {
      const image = new ecrAssets.DockerImageAsset(this, `${name}Image`, {
        directory: path.join(__dirname, "..", "..", directory),
        platform: ecrAssets.Platform.LINUX_AMD64,
      });
      const logGroup = new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      });
      const execution = new iam.Role(this, `${name}ExecutionRole`, {
        assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      });
      image.repository.grantPull(execution);
      logGroup.grantWrite(execution);
      const gateway = new ecs.CfnExpressGatewayService(this, name, {
        serviceName: `agora-${name.toLowerCase()}-${props.stage}`,
        cluster: cluster.clusterArn,
        infrastructureRoleArn: infrastructure.roleArn,
        executionRoleArn: execution.roleArn,
        taskRoleArn: role.roleArn,
        cpu: "1024", memory: "2048",
        healthCheckPath: healthPath,
        networkConfiguration: { subnets: vpc.publicSubnets.map(subnet => subnet.subnetId) },
        scalingTarget: { minTaskCount: 1, maxTaskCount: 1 },
        primaryContainer: {
          image: image.imageUri, containerPort: port,
          environment: Object.entries(environment).map(([key, value]) => ({ name: key, value })),
          awsLogsConfiguration: { logGroup: logGroup.logGroupName, logStreamPrefix: name },
        },
      });
      gateway.node.addDependency(execution);
      gateway.node.addDependency(infrastructure);
      new cdk.CfnOutput(this, `${name}Service`, { value: gateway.ref });
      return gateway;
    };
    const backendService = service("Backend", "api", 9100, "/api/health", backendRole, backendEnv);
    const webService = service("Web", "web", 3000, "/login", webRole, {
      ...props.webEnv, AGORA_WEB_AUTH_MODE: "cognito",
      AGORA_API_URL: backendUrl, AGORA_WEB_BASE_URL: webUrl,
    });
    // Express services share load-balancer infrastructure. Avoid concurrent
    // first-time provisioning of that infrastructure and service-linked roles.
    webService.addResourceDependency(backendService);
    new cdk.CfnOutput(this, "ClusterArn", { value: cluster.clusterArn });
    new cdk.CfnOutput(this, "ConfiguredBackendUrl", { value: backendUrl });
    new cdk.CfnOutput(this, "ConfiguredWebUrl", { value: webUrl });
  }
}
