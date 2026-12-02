import json
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import Mock, patch

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus, RegistryRecord
from agora.domains.identity.agent_policy_compiler import SharedGatewayPolicySpec
from agora.domains.identity.store import IdentityRecordNotFound
from agora.domains.runtime.deploy.jobs import advance
from agora.domains.runtime.deploy.models import BuildArtifact, DeployJob, DeployPhase, SourceRef
from agora.domains.runtime.deploy.port import BuildStatus
from agora.shared import deps


def job():
    return DeployJob(
        "job", DeployPhase.BUILDING, "owner",
        SourceRef("owner/tool", "2", s3_prefix="immutable/owner/tool/2/"),
        {"name": "tool"}, "codezip", redeploy_record_id="record", record_id="record",
    )


class RedeployAuthorizationTests(unittest.TestCase):
    def test_version_expectation_is_removed_and_absence_observed(self):
        store = Mock()
        store.get_asset_version.side_effect = IdentityRecordNotFound("record")
        with patch.object(deps, "get_identity_store", return_value=store):
            deps.invalidate_redeploy_authorization(job())
        self.assertEqual([x[0] for x in store.method_calls],
                         ["delete_asset_version", "get_asset_version"])

    def test_unknown_or_remaining_expectation_is_not_success(self):
        for failure in [None, RuntimeError("unavailable")]:
            store = Mock()
            store.get_asset_version.side_effect = failure
            with patch.object(deps, "get_identity_store", return_value=store):
                with self.assertRaises(RuntimeError):
                    deps.invalidate_redeploy_authorization(job())

    def advance(self, invalidate):
        current = job()
        tools = json.dumps({"tools": [{"name": "read", "sensitivity": "READ",
                                       "inputSchema": {"type": "object"}}]})
        port = Mock()
        port.get_build_status.return_value = BuildStatus(
            state="SUCCEEDED", artifact=BuildArtifact(
                build_type="codezip", uri="artifact", tools_inline=tools,
            ),
        )
        order = []
        port.update_lambda_code.side_effect = lambda *_args, **_kwargs: (
            order.append("update") or SimpleNamespace(arn="lambda", created=False)
        )
        def invalidate_first(j):
            order.append("invalidate")
            invalidate(j)
        with patch("agora.domains.runtime.deploy.jobs._reconcile_gateway_targets", return_value=[]):
            result = advance(
                current, port, gateway_id="gateway", exec_role_arn="role",
                register=Mock(), now=lambda: "now", owner_id="owner",
                redeploy_sensitivity_guard=lambda _: {"status": "ready", "tools_inline": tools},
                invalidate_redeploy_authorization=invalidate_first if invalidate else None,
            )
        return result, port, order

    def test_invalidation_precedes_runtime_mutation(self):
        result, _, order = self.advance(lambda _: None)
        self.assertEqual(order, ["invalidate", "update"])
        self.assertEqual(result.phase, DeployPhase.REGISTERING_TARGET)

    def test_missing_or_failed_invalidation_blocks_runtime_mutation(self):
        for invalidate in [None, Mock(side_effect=RuntimeError("not observed"))]:
            with self.subTest(invalidate=invalidate):
                result, port, _ = self.advance(invalidate)
                self.assertEqual(result.phase, DeployPhase.FAILED)
                self.assertEqual(result.error["phase"], "redeploy_authorization")
                port.update_lambda_code.assert_not_called()


class PendingRedeployPolicyInputsTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.registry = Mock()
        self.registry.list_records.return_value = []
        self.candidate = RegistryRecord(
            "record", "registry", "tool", DescriptorType.MCP, "2", RecordStatus.DRAFT,
            descriptors={"mcp": {"sourcePrefix": "immutable/owner/tool/2/"}},
            owner_user="owner",
        )
        self.registry.get_record.return_value = self.candidate
        self.store = Mock()
        self.store.get_asset_version.side_effect = IdentityRecordNotFound("record")
        self.stack.enter_context(patch.object(deps, "get_registry", return_value=self.registry))
        self.stack.enter_context(patch.object(deps, "get_registry_id", return_value="registry"))
        self.stack.enter_context(patch.object(deps, "get_identity_store", return_value=self.store))
        self.stack.enter_context(patch("agora.shared.config.load_config", return_value=SimpleNamespace(
            m2_oauth_gateway_arn="arn:aws:bedrock-agentcore:us-east-1:123456789012:gateway/gateway",
            m2_oauth_gateway_id="gateway", m2_oauth_scope="scope",
            m2_oauth_policy_engine_arn="arn:aws:bedrock-agentcore:us-east-1:123456789012:policy-engine/engine",
        )))
        self.compile = self.stack.enter_context(patch.object(SharedGatewayPolicySpec, "from_registry"))

    def test_exact_pending_redeploy_can_supply_its_tool_structure(self):
        deps._shared_gateway_policy_inputs(pending_redeploy=job())
        self.assertEqual(self.compile.call_args.kwargs["mcp_descriptors"],
                         (self.candidate.descriptors,))
        self.registry.list_records.assert_called_once_with(
            "registry", statuses=(RecordStatus.APPROVED,), max_results=None,
        )

    def test_regular_policy_inputs_do_not_include_unapproved_records(self):
        deps._shared_gateway_policy_inputs()
        self.assertEqual(self.compile.call_args.kwargs["mcp_descriptors"], ())
        self.registry.get_record.assert_not_called()

    def test_mismatched_version_or_owner_is_not_an_exception(self):
        from dataclasses import replace
        for candidate in [replace(self.candidate, version="1"),
                          replace(self.candidate, owner_user="someone-else"),
                          replace(self.candidate, status=RecordStatus.REJECTED)]:
            self.registry.get_record.return_value = candidate
            with self.assertRaises(RuntimeError):
                deps._shared_gateway_policy_inputs(pending_redeploy=job())
        self.compile.assert_not_called()

    def test_old_authorization_row_blocks_pending_record_exception(self):
        self.store.get_asset_version.side_effect = None
        self.store.get_asset_version.return_value = SimpleNamespace(asset_version="1")
        with self.assertRaises(RuntimeError):
            deps._shared_gateway_policy_inputs(pending_redeploy=job())
        self.compile.assert_not_called()


if __name__ == "__main__":
    unittest.main()
