import { Duration, RemovalPolicy } from "aws-cdk-lib";
import * as s3 from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";

/** Private, bounded audit storage; never log delivery back into itself. */
export function createAccessLogsBucket(scope: Construct, id: string): s3.Bucket {
  const logsScope = new Construct(scope, id);
  // Scope this flag to the new destination instead of changing existing resources.
  logsScope.node.setContext("@aws-cdk/aws-s3:serverAccessLogsUseBucketPolicy", true);
  return new s3.Bucket(logsScope, "Bucket", {
    encryption: s3.BucketEncryption.S3_MANAGED,
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
    enforceSSL: true,
    versioned: true,
    lifecycleRules: [{
      expiration: Duration.days(90),
      noncurrentVersionExpiration: Duration.days(30),
      abortIncompleteMultipartUploadAfter: Duration.days(7),
    }],
    removalPolicy: RemovalPolicy.RETAIN,
  });
}
