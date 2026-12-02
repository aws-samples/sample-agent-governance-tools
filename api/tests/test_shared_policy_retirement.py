"""Explicit last-binding retirement preserves the normal empty-compile guard."""
import copy
import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock, patch

from agora.domains.identity.agent_policy_compiler import (
    SharedGatewayPolicySpec,
)
from agora.domains.identity.models import (
    AgentToolBinding, ApprovalState, DesiredState, EffectiveState,
)
from agora.domains.identity.shared_policy_provisioner import (
    SharedPolicyProvisioner, policy_name,
)
from agora.domains.identity import access_router


class EmptyPolicyRetirementTests(unittest.TestCase):
    def setUp(self):
        self.gateway = "arn:aws:bedrock-agentcore:us-east-1:123456789012:gateway/fixture"
        self.engine = "arn:aws:bedrock-agentcore:us-east-1:123456789012:policy-engine/engine"
        self.name = policy_name(self.gateway, 1, "coarse-gate")
        self.policies = [{"name": self.name, "policyId": "owned"}]
        self.binding = AgentToolBinding(
            agent_record_id="agent", asset_id="tool", asset_version="1",
            operation_id="read", gateway_id=self.gateway,
            gateway_target_name="target", gateway_action="target___read",
            desired_state=DesiredState.REVOKED,
            approval_state=ApprovalState.APPROVED, effective_state=EffectiveState.REVOKED,
            policy_revision=1, created_by="test", updated_by="test",
        )
        self.store = Mock()
        self.store.get_agent_authorization_ledger_snapshot.return_value = SimpleNamespace(
            tool_bindings=(self.binding,), identities=(),
        )
        self.store.list_agent_tool_bindings.return_value = [self.binding]
        self.store.list_domain_policy_rules.return_value = []
        self.client = Mock()
        self.client.get_gateway.return_value = {
            "gatewayArn": self.gateway,
            "policyEngineConfiguration": {"arn": self.engine, "mode": "ENFORCE"},
            "interceptorConfigurations": [{"interceptionPoints": ["REQUEST"]}],
        }
        self.client.list_gateway_targets.return_value = {"items": []}
        self.client.list_policies.side_effect = lambda **_: {"policies": copy.deepcopy(self.policies)}
        self.client.get_policy.return_value = {
            "name": self.name, "status": "ACTIVE",
            "definition": {"cedar": {"statement":
                f'permit(principal, action, resource == AgentCore::Gateway::"{self.gateway}");'}},
        }
        self.client.delete_policy.side_effect = lambda **_: self.policies.clear()
        self.provisioner = SharedPolicyProvisioner(self.client, self.store, sleep=lambda _: None)
        self.spec = SharedGatewayPolicySpec(
            gateway_arn=self.gateway, targets=(),
            invoke_scope="https://fixture/invoke", scope_names=("https://fixture/invoke",),
        )

    def run_retirement(self, enabled=True):
        result = self.provisioner.provision(
            gateway_id="fixture", engine_id="engine",
            spec_without_interceptor=self.spec, created_by="test",
            allow_empty_decommission=enabled,
        )
        self.client.create_policy.assert_not_called()
        self.client.update_policy.assert_not_called()
        return result

    def test_explicit_revocation_deletes_only_observed_owned_policy(self):
        result = self.run_retirement()
        self.assertTrue(result.ok)
        self.assertEqual(result.verdict, "empty_retired")
        self.assertEqual(result.deleted, [self.name])
        self.client.delete_policy.assert_called_once_with(policyEngineId="engine", policyId="owned")

    def test_ordinary_provision_still_refuses_empty_replacement(self):
        self.assertFalse(self.run_retirement(enabled=False).ok)
        self.client.delete_policy.assert_not_called()

    def test_already_empty_is_idempotent(self):
        self.policies.clear()
        self.assertTrue(self.run_retirement().ok)
        self.client.delete_policy.assert_not_called()

    def test_purge_with_no_remaining_bindings_can_retire(self):
        self.store.get_agent_authorization_ledger_snapshot.return_value = SimpleNamespace(
            tool_bindings=(), identities=(),
        )
        self.assertTrue(self.run_retirement().ok)

    def test_foreign_policy_preserves_every_policy(self):
        self.policies.append({"name": "foreign-policy", "policyId": "foreign"})
        self.assertFalse(self.run_retirement().ok)
        self.client.delete_policy.assert_not_called()

    def test_unobserved_or_mismatched_policy_scope_is_preserved(self):
        for definition in [{}, {"cedar": {"statement": "permit(principal, action, resource);"}}]:
            with self.subTest(definition=definition):
                self.client.get_policy.return_value["definition"] = definition
                self.assertFalse(self.run_retirement().ok)
                self.client.delete_policy.assert_not_called()

    def test_unknown_ledger_cannot_retire(self):
        self.store.get_agent_authorization_ledger_snapshot.side_effect = RuntimeError("unavailable")
        self.assertFalse(self.run_retirement().ok)
        self.client.delete_policy.assert_not_called()

    def test_changed_ledger_stops_before_deletion(self):
        active = replace(self.binding, desired_state=DesiredState.ALLOWED)
        self.provisioner.observe_policy_ledger = Mock(side_effect=[
            ((self.binding,), (), ""), ((self.binding,), (), ""), ((active,), (), ""),
        ])
        self.assertFalse(self.run_retirement().ok)
        self.client.delete_policy.assert_not_called()

    def test_wrong_engine_or_non_enforcing_gateway_preserves_policies(self):
        for config in [{"arn": self.engine, "mode": "LOG_ONLY"},
                       {"arn": self.engine + "-other", "mode": "ENFORCE"}]:
            with self.subTest(config=config):
                self.client.get_gateway.return_value["policyEngineConfiguration"] = config
                self.assertFalse(self.run_retirement().ok)
                self.client.delete_policy.assert_not_called()

    def test_accepted_delete_without_absence_is_not_success(self):
        self.client.delete_policy.side_effect = lambda **_: None
        result = self.run_retirement()
        self.assertFalse(result.ok)
        self.assertEqual(result.deleted, [])
        self.client.delete_policy.assert_called_once()

    def test_owner_can_revoke_a_binding_after_its_source_version_changes(self):
        self.store.get_agent_tool_binding.return_value = self.binding
        with (
            patch.object(access_router, "_require_agent_owner_or_admin",
                         return_value=(SimpleNamespace(record_id="agent"),
                                       SimpleNamespace(principal_id="owner"))),
            patch.object(access_router, "get_identity_store", return_value=self.store),
            patch.object(access_router, "_build_tool_binding") as build,
            patch.object(access_router, "_observe_tool_binding_revocation",
                         return_value={"revocation": {"status": "revoked"}}),
            patch.object(access_router, "_provision_shared_policy_after_ledger_commit"),
        ):
            response = access_router.put_agent_tool_binding(
                "agent", "tool", "1", "read",
                access_router.ToolBindingInput(desired_state="REVOKED"),
                Mock(),
            )
        build.assert_not_called()
        self.assertEqual(response["revocation"]["status"], "revoked")
        self.assertEqual(self.store.put_agent_tool_binding.call_args.args[0].desired_state,
                         DesiredState.REVOKED)

    def test_retirement_readback_updates_effective_state_conditionally(self):
        previous = replace(self.binding, desired_state=DesiredState.ALLOWED,
                           effective_state=EffectiveState.ACTIVE)
        self.assert_retirement_readback(previous)

    def test_unconfirmed_revoke_can_resume_policy_retirement(self):
        self.assert_retirement_readback(
            replace(self.binding, effective_state=EffectiveState.UNKNOWN),
        )

    def assert_retirement_readback(self, previous):
        pending = replace(self.binding, effective_state=EffectiveState.UNKNOWN)
        self.store.get_agent_tool_binding.side_effect = [previous, pending]
        self.store.set_agent_tool_binding_effective_state.return_value = self.binding
        with (
            patch.object(access_router, "_require_agent_owner_or_admin",
                         return_value=(SimpleNamespace(record_id="agent"),
                                       SimpleNamespace(principal_id="owner"))),
            patch.object(access_router, "get_identity_store", return_value=self.store),
            patch.object(access_router, "_observe_tool_binding_revocation",
                         return_value={"revocation": {"status": "unknown"}}),
            patch.object(access_router, "_provision_shared_policy_after_ledger_commit",
                         return_value={"ok": True, "verdict": "empty_retired"}),
        ):
            response = access_router.put_agent_tool_binding(
                "agent", "tool", "1", "read",
                access_router.ToolBindingInput(desired_state="REVOKED"), Mock(),
            )
        self.assertEqual(response["effective_state"], "REVOKED")
        self.assertEqual(response["revocation"]["status"], "revoked")
        self.store.set_agent_tool_binding_effective_state.assert_called_once_with(
            pending, effective_state=EffectiveState.REVOKED, policy_revision=1,
        )
        self.store.append_audit.assert_called_once()

    def test_previously_observed_revocation_is_idempotent(self):
        result = access_router._revocation_observation(self.binding, None)
        self.assertEqual(result["status"], "revoked")


if __name__ == "__main__":
    unittest.main()
