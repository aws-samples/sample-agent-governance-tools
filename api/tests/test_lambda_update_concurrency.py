import base64
import unittest
from unittest.mock import Mock

from botocore.exceptions import ClientError

from agora.domains.runtime.deploy.aws_adapter import AwsDeployAdapter, _lambda_owner_description
from agora.domains.runtime.deploy.models import BuildArtifact, ConcurrentJobAdvance


class LambdaUpdateConcurrencyTests(unittest.TestCase):
    def setUp(self):
        self.adapter = AwsDeployAdapter(region="us-east-1", artifact_bucket="artifacts")
        self.lam = Mock()
        self.artifact = BuildArtifact(
            build_type="codezip", uri="releases/digest.zip", version_id="version",
            sha256="b" * 64, mcp_module="server",
        )
        self.initial = self.config("old", "1.0.0", "r0")
        self.settled = self.config("job", "1.0.1", "r2")
        self.final = self.config("job", "1.0.1", "r3")
        self.final["CodeSha256"] = base64.b64encode(bytes.fromhex(self.artifact.sha256)).decode()
        self.lam.update_function_configuration.return_value = {"RevisionId": "r1"}
        self.lam.update_function_code.return_value = {"FunctionArn": "arn:lambda"}
        self.lam.get_function.side_effect = [
            {"Configuration": self.settled}, {"Configuration": self.final},
        ]

    def config(self, job, version, revision):
        return {
            "Description": _lambda_owner_description(
                job_id=job, asset_id="owner/tool", principal="owner", source_version=version,
            ),
            "RevisionId": revision, "LastUpdateStatus": "Successful",
        }

    def update(self):
        return self.adapter._update_existing_lambda_code(
            self.lam, "function", self.artifact, configuration=self.initial,
            owner_job_id="job", owner_asset_id="owner/tool", owner_principal="owner",
            owner_source_version="1.0.1",
        )

    def test_active_update_defers_without_writing(self):
        self.initial["LastUpdateStatus"] = "InProgress"
        with self.assertRaises(ConcurrentJobAdvance):
            self.update()
        self.lam.update_function_configuration.assert_not_called()

    def test_rejected_configuration_race_defers(self):
        self.lam.update_function_configuration.side_effect = ClientError({"Error": {
            "Code": "ResourceConflictException",
            "Message": "An update is in progress for resource",
        }}, "UpdateFunctionConfiguration")
        with self.assertRaises(ConcurrentJobAdvance):
            self.update()
        self.lam.update_function_code.assert_not_called()

    def test_another_owner_after_wait_is_not_overwritten(self):
        self.lam.get_function.side_effect = [
            {"Configuration": self.config("other-job", "1.0.2", "other-revision")},
        ]
        with self.assertRaises(ConcurrentJobAdvance):
            self.update()
        self.lam.update_function_code.assert_not_called()

    def test_missing_settled_revision_does_not_use_old_revision(self):
        self.settled.pop("RevisionId")
        with self.assertRaises(RuntimeError):
            self.update()
        self.lam.update_function_code.assert_not_called()

    def test_success_checks_final_artifact(self):
        self.assertEqual(self.update().arn, "arn:lambda")
        self.assertEqual(self.lam.get_function.call_count, 2)

    def test_wrong_final_artifact_is_not_success(self):
        self.final["CodeSha256"] = base64.b64encode(b"x" * 32).decode()
        with self.assertRaises(RuntimeError):
            self.update()
