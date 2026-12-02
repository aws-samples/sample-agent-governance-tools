import json
import unittest
from unittest.mock import Mock

from botocore.exceptions import ClientError

from agora.domains.runtime.deploy.aws_adapter import AwsDeployAdapter
from agora.domains.runtime.deploy.models import BuildArtifact


class ArtifactScopeTests(unittest.TestCase):
    def setUp(self):
        self.adapter = AwsDeployAdapter(region="us-east-1", artifact_bucket="artifacts", stage="dev")
        self.tags = {"agora:record-id": "agent"}
        self.policy = None
        self.iam = Mock()
        self.adapter._iam = self.iam
        self.iam.get_role.side_effect = lambda **_: {"Role": {
            "Path": "/agora/agent/", "Arn": "arn:aws:iam::123456789012:role/agora/agent/fixture",
            "Tags": [{"Key": k, "Value": v} for k, v in self.tags.items()],
        }}
        self.iam.tag_role.side_effect = lambda **kw: self.tags.update({
            x["Key"]: x["Value"] for x in kw["Tags"]
        })
        self.iam.put_role_policy.side_effect = self.put_policy
        self.iam.get_role_policy.side_effect = self.get_policy

    def get_policy(self, **_):
        if self.policy is None:
            raise ClientError({"Error": {"Code": "NoSuchEntity", "Message": "absent"}}, "GetRolePolicy")
        return {"PolicyDocument": self.policy}

    def put_policy(self, **kwargs):
        self.policy = json.loads(kwargs["PolicyDocument"])

    def artifact(self, letter):
        return BuildArtifact(
            build_type="codezip", uri=f"releases/{letter * 64}/{letter * 64}.zip",
            version_id="version", sha256=letter * 64,
        )

    def resources(self):
        return {r for s in self.policy["Statement"] for r in s["Resource"]}

    def test_scope_is_literal_and_does_not_include_other_artifacts_or_list(self):
        artifact = self.artifact("a")
        self.assertTrue(self.adapter.bind_agent_artifact("fixture", artifact, agent_key="agent"))
        self.assertEqual(self.resources(), {"arn:aws:s3:::artifacts/" + artifact.uri})
        self.assertEqual(self.policy["Statement"][0]["Action"], ["s3:GetObject", "s3:GetObjectVersion"])
        self.assertFalse(self.adapter.bind_agent_artifact("fixture", artifact, agent_key="agent"))

    def test_rollout_keeps_only_current_and_previous_then_removes_previous(self):
        old, new = self.artifact("a"), self.artifact("b")
        self.adapter.bind_agent_artifact("fixture", old, agent_key="agent")
        self.adapter.bind_agent_artifact("fixture", new, agent_key="agent")
        self.adapter.bind_agent_artifact("fixture", new, agent_key="agent")
        self.assertEqual(self.resources(), {
            "arn:aws:s3:::artifacts/" + old.uri, "arn:aws:s3:::artifacts/" + new.uri,
        })
        self.adapter.bind_agent_artifact("fixture", new, agent_key="agent", finalize=True)
        self.assertEqual(self.resources(), {"arn:aws:s3:::artifacts/" + new.uri})

    def test_unknown_owner_or_wildcard_is_not_granted(self):
        with self.assertRaises(RuntimeError):
            self.adapter.bind_agent_artifact("fixture", self.artifact("a"), agent_key="other")
        invalid = BuildArtifact(build_type="codezip", uri="releases/*", version_id="v", sha256="a" * 64)
        with self.assertRaises(ValueError):
            self.adapter.bind_agent_artifact("fixture", invalid, agent_key="agent")
        self.iam.put_role_policy.assert_not_called()

    def test_container_reads_only_its_repository(self):
        repository = "agora-build-dev/" + "b" * 64
        artifact = BuildArtifact(build_type="container",
            uri=f"123456789012.dkr.ecr.us-east-1.amazonaws.com/{repository}@sha256:" + "a" * 64)
        self.adapter.bind_agent_artifact("fixture", artifact, agent_key="agent")
        self.assertEqual(self.resources(), {
            "arn:aws:ecr:us-east-1:123456789012:repository/" + repository,
        })

    def test_missing_function_is_not_silently_recreated(self):
        lam = Mock()
        lam.get_function.side_effect = ClientError(
            {"Error": {"Code": "ResourceNotFoundException", "Message": "absent"}}, "GetFunction",
        )
        self.adapter._clients = Mock(return_value=(None, lam, None, None))
        with self.assertRaisesRegex(RuntimeError, "explicit migration"):
            self.adapter.update_lambda_code(
                "old-name", self.artifact("a"), exec_role_arn="role",
                owner_job_id="job", owner_asset_id="owner/asset",
                owner_principal="owner", owner_source_version="1",
            )
        lam.create_function.assert_not_called()
        lam.get_function.assert_called_once_with(FunctionName="agora-mcp-dev-old-name")

    def test_runtime_retention_is_set_and_unrelated_failures_propagate(self):
        logs = Mock()
        self.adapter._logs = logs
        self.adapter.ensure_runtime_observability("runtime-123")
        logs.put_retention_policy.assert_called_once_with(
            logGroupName="/aws/bedrock-agentcore/runtimes/runtime-123-DEFAULT", retentionInDays=30,
        )
        logs.create_log_group.side_effect = ClientError(
            {"Error": {"Code": "AccessDeniedException", "Message": "denied"}}, "CreateLogGroup",
        )
        with self.assertRaises(ClientError):
            self.adapter.ensure_runtime_observability("runtime-123")
