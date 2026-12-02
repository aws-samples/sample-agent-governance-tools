"""Job-bound CodeBuild execution and immutable artifact promotion.

Only the API owns this journal and final releases. A worker can read its bound
source and trusted tooling, write its output, and push its own immutable image.
No untrusted exported variable chooses an S3 key, repository, role, or project.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from dataclasses import asdict
from datetime import datetime, timezone

from .models import BuildArtifact, SourceRef
from .port import BuildStatus

_log = logging.getLogger(__name__)
TOOLS_JSON_MAX_BYTES = 256 * 1024
RESERVATION_GRACE_SECONDS = 15 * 60


class BuildReservationActive(RuntimeError):
    """Another actor is preparing/submitting this job; observe without changing it."""


class BuildReadbackRequired(RuntimeError):
    """A durable reservation exists; never submit this job again automatically."""


def _error_code(exc):
    return getattr(exc, "response", {}).get("Error", {}).get("Code")


class BuildJournal:
    def __init__(self, table):
        self.table = table

    def get(self, job_id):
        return self.table.get_item(
            Key={"PK": "BUILD#" + job_id}, ConsistentRead=True,
        ).get("Item")

    def reserve(self, binding):
        try:
            self.table.put_item(
                Item={"PK": "BUILD#" + binding["job_id"], "binding": binding,
                      "state": "PREPARING",
                      "reservation_deadline": int(time.time()) + RESERVATION_GRACE_SECONDS,
                      "created_at": datetime.now(timezone.utc).isoformat()},
                ConditionExpression="attribute_not_exists(PK)",
            )
            return True
        except Exception as exc:
            if _error_code(exc) == "ConditionalCheckFailedException":
                return False
            raise

    def update(self, job_id, **values):
        names = {f"#n{i}": name for i, name in enumerate(values)}
        vals = {f":v{i}": value for i, value in enumerate(values.values())}
        self.table.update_item(
            Key={"PK": "BUILD#" + job_id},
            UpdateExpression="SET " + ", ".join(
                f"#n{i} = :v{i}" for i in range(len(values))
            ),
            ExpressionAttributeNames=names, ExpressionAttributeValues=vals,
            ConditionExpression="attribute_exists(PK)",
        )

    def publish(self, job_id, artifact):
        result = self.table.update_item(
            Key={"PK": "BUILD#" + job_id},
            UpdateExpression="SET artifact = if_not_exists(artifact, :artifact)",
            ExpressionAttributeValues={":artifact": asdict(artifact)},
            ConditionExpression="attribute_exists(build_id)",
            ReturnValues="ALL_NEW",
        )
        return BuildArtifact(**result["Attributes"]["artifact"])


def worker_policy(binding):
    source = f"arn:{binding['partition']}:s3:::{binding['source_bucket']}"
    output = f"arn:{binding['partition']}:s3:::{binding['artifact_bucket']}"
    tooling = binding["tooling_s3"][5:].split("/", 1)
    tooling_arn = f"arn:{binding['partition']}:s3:::{tooling[0]}"
    return {"Version": "2012-10-17", "Statement": [
        {"Effect": "Allow", "Action": ["s3:GetObjectVersion"],
         "Resource": [source + "/" + binding["source_ref"]["s3_prefix"] + "*"]},
        {"Effect": "Allow", "Action": ["s3:GetObject"],
         "Resource": [tooling_arn + "/" + tooling[1].rstrip("/") + "/*"]},
        {"Effect": "Allow", "Action": ["s3:ListBucket"],
         "Resource": [tooling_arn],
         "Condition": {"StringLike": {"s3:prefix": [tooling[1].rstrip("/") + "/*"]}}},
        {"Effect": "Allow", "Action": ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"],
         "Resource": [output + "/" + binding["output_prefix"] + "*"]},
        {"Effect": "Allow", "Action": ["ecr:GetAuthorizationToken"], "Resource": "*"},
        {"Effect": "Allow", "Action": [
            "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer",
            "ecr:BatchGetImage", "ecr:PutImage", "ecr:InitiateLayerUpload",
            "ecr:UploadLayerPart", "ecr:CompleteLayerUpload",
         ], "Resource": [binding["repository_arn"]]},
        {"Effect": "Allow", "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
         "Resource": [binding["logs_arn"] + ":log-stream:*"]},
    ]}


class IsolatedBuilds:
    def __init__(self, *, cb, iam, ecr, logs, s3, journal, project, stage,
                 region, source_bucket, source_region, artifact_bucket, sleep=None):
        self.cb, self.iam, self.ecr, self.logs, self.s3 = cb, iam, ecr, logs, s3
        self.journal = journal
        self.project, self.stage, self.region = project, stage, region
        self.source_bucket, self.source_region = source_bucket, source_region
        self.artifact_bucket = artifact_bucket
        self._sleep = sleep or time.sleep

    def start(self, job_id, source_ref: SourceRef, build_type, asset_type):
        if not (job_id and source_ref.s3_prefix and source_ref.manifest_version_id
                and re.fullmatch(r"[a-f0-9]{64}", source_ref.manifest_sha256)):
            raise ValueError("Version-bound source manifest is required.")
        if (source_ref.manifest_version_id == "null"
                or not source_ref.s3_prefix.endswith("/")
                or "/_snapshots/" not in source_ref.s3_prefix
                or ".." in source_ref.s3_prefix.split("/")
                or any(char in source_ref.s3_prefix for char in "*?[]\\")):
            raise ValueError("Source permissions require a literal immutable snapshot prefix.")
        if build_type not in ("codezip", "container") or asset_type not in ("mcp", "agent"):
            raise ValueError("Unsupported build kind.")
        existing = self.journal.get(job_id)
        if existing:
            return self._existing(existing, source_ref, build_type, asset_type)
        if self.stage not in ("dev", "prod") or self.project != f"agora-mcp-build-{self.stage}":
            raise ValueError("Build project does not match the configured stage.")
        projects = self.cb.batch_get_projects(names=[self.project]).get("projects", [])
        if len(projects) != 1 or projects[0].get("name") != self.project:
            raise ValueError("Build project identity could not be verified.")
        project = projects[0]
        arn = project["arn"].split(":", 5)
        if len(arn) != 6 or arn[2] != "codebuild" or arn[3] != self.region:
            raise ValueError("Unexpected build project ARN.")
        partition, account = arn[1], arn[4]
        if not re.fullmatch(r"\d{12}", account):
            raise ValueError("Invalid build account.")
        env = {v["name"]: v["value"] for v in project["environment"]["environmentVariables"]}
        tooling = env.get("AGORA_TOOLING_S3", "")
        if not re.fullmatch(r"s3://[a-z0-9.-]+/_tooling/?", tooling):
            raise ValueError("Trusted tooling location is unavailable.")
        digest = hashlib.sha256(job_id.encode()).hexdigest()
        role_name = f"agora-build-{self.stage}-{digest[:32]}"
        repository = f"agora-build-{self.stage}/{digest}"
        group = f"/agora/build/{self.stage}/{digest}"
        binding = {
            "job_id": job_id, "source_ref": asdict(source_ref),
            "build_type": build_type, "asset_type": asset_type,
            "partition": partition, "account": account, "region": self.region,
            "project": self.project, "project_arn": project["arn"],
            "role_name": role_name,
            "role_arn": f"arn:{partition}:iam::{account}:role/agora/build/{self.stage}/{role_name}",
            "boundary_arn": f"arn:{partition}:iam::{account}:policy/agora-build-boundary-{self.stage}",
            "repository": repository,
            "repository_arn": f"arn:{partition}:ecr:{self.region}:{account}:repository/{repository}",
            "repository_uri": f"{account}.dkr.ecr.{self.region}.amazonaws.com/{repository}",
            "logs_group": group,
            "logs_arn": f"arn:{partition}:logs:{self.region}:{account}:log-group:{group}",
            "source_bucket": self.source_bucket, "source_region": self.source_region,
            "artifact_bucket": self.artifact_bucket,
            "output_prefix": f"_build/{digest}/output/",
            "tooling_s3": tooling, "build_key": digest,
        }
        if not self.journal.reserve(binding):
            return self._existing(self.journal.get(job_id), source_ref, build_type, asset_type)
        # A reservation precedes every mutating call. Even a crash before dispatch
        # requires readback; provisioning and submitting cannot race or replay.
        try:
            trust = {"Version": "2012-10-17", "Statement": [{
                "Effect": "Allow", "Principal": {"Service": "codebuild.amazonaws.com"},
                "Action": "sts:AssumeRole", "Condition": {
                    "StringEquals": {"aws:SourceAccount": account},
                    "ArnEquals": {"aws:SourceArn": project["arn"]},
                },
            }]}
            self.iam.create_role(
                RoleName=role_name, Path=f"/agora/build/{self.stage}/",
                AssumeRolePolicyDocument=json.dumps(trust),
                PermissionsBoundary=binding["boundary_arn"],
                MaxSessionDuration=3600,
                Tags=[
                    {"Key": "BuildId", "Value": digest},
                    {"Key": "SourceBucket", "Value": self.source_bucket},
                    {"Key": "SourcePrefix", "Value": source_ref.s3_prefix},
                ],
            )
            self.iam.put_role_policy(
                RoleName=role_name, PolicyName="Job", PolicyDocument=json.dumps(worker_policy(binding)),
            )
            if build_type == "container":
                self.ecr.create_repository(
                    repositoryName=repository, imageTagMutability="IMMUTABLE",
                    imageScanningConfiguration={"scanOnPush": True},
                    encryptionConfiguration={"encryptionType": "AES256"},
                    tags=[{"Key": "BuildId", "Value": digest}],
                )
                if asset_type == "mcp":
                    self.ecr.set_repository_policy(
                        repositoryName=repository,
                        policyText=json.dumps({"Version": "2012-10-17", "Statement": [{
                            "Effect": "Allow", "Principal": {"Service": "lambda.amazonaws.com"},
                            "Action": ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
                            "Condition": {"StringEquals": {"aws:SourceAccount": account},
                                          "ArnLike": {"aws:SourceArn":
                                              f"arn:{partition}:lambda:{self.region}:{account}:function:*"}},
                        }]}),
                    )
            self.logs.create_log_group(logGroupName=group, tags={"BuildId": digest})
            self.logs.put_retention_policy(logGroupName=group, retentionInDays=30)
            overrides = {
                "ASSET_ID": source_ref.asset_id, "VERSION": source_ref.version,
                "BUILD_TYPE": build_type, "ASSET_TYPE": asset_type,
                "ARTIFACT_BUCKET": self.artifact_bucket, "OUTPUT_PREFIX": binding["output_prefix"],
                "ECR_URI": binding["repository_uri"], "IMAGE_TAG": "artifact",
                "SOURCE_BUCKET": self.source_bucket, "SOURCE_S3_PREFIX": source_ref.s3_prefix,
                "SOURCE_MANIFEST_SHA256": source_ref.manifest_sha256,
                "SOURCE_MANIFEST_VERSION_ID": source_ref.manifest_version_id,
                "SOURCE_REGION": self.source_region,
            }
            self.journal.update(job_id, state="DISPATCHING", environment=overrides)
            response = self._start_after_role_propagation(
                projectName=self.project, serviceRoleOverride=binding["role_arn"],
                idempotencyToken=digest,
                environmentVariablesOverride=[
                    {"name": k, "value": v, "type": "PLAINTEXT"} for k, v in overrides.items()
                ],
                logsConfigOverride={
                    "cloudWatchLogs": {"status": "ENABLED", "groupName": group,
                                       "streamName": "build"},
                    "s3Logs": {"status": "DISABLED"},
                },
                artifactsOverride={"type": "NO_ARTIFACTS"},
                cacheOverride={"type": "NO_CACHE"},
            )
            build_id = response["build"]["id"]
            if not build_id.startswith(self.project + ":"):
                raise ValueError("Unexpected build response.")
            self.journal.update(job_id, state="SUBMITTED", build_id=build_id)
            return build_id
        except Exception as exc:
            try:
                self.journal.update(job_id, state="READBACK_REQUIRED")
            except Exception:
                _log.warning("Could not record ambiguous build outcome: %s", digest)
            # Do not expose provider exception bodies (they may contain arguments).
            raise BuildReadbackRequired(
                "Build preparation or dispatch needs readback; automatic resubmission is disabled."
            ) from exc

    def _start_after_role_propagation(self, **request):
        """Retry only an explicit pre-dispatch rejection of a newly created role.

        IAM trust changes take time to reach CodeBuild. Keep the same bound
        request and idempotency token for at most 30 seconds of backoff. A timeout
        or any other response remains ambiguous and must go through readback.
        """
        for attempt in range(5):
            try:
                return self.cb.start_build(**request)
            except Exception as exc:
                error = getattr(exc, "response", {}).get("Error", {})
                role_rejected = (
                    error.get("Code") == "InvalidInputException"
                    and str(error.get("Message", "")).startswith(
                        "CodeBuild is not authorized to perform: sts:AssumeRole on service role"
                    )
                )
                if not role_rejected or attempt == 4:
                    raise
                delay = 2 ** (attempt + 1)
                _log.info("CodeBuild rejected new role before dispatch; waiting %s seconds", delay)
                self._sleep(delay)

    @staticmethod
    def _existing(row, source_ref, build_type, asset_type):
        binding = row["binding"]
        if (binding["source_ref"] != asdict(source_ref)
                or binding["build_type"] != build_type or binding["asset_type"] != asset_type):
            raise ValueError("Job id is already bound to different build inputs.")
        if row.get("state") == "SUBMITTED" and row.get("build_id"):
            return row["build_id"]
        if (row.get("state") in ("PREPARING", "DISPATCHING")
                and int(row.get("reservation_deadline", 0)) > time.time()):
            raise BuildReservationActive("Another actor owns this build submission.")
        raise BuildReadbackRequired("Reserved build requires readback; it will not be resubmitted.")

    def status(self, job_id, build_id):
        row = self.journal.get(job_id)
        if not row or row.get("build_id") != build_id or row.get("state") != "SUBMITTED":
            raise BuildReadbackRequired("Build id is not bound to this job.")
        binding = row["binding"]
        builds = self.cb.batch_get_builds(ids=[build_id]).get("builds", [])
        if len(builds) != 1:
            return BuildStatus("FAILED", reason="Bound build not found.")
        build = builds[0]
        actual = {v["name"]: v["value"] for v in build.get("environment", {}).get("environmentVariables", [])}
        if (build.get("id") != build_id or build.get("projectName") != binding["project"]
                or build.get("serviceRole") != binding["role_arn"]
                or any(actual.get(k) != v for k, v in row["environment"].items())):
            return BuildStatus("FAILED", reason="Build identity or input binding mismatch.")
        if build["buildStatus"] in ("IN_PROGRESS",):
            return BuildStatus("IN_PROGRESS")
        if build["buildStatus"] != "SUCCEEDED":
            self._retire(binding)
            return BuildStatus("FAILED", reason="Bound build did not succeed.")
        if build.get("logs", {}).get("groupName") != binding["logs_group"]:
            return BuildStatus("FAILED", reason="Build log binding mismatch.")
        if row.get("artifact"):
            self._retire(binding)
            return BuildStatus("SUCCEEDED", artifact=BuildArtifact(**row["artifact"]))
        exported = {v["name"]: v["value"] for v in build.get("exportedEnvironmentVariables", [])}
        output = binding["output_prefix"]
        expected = (binding["repository_uri"] + ":artifact"
                    if binding["build_type"] == "container" else output + "artifact.zip")
        if (exported.get("ARTIFACT_KEY") != expected
                or exported.get("TOOLS_S3_KEY") != output + "tools.json"):
            self._retire(binding)
            return BuildStatus("FAILED", reason="Build output coordinates mismatch.")
        try:
            tools, _, _ = self._read_version(output + "tools.json", TOOLS_JSON_MAX_BYTES)
            parsed = json.loads(tools)
            if not isinstance(parsed, dict) or not isinstance(parsed.get("tools"), list):
                raise ValueError("Invalid tool schema document.")
            module = exported.get("MCP_MODULE", "")
            if module and not re.fullmatch(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*", module):
                raise ValueError("Invalid MCP module.")
            if binding["build_type"] == "container":
                images = self.ecr.describe_images(
                    repositoryName=binding["repository"], imageIds=[{"imageTag": "artifact"}],
                ).get("imageDetails", [])
                if len(images) != 1 or not re.fullmatch(r"sha256:[a-f0-9]{64}", images[0]["imageDigest"]):
                    raise ValueError("Image digest is unavailable.")
                uri, version, digest = (
                    binding["repository_uri"] + "@" + images[0]["imageDigest"], "", images[0]["imageDigest"],
                )
            else:
                data, source_version, digest = self._read_version(
                    output + "artifact.zip", 250 * 1024 * 1024,
                )
                uri = f"releases/{binding['build_key']}/{digest}.zip"
                # Copy the exact verified version; worker has no release-prefix rights.
                copied = self.s3.copy_object(
                    Bucket=self.artifact_bucket, Key=uri,
                    CopySource={"Bucket": self.artifact_bucket, "Key": output + "artifact.zip",
                                "VersionId": source_version},
                )
                version = copied.get("VersionId", "")
                if not version or version == "null":
                    raise ValueError("Release bucket versioning is required.")
                del data
            artifact = self.journal.publish(job_id, BuildArtifact(
                build_type=binding["build_type"], uri=uri,
                tools_inline=tools.decode("utf-8"), tools_s3_key=output + "tools.json",
                mcp_module=module, otel_instrumented=exported.get("OTEL_ENTRYPOINT_ENABLED") == "true",
                version_id=version, sha256=digest,
            ))
            self._retire(binding)
            return BuildStatus("SUCCEEDED", artifact=artifact)
        except Exception:
            self._retire(binding)
            return BuildStatus("FAILED", reason="Bound artifact verification or promotion failed.")

    def _retire(self, binding):
        """Release IAM quota after a terminal build; never delete deployed data."""
        try:
            role = self.iam.get_role(RoleName=binding["role_name"])["Role"]
            tags = {t["Key"]: t["Value"] for t in role.get("Tags", [])}
            if role["Arn"] != binding["role_arn"] or tags.get("BuildId") != binding["build_key"]:
                raise ValueError("Worker role ownership mismatch.")
            try:
                self.iam.delete_role_policy(RoleName=binding["role_name"], PolicyName="Job")
            except Exception as exc:
                if _error_code(exc) != "NoSuchEntity":
                    raise
                # A concurrent cleanup may have removed only the inline policy.
                # Still attempt deletion of the verified role before reporting it absent.
            self.iam.delete_role(RoleName=binding["role_name"])
            self.journal.update(binding["job_id"], cleanup="ROLE_REMOVED")
        except Exception as exc:
            # A simultaneous terminal poll may already have retired this role.
            state = ("ROLE_REMOVED" if _error_code(exc) == "NoSuchEntity"
                     else "CLEANUP_READBACK_REQUIRED")
            try:
                self.journal.update(binding["job_id"], cleanup=state)
            except Exception:
                _log.warning("Worker cleanup journal update failed; readback required: %s",
                             binding["build_key"])

    def _read_version(self, key, limit):
        head = self.s3.head_object(Bucket=self.artifact_bucket, Key=key)
        version = head.get("VersionId")
        if not version or version == "null" or head["ContentLength"] > limit:
            raise ValueError("Versioned bounded output is required.")
        response = self.s3.get_object(Bucket=self.artifact_bucket, Key=key, VersionId=version)
        stream = response["Body"]
        try:
            data = stream.read(limit + 1)
        finally:
            stream.close()
        if len(data) != head["ContentLength"] or len(data) > limit:
            raise ValueError("Output length mismatch.")
        return data, version, hashlib.sha256(data).hexdigest()
