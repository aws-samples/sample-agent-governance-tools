"""Adversarial offline checks; these do not prove live AWS IAM enforcement."""
import copy
import fnmatch
import hashlib
import io
import json
import threading
import time
import unittest
from dataclasses import asdict, replace
from types import SimpleNamespace
from unittest.mock import Mock
from botocore.exceptions import ClientError
from botocore.session import get_session
from botocore.validate import validate_parameters

from agora.domains.runtime.deploy.aws_adapter import AwsDeployAdapter
from agora.shared.runtime_network import MANAGED_RUNTIME_HOST
from agora.domains.runtime.deploy.build_isolation import (
    BuildJournal, BuildReadbackRequired, IsolatedBuilds, worker_policy,
    RESERVATION_GRACE_SECONDS, TOOLS_JSON_MAX_BYTES,
)
from agora.domains.runtime.deploy.models import BuildArtifact, DeployJob, DeployPhase, SourceRef
from agora.domains.runtime.deploy.service import DeployService
from agora.domains.runtime.deploy.source_admission import (
    SourceAdmissionDenied, require_source_owner,
)


class MemoryJournal:
    def __init__(self):
        self.rows = {}

    def get(self, key):
        return copy.deepcopy(self.rows.get(key))

    def reserve(self, binding):
        key = binding["job_id"]
        if key in self.rows:
            return False
        self.rows[key] = {"binding": copy.deepcopy(binding), "state": "PREPARING",
                          "reservation_deadline": int(time.time()) + RESERVATION_GRACE_SECONDS}
        return True

    def update(self, key, **values):
        self.rows[key].update(copy.deepcopy(values))

    def publish(self, key, artifact):
        self.rows[key].setdefault("artifact", asdict(artifact))
        return BuildArtifact(**self.rows[key]["artifact"])


class VersionedOutputs:
    def __init__(self):
        self.objects, self.latest, self.reads, self.copies = {}, {}, [], []
        self.after_head = None

    def put(self, key, data):
        version = str(len(self.objects) + 1)
        self.objects[key, version] = data
        self.latest[key] = version
        return version

    def head_object(self, *, Bucket, Key):
        version = self.latest[Key]
        result = {"VersionId": version, "ContentLength": len(self.objects[Key, version])}
        if self.after_head:
            callback, self.after_head = self.after_head, None
            callback()
        return result

    def get_object(self, *, Bucket, Key, VersionId):
        self.reads.append((Key, VersionId))
        return {"Body": io.BytesIO(self.objects[Key, VersionId]), "VersionId": VersionId}

    def copy_object(self, *, Bucket, Key, CopySource):
        self.copies.append(copy.deepcopy(CopySource))
        data = self.objects[CopySource["Key"], CopySource["VersionId"]]
        return {"VersionId": self.put(Key, data)}


