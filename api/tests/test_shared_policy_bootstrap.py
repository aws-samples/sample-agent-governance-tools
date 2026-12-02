"""An empty installation may register MCPs without creating an allow policy."""
import copy
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from agora.domains.identity.agent_policy_compiler import SharedGatewayPolicySpec
from agora.domains.identity.models import (
    AgentToolBinding, ApprovalState, DesiredState, EffectiveState,
)
from agora.domains.identity.shared_policy_provisioner import SharedPolicyProvisioner


class EmptyPolicyBootstrapTests(unittest.TestCase):
    def setUp(self):
        self.gateway_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:gateway/fixture"
        self.engine_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:policy-engine/engine"
        self.gateway = {
            "gatewayArn": self.gateway_arn,
            "policyEngineConfiguration": {"arn": self.engine_arn, "mode": "ENFORCE"},
            "interceptorConfigurations": [{"interceptionPoints": ["REQUEST"]}],
        }
        self.client = Mock()
        self.client.get_gateway.side_effect = lambda **_: copy.deepcopy(self.gateway)
        self.client.list_gateway_targets.return_value = {"items": []}
        self.client.list_policies.return_value = {"policies": []}
        self.store = Mock()
        self.store.get_agent_authorization_ledger_snapshot.return_value = SimpleNamespace(
            tool_bindings=(), identities=(),
        )
        self.store.list_domain_policy_rules.return_value = []
        self.provisioner = SharedPolicyProvisioner(self.client, self.store)
        self.spec = SharedGatewayPolicySpec(
            gateway_arn=self.gateway_arn, targets=(),
            invoke_scope="https://fixture/invoke", scope_names=("https://fixture/invoke",),
        )

    def provision(self):
        result = self.provisioner.provision(
            gateway_id="fixture", engine_id="engine",
            spec_without_interceptor=self.spec, created_by="test",
        )
        self.client.create_policy.assert_not_called()
        self.client.update_policy.assert_not_called()
        self.client.delete_policy.assert_not_called()
        return result

    def test_verified_empty_enforced_engine_needs_no_permit_policy(self):
        result = self.provision()
        self.assertTrue(result.ok)
        self.assertEqual(result.verdict, "empty_bootstrap")
        self.assertEqual(result.created, [])
        self.assertEqual(result.deleted, [])

    def test_existing_policy_is_preserved_and_refused(self):
        self.client.list_policies.return_value = {
            "policies": [{"policyId": "existing", "name": "existing-policy"}],
        }
        self.assertFalse(self.provision().ok)

    def test_unknown_policy_inventory_is_not_empty(self):
        self.client.list_policies.side_effect = RuntimeError("unavailable")
        result = self.provision()
        self.assertFalse(result.ok)
        self.assertEqual(result.verdict, "unknown")

    def test_missing_policy_response_key_is_not_empty(self):
        self.client.list_policies.return_value = {}
        self.assertFalse(self.provision().ok)

    def test_null_policy_list_is_not_empty(self):
        self.client.list_policies.return_value = {"policies": None}
        self.assertFalse(self.provision().ok)

    def test_null_target_list_is_not_empty(self):
        self.client.list_gateway_targets.return_value = {"items": None}
        self.assertFalse(self.provision().ok)

    def test_repeating_policy_cursor_is_not_empty(self):
        self.client.list_policies.return_value = {"policies": [], "nextToken": "repeated"}
        self.assertFalse(self.provision().ok)

    def test_unobserved_ledger_cannot_bootstrap(self):
        self.store.get_agent_authorization_ledger_snapshot.side_effect = RuntimeError("unavailable")
        self.assertFalse(self.provision().ok)
        self.client.list_policies.assert_not_called()

    def test_unknown_gateway_inventory_cannot_bootstrap(self):
        self.client.list_gateway_targets.side_effect = RuntimeError("unavailable")
        self.assertFalse(self.provision().ok)

    def test_non_enforcing_or_wrong_engine_cannot_bootstrap(self):
        for config in [
            {"arn": self.engine_arn, "mode": "LOG_ONLY"},
            {"arn": self.engine_arn + "-other", "mode": "ENFORCE"},
            {},
        ]:
            with self.subTest(config=config):
                self.gateway["policyEngineConfiguration"] = config
                self.assertFalse(self.provision().ok)

    def test_missing_interceptor_cannot_bootstrap(self):
        self.gateway["interceptorConfigurations"] = []
        self.assertFalse(self.provision().ok)

    def test_revoked_bindings_are_not_a_fresh_empty_ledger(self):
        binding = AgentToolBinding(
            agent_record_id="agent", asset_id="tool", asset_version="1",
            operation_id="read", gateway_id=self.gateway_arn,
            gateway_target_name="target", gateway_action="target___read",
            desired_state=DesiredState.REVOKED,
            approval_state=ApprovalState.APPROVED, effective_state=EffectiveState.REVOKED,
            policy_revision=1, created_by="test", updated_by="test",
        )
        self.store.get_agent_authorization_ledger_snapshot.return_value = SimpleNamespace(
            tool_bindings=(binding,), identities=(),
        )
        self.store.list_agent_tool_bindings.return_value = [binding]
        self.assertFalse(self.provision().ok)
        self.client.list_policies.assert_not_called()
