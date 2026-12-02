import * as cdk from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import { Construct } from "constructs";

/** Manual approval, category and overlap records. No scanner execution resources. */
export class GovernanceStorageStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: cdk.StackProps & {
    stage: "dev" | "prod"; apiExecutionRole: iam.IRole;
  }) {
    super(scope, id, props);
    // Keep GovTable's construct ID and physical name for existing installations.
    const table = new dynamodb.Table(this, "GovTable", {
      tableName: `AgoraGov-${props.stage}`,
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    table.grantReadWriteData(props.apiExecutionRole);
    new cdk.CfnOutput(this, "GovTableName", { value: table.tableName });
  }
}