class BuildIsolationTests(unittest.TestCase):
    def setUp(self):
        self.cb, self.iam, self.ecr, self.logs = (Mock() for _ in range(4))
        self.s3, self.journal = VersionedOutputs(), MemoryJournal()
        self.project = "agora-mcp-build-dev"
        self.cb.batch_get_projects.return_value = {"projects": [{
            "name": self.project,
            "arn": f"arn:aws:codebuild:us-east-1:123456789012:project/{self.project}",
            "environment": {"environmentVariables": [
                {"name": "AGORA_TOOLING_S3", "value": "s3://trusted-tooling/_tooling"},
            ]},
        }]}
        self.cb.start_build.side_effect = lambda **kw: {
            "build": {"id": self.project + ":" + kw["idempotencyToken"]},
        }
        self.builds = IsolatedBuilds(
            cb=self.cb, iam=self.iam, ecr=self.ecr, logs=self.logs, s3=self.s3,
            journal=self.journal, project=self.project, stage="dev", region="us-east-1",
            source_bucket="sources", source_region="us-east-1", artifact_bucket="artifacts",
        )
        self.ref = SourceRef(
            "alice/mcp", "1.0.0", "mcp/alice/mcp/1.0.0/_snapshots/" + "a" * 32 + "/",
            "b" * 64, "manifest-version",
        )

    def started(self, job="job-a", kind="codezip", asset_type="mcp"):
        build_id = self.builds.start(job, self.ref, kind, asset_type)
        row = self.journal.get(job)
        binding = row["binding"]
        self.iam.get_role.return_value = {"Role": {
            "Arn": binding["role_arn"], "Tags": [{"Key": "BuildId", "Value": binding["build_key"]}],
        }}
        self.build = {
            "id": build_id, "projectName": self.project, "serviceRole": binding["role_arn"],
            "buildStatus": "SUCCEEDED", "logs": {"groupName": binding["logs_group"]},
            "environment": {"environmentVariables": [
                {"name": k, "value": v} for k, v in row["environment"].items()
            ]},
            "exportedEnvironmentVariables": [
                {"name": "ARTIFACT_KEY", "value": binding["repository_uri"] + ":artifact"
                 if kind == "container" else binding["output_prefix"] + "artifact.zip"},
                {"name": "TOOLS_S3_KEY", "value": binding["output_prefix"] + "tools.json"},
                {"name": "MCP_MODULE", "value": "main"},
                {"name": "OTEL_ENTRYPOINT_ENABLED", "value": "false"},
            ],
        }
        self.cb.batch_get_builds.side_effect = lambda **kw: {"builds": [copy.deepcopy(self.build)]}
        self.s3.put(binding["output_prefix"] + "tools.json", b'{"tools":[]}')
        self.s3.put(binding["output_prefix"] + "artifact.zip", b"synthetic zip bytes")
        return build_id, binding

    def test_success_promotes_verified_version_and_persists_digest(self):
        build_id, binding = self.started()
        status = self.builds.status("job-a", build_id)
        self.assertEqual(status.state, "SUCCEEDED")
        self.assertTrue(status.artifact.uri.startswith("releases/"))
        self.assertEqual(status.artifact.sha256, hashlib.sha256(b"synthetic zip bytes").hexdigest())
        self.assertTrue(status.artifact.version_id)
        self.assertEqual(self.s3.copies[0]["VersionId"], "2")
        self.iam.delete_role.assert_called_once_with(RoleName=binding["role_name"])
        self.assertEqual(self.journal.get("job-a")["cleanup"], "ROLE_REMOVED")

    def test_start_binds_role_source_logs_outputs_and_stable_token(self):
        _, binding = self.started()
        args = self.cb.start_build.call_args.kwargs
        self.assertEqual(args["serviceRoleOverride"], binding["role_arn"])
        self.assertEqual(args["idempotencyToken"], hashlib.sha256(b"job-a").hexdigest())
        self.assertEqual(args["logsConfigOverride"]["cloudWatchLogs"]["groupName"], binding["logs_group"])
        env = {e["name"]: e["value"] for e in args["environmentVariablesOverride"]}
        self.assertEqual(env["SOURCE_MANIFEST_VERSION_ID"], self.ref.manifest_version_id)
        self.assertEqual(env["SOURCE_MANIFEST_SHA256"], self.ref.manifest_sha256)
        self.assertEqual(env["SOURCE_S3_PREFIX"], self.ref.s3_prefix)
        trust = json.loads(self.iam.create_role.call_args.kwargs["AssumeRolePolicyDocument"])
        self.assertEqual(trust["Statement"][0]["Condition"]["ArnEquals"]["aws:SourceArn"],
                         binding["project_arn"])
        self.assertEqual(self.iam.create_role.call_args.kwargs["PermissionsBoundary"],
                         binding["boundary_arn"])
        shape = get_session().get_service_model("codebuild").operation_model("StartBuild").input_shape
        validate_parameters(args, shape)

    def test_worker_policy_allows_own_io_but_no_foreign_or_final_resources(self):
        _, binding = self.started()
        policy = worker_policy(binding)

        def allows(action, resource):
            return any(
                action in entry["Action"]
                and any(fnmatch.fnmatchcase(resource, pattern) for pattern in
                        ([entry["Resource"]] if isinstance(entry["Resource"], str) else entry["Resource"]))
                for entry in policy["Statement"]
            )

        self.assertTrue(allows("s3:GetObjectVersion", "arn:aws:s3:::sources/" + self.ref.s3_prefix + "main.py"))
        self.assertTrue(allows("s3:PutObject", "arn:aws:s3:::artifacts/" + binding["output_prefix"] + "tools.json"))
        self.assertFalse(allows("s3:GetObjectVersion", "arn:aws:s3:::sources/mcp/bob/private/main.py"))
        self.assertFalse(allows("s3:PutObject", "arn:aws:s3:::artifacts/_build/other/output/artifact.zip"))
        self.assertFalse(allows("s3:PutObject", "arn:aws:s3:::artifacts/releases/forged.zip"))
        self.assertFalse(allows("ecr:PutImage", binding["repository_arn"] + "-other"))
        self.assertFalse(allows("logs:PutLogEvents", binding["logs_arn"] + "-other:log-stream:x"))
        for action in ("iam:PassRole", "sts:AssumeRole", "codebuild:StartBuild"):
            self.assertFalse(allows(action, "*"))

    def test_duplicate_start_never_resubmits_after_token_window(self):
        build_id, _ = self.started()
        self.assertEqual(self.builds.start("job-a", self.ref, "codezip", "mcp"), build_id)
        self.assertEqual(self.cb.start_build.call_count, 1)

    def test_changed_input_cannot_reuse_job(self):
        self.started()
        with self.assertRaises(ValueError):
            self.builds.start("job-a", replace(self.ref, version="2.0.0"), "codezip", "mcp")
        self.assertEqual(self.cb.start_build.call_count, 1)

    def test_wildcard_source_prefix_is_rejected_before_iam_provisioning(self):
        with self.assertRaises(ValueError):
            self.builds.start("job-a", replace(self.ref, s3_prefix="mcp/*/_snapshots/*/"),
                              "codezip", "mcp")
        self.iam.create_role.assert_not_called()
        self.cb.start_build.assert_not_called()

    def test_lost_dispatch_response_stops_all_retries(self):
        self.cb.start_build.side_effect = TimeoutError("synthetic timeout")
        with self.assertRaises(BuildReadbackRequired):
            self.builds.start("job-a", self.ref, "codezip", "mcp")
        with self.assertRaises(BuildReadbackRequired):
            self.builds.start("job-a", self.ref, "codezip", "mcp")
        self.assertEqual(self.cb.start_build.call_count, 1)
        self.assertEqual(self.journal.get("job-a")["state"], "READBACK_REQUIRED")

    def test_new_role_rejection_retries_identical_request_with_bounded_wait(self):
        rejection = ClientError({"Error": {
            "Code": "InvalidInputException",
            "Message": "CodeBuild is not authorized to perform: sts:AssumeRole on service role.",
        }}, "StartBuild")
        self.builds._sleep = Mock()
        self.cb.start_build.side_effect = [
            rejection, rejection, {"build": {"id": self.project + ":accepted"}},
        ]
        result = self.builds.start("job-a", self.ref, "codezip", "mcp")
        self.assertEqual(result, self.project + ":accepted")
        self.assertEqual(self.cb.start_build.call_count, 3)
        requests = [call.kwargs for call in self.cb.start_build.call_args_list]
        self.assertEqual(requests[0], requests[1])
        self.assertEqual(requests[1], requests[2])
        self.assertEqual([call.args[0] for call in self.builds._sleep.call_args_list], [2, 4])
        self.assertEqual(self.journal.get("job-a")["state"], "SUBMITTED")

    def test_role_rejection_exhaustion_stops_and_cannot_be_replayed(self):
        self.builds._sleep = Mock()
        self.cb.start_build.side_effect = ClientError({"Error": {
            "Code": "InvalidInputException",
            "Message": "CodeBuild is not authorized to perform: sts:AssumeRole on service role.",
        }}, "StartBuild")
        for _ in range(2):
            with self.assertRaises(BuildReadbackRequired):
                self.builds.start("job-a", self.ref, "codezip", "mcp")
        self.assertEqual(self.cb.start_build.call_count, 5)
        self.assertEqual([call.args[0] for call in self.builds._sleep.call_args_list], [2, 4, 8, 16])
        self.assertEqual(self.journal.get("job-a")["state"], "READBACK_REQUIRED")

    def test_other_invalid_input_is_not_retried(self):
        self.builds._sleep = Mock()
        self.cb.start_build.side_effect = ClientError({"Error": {
            "Code": "InvalidInputException", "Message": "Invalid build configuration",
        }}, "StartBuild")
        with self.assertRaises(BuildReadbackRequired):
            self.builds.start("job-a", self.ref, "codezip", "mcp")
        self.cb.start_build.assert_called_once()
        self.builds._sleep.assert_not_called()

    def test_reserved_provisioning_failure_or_name_conflict_is_not_replayed(self):
        self.iam.create_role.side_effect = RuntimeError("synthetic quota or collision")
        for _ in range(2):
            with self.assertRaises(BuildReadbackRequired):
                self.builds.start("job-a", self.ref, "codezip", "mcp")
        self.assertEqual(self.iam.create_role.call_count, 1)
        self.cb.start_build.assert_not_called()

    def test_unbound_build_id_is_rejected(self):
        build_id, _ = self.started()
        with self.assertRaises(BuildReadbackRequired):
            self.builds.status("job-b", build_id)
        self.cb.batch_get_builds.assert_not_called()

    def test_other_role_project_build_or_input_is_rejected_before_s3(self):
        build_id, _ = self.started()
        original = copy.deepcopy(self.build)
        for field in ("id", "projectName", "serviceRole"):
            self.build = {**copy.deepcopy(original), field: "other"}
            self.assertEqual(self.builds.status("job-a", build_id).state, "FAILED")
        self.build = copy.deepcopy(original)
        self.build["environment"]["environmentVariables"][0]["value"] = "other"
        self.assertEqual(self.builds.status("job-a", build_id).state, "FAILED")
        self.assertEqual(self.s3.reads, [])

    def test_exported_foreign_output_key_is_rejected(self):
        build_id, _ = self.started()
        self.build["exportedEnvironmentVariables"][0]["value"] = "victim/artifact.zip"
        self.assertEqual(self.builds.status("job-a", build_id).state, "FAILED")
        self.assertEqual(self.s3.reads, [])

    def test_legacy_inline_tools_do_not_bypass_missing_sidecar(self):
        build_id, _ = self.started()
        self.build["exportedEnvironmentVariables"] = [
            v for v in self.build["exportedEnvironmentVariables"] if v["name"] != "TOOLS_S3_KEY"
        ] + [{"name": "TOOLS_INLINE", "value": '{"tools":[]}'}]
        self.assertEqual(self.builds.status("job-a", build_id).state, "FAILED")

    def test_output_replacement_after_head_does_not_change_verified_bytes(self):
        build_id, binding = self.started()
        key = binding["output_prefix"] + "tools.json"
        self.s3.after_head = lambda: self.s3.put(key, b'{"tools":[{"name":"replacement"}]}')
        status = self.builds.status("job-a", build_id)
        self.assertEqual(status.artifact.tools_inline, '{"tools":[]}')

    def test_zip_replacement_before_promotion_copies_original_version(self):
        build_id, binding = self.started()
        head = self.s3.head_object

        def replace_zip(**kwargs):
            observed = head(**kwargs)
            if kwargs["Key"].endswith("artifact.zip"):
                self.s3.put(kwargs["Key"], b"replacement bytes")
            return observed

        self.s3.head_object = replace_zip
        result = self.builds.status("job-a", build_id)
        self.assertEqual(result.state, "SUCCEEDED")
        self.assertEqual(self.s3.copies[0], {
            "Bucket": "artifacts", "Key": binding["output_prefix"] + "artifact.zip",
            "VersionId": "2",
        })
        self.assertEqual(result.artifact.sha256, hashlib.sha256(b"synthetic zip bytes").hexdigest())

    def test_container_uses_expected_repo_and_digest_not_exported_tag(self):
        build_id, binding = self.started(kind="container", asset_type="agent")
        self.ecr.describe_images.return_value = {"imageDetails": [{"imageDigest": "sha256:" + "c" * 64}]}
        result = self.builds.status("job-a", build_id)
        self.assertEqual(result.artifact.build_type, "container")
        self.assertEqual(result.artifact.uri, binding["repository_uri"] + "@sha256:" + "c" * 64)
        self.assertEqual(self.ecr.create_repository.call_args.kwargs["imageTagMutability"], "IMMUTABLE")

    def test_role_cleanup_failure_keeps_artifact_and_reports_pending(self):
        build_id, _ = self.started()
        self.iam.delete_role.side_effect = RuntimeError("synthetic cleanup error")
        self.assertEqual(self.builds.status("job-a", build_id).state, "SUCCEEDED")
        self.assertEqual(self.journal.get("job-a")["cleanup"], "CLEANUP_READBACK_REQUIRED")

    def test_source_admission_uses_publisher_not_namespace_or_metadata(self):
        store = Mock()
        store.list_versions.return_value = [
            SimpleNamespace(version="1.0.0", published_by="alice", meta={"owner": "bob"}),
        ]
        require_source_owner(store, "bob/mcp", "1.0.0", "alice")
        with self.assertRaises(SourceAdmissionDenied):
            require_source_owner(store, "bob/mcp", "1.0.0", "bob")
        with self.assertRaises(SourceAdmissionDenied):
            require_source_owner(store, "bob/mcp", "2.0.0", "alice")

    def test_journal_uses_conditional_reservation_and_strong_read(self):
        table = Mock()
        journal = BuildJournal(table)
        journal.reserve({"job_id": "job"})
        self.assertEqual(table.put_item.call_args.kwargs["ConditionExpression"],
                         "attribute_not_exists(PK)")
        journal.get("job")
        self.assertTrue(table.get_item.call_args.kwargs["ConsistentRead"])

    def test_lambda_codezip_requires_promoted_version(self):
        adapter = AwsDeployAdapter(region="us-east-1", artifact_bucket="artifacts")
        with self.assertRaises(ValueError):
            adapter._lambda_artifact_code(BuildArtifact("codezip", "untrusted.zip"))
        artifact = BuildArtifact("codezip", "releases/a/b.zip", version_id="v3", sha256="d" * 64)
        self.assertEqual(adapter._lambda_artifact_code(artifact)["S3ObjectVersion"], "v3")

    def test_runtime_artifact_is_versioned_or_digest_bound(self):
        adapter = AwsDeployAdapter(region="us-east-1", artifact_bucket="artifacts")
        cognito = {"client_id": "fixture", "discoveryUrl": "https://issuer.invalid/.well-known/openid-configuration"}
        artifact = BuildArtifact("codezip", "releases/a/b.zip", version_id="version-4", sha256="d" * 64)
        result = adapter._agent_runtime_payload("test", artifact, "role", cognito)
        self.assertEqual(result["environmentVariables"]["AGORA_BIND_HOST"], MANAGED_RUNTIME_HOST)
        self.assertEqual(result["agentRuntimeArtifact"]["codeConfiguration"]["code"]["s3"]["versionId"], "version-4")
        shape = get_session().get_service_model("bedrock-agentcore-control").operation_model(
            "CreateAgentRuntime").input_shape.members["agentRuntimeArtifact"]
        validate_parameters(result["agentRuntimeArtifact"], shape)
        image = BuildArtifact("container", "repo@sha256:" + "a" * 64)
        result = adapter._agent_runtime_payload("test", image, "role", cognito)
        self.assertEqual(result["environmentVariables"]["AGORA_BIND_HOST"], MANAGED_RUNTIME_HOST)
        self.assertEqual(result["agentRuntimeArtifact"]["containerConfiguration"]["containerUri"], image.uri)
        validate_parameters(result["agentRuntimeArtifact"], shape)

    def test_service_persists_readback_state_and_never_retries_poll(self):
        from agora.domains.catalog.requests.models import RequestStatus, status_from_phase

        job = DeployJob("job-a", DeployPhase.QUEUED, "alice", self.ref, {}, "codezip")
        store = SimpleNamespace(get=lambda _id: job, put=lambda updated: None)
        port = Mock()
        port.start_build.side_effect = BuildReadbackRequired("Readback required.")
        service = DeployService(
            port=port, store=store, gateway_id="gateway", exec_role_arn="role",
            source_store=Mock(), registry=Mock(), registry_id="registry", gate=Mock(),
            new_id=lambda: "job-a", now=lambda: "2026-10-27T00:00:00Z",
        )
        result = service.poll("job-a")
        self.assertEqual(result.phase, DeployPhase.BUILD_READBACK_REQUIRED)
        self.assertEqual(DeployJob.from_dict(result.to_dict()).phase, result.phase)
        self.assertEqual(status_from_phase(result.phase), RequestStatus.READBACK_REQUIRED)
        service.poll("job-a")
        port.start_build.assert_called_once()

    def test_source_admission_precedes_manifest_reads_and_builds(self):
        sources = Mock()
        sources.list_versions.return_value = [
            SimpleNamespace(version="1.0.0", published_by="bob"),
        ]
        service = DeployService(
            port=Mock(), store=SimpleNamespace(get=lambda _id: None),
            gateway_id="gateway", exec_role_arn="role", source_store=sources,
            registry=Mock(), registry_id="registry", gate=Mock(),
            new_id=lambda: "job-a", now=lambda: "2026-10-27T00:00:00Z",
        )
        with self.assertRaises(SourceAdmissionDenied):
            service.create_job(self.ref, {"name": "test"}, principal="alice")
        sources.get_manifest.assert_not_called()
        service.port.start_build.assert_not_called()

    def test_concurrent_observer_does_not_terminalize_active_submitter(self):
        initial = DeployJob("job-a", DeployPhase.QUEUED, "alice", self.ref, {}, "codezip")

        class Store:
            def __init__(self):
                self.row, self.lock = copy.deepcopy(initial), threading.Lock()

            def get(self, _):
                with self.lock:
                    return copy.deepcopy(self.row)

            def put_if_phase(self, row, expected_phase, expected_revision):
                with self.lock:
                    if self.row.phase != expected_phase or self.row.state_revision != expected_revision:
                        return False
                    self.row = copy.deepcopy(row)
                    return True

        store = Store()
        entered, release = threading.Event(), threading.Event()
        errors = []

        def submit(**kwargs):
            entered.set()
            if not release.wait(5):
                raise TimeoutError("test synchronization timed out")
            return {"build": {"id": self.project + ":" + kwargs["idempotencyToken"]}}

        self.cb.start_build.side_effect = submit

        def service():
            return DeployService(
                port=SimpleNamespace(start_build=self.builds.start), store=store,
                gateway_id="gateway", exec_role_arn="role", source_store=Mock(),
                registry=Mock(), registry_id="registry", gate=Mock(), new_id=lambda: "job-a",
                now=lambda: "2026-10-27T00:00:00Z",
            )

        owner, observer = service(), service()

        def run():
            try:
                owner.poll("job-a")
            except Exception as exc:
                errors.append(exc)

        thread = threading.Thread(target=run)
        thread.start()
        try:
            self.assertTrue(entered.wait(5))
            self.assertEqual(observer.poll("job-a").phase, DeployPhase.QUEUED)
        finally:
            release.set()
            thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(store.get("job-a").phase, DeployPhase.BUILDING)
        self.assertTrue(store.get("job-a").build_id)
        self.cb.start_build.assert_called_once()

    def test_expired_reservation_requires_readback_without_resubmission(self):
        self.started()
        self.journal.rows["job-a"].update(state="DISPATCHING", reservation_deadline=1)
        with self.assertRaises(BuildReadbackRequired):
            self.builds.start("job-a", self.ref, "codezip", "mcp")
        self.assertEqual(self.cb.start_build.call_count, 1)

    def test_oversized_tool_schema_is_rejected_before_release_copy_and_role_retired(self):
        build_id, binding = self.started()
        tools = json.dumps({"tools": [{"description": "x" * TOOLS_JSON_MAX_BYTES}]}).encode()
        self.s3.put(binding["output_prefix"] + "tools.json", tools)
        self.assertEqual(self.builds.status("job-a", build_id).state, "FAILED")
        self.assertEqual(self.s3.copies, [])
        self.iam.delete_role.assert_called_once()
