"""Exercise decision requests using only the dedicated role's ledger operations.

This checks application compatibility, not AWS IAM policy evaluation.
"""
import base64
import copy
import json
import os
import unittest
from contextlib import ExitStack
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock, patch

from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.identity import access_router
from agora.domains.identity.authorization import AuthorizationService
from agora.domains.identity.delegation import DelegationService
from agora.domains.identity.dynamo_store import DynamoIdentityStore
from agora.domains.identity.models import (
    AgentToolBinding, ApprovalState, DelegationContext, DesiredState, EffectiveState,
    ExternalWorkloadIdentity,
)
from agora.domains.identity.workload import WorkloadAssertionVerifier, workload_assertion_message
from agora.shared.config import load_config


class RuntimeAuthorizerConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.environment = {
            "AGORA_ROLE": "lambda",
            "AGORA_STAGE": "dev",
            "AGORA_REGION": "us-east-1",
            "AGORA_REGISTRY_ID": "fixture-registry",
            "AGORA_REGISTRY_NAMESPACE": "agent-registry",
            "AGORA_TABLE_NAME": "fixture-catalog",
            "AGORA_BUCKET_NAME": "fixture-artifacts",
            "AGORA_IDENTITY_TABLE": "fixture-identity",
            "AGORA_DEPLOY_COGNITO_DISCOVERY_URL":
                "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_fixture/.well-known/openid-configuration",
            "AGORA_DEPLOY_COGNITO_CLIENT_ID": "fixture-machine-client",
            "AGORA_DEPLOY_COGNITO_SCOPE": "https://fixture/invoke",
            "AGORA_AUTHORIZATION_MODE": "agent_policy",
            "AGORA_POLLER_ENABLED": "0",
        }

    def test_decision_lambda_does_not_require_gateway_control_plane(self):
        with patch.dict(os.environ, self.environment, clear=True):
            config = load_config()
        self.assertEqual(config.role, "lambda")
        self.assertEqual(config.authorization_mode, "agent_policy")

    def test_partial_gateway_configuration_still_fails(self):
        with patch.dict(os.environ, {
            **self.environment, "AGORA_M2_OAUTH_GATEWAY_ID": "partial",
        }, clear=True):
            with self.assertRaisesRegex(ValueError, "M2 OAuth configuration is incomplete"):
                load_config()

    def test_portal_still_requires_gateway_configuration(self):
        with patch.dict(os.environ, {
            **self.environment, "AGORA_ROLE": "portal",
            "AGORA_WEB_BASE_URL": "https://portal.example.test",
            "AGORA_AUTH_MODE": "cognito",
            "AGORA_DEPLOY_AGENT_SHARED_POLICY_ARN": "arn:aws:iam::123456789012:policy/shared",
            "AGORA_DEPLOY_AGENT_PERMISSIONS_BOUNDARY_ARN": "arn:aws:iam::123456789012:policy/boundary",
        }, clear=True):
            with self.assertRaisesRegex(ValueError, "M2 OAuth configuration is incomplete"):
                load_config()


class RestrictedLedger:
    def __init__(self):
        self.rows = {}
        self.calls = []
        self.deny_audit = False

    def get_item(self, *, Key, **kwargs):
        self.calls.append(("GetItem", Key["PK"]))
        if not Key["PK"].startswith(("AGENT#", "DELEGATION#")):
            raise AssertionError("Unexpected authorizer read")
        item = self.rows.get((Key["PK"], Key["SK"]))
        return {"Item": copy.deepcopy(item)} if item else {}

    def put_item(self, *, Item, **kwargs):
        self.calls.append(("PutItem", Item["PK"]))
        if not Item["PK"].startswith(("WORKLOAD#", "INVOCATION#")):
            raise AssertionError("Authorizer cannot modify approval/delegation rows")
        if self.deny_audit and Item["PK"].startswith("INVOCATION#"):
            raise ClientError({"Error": {"Code": "AccessDeniedException"}}, "PutItem")
        key = (Item["PK"], Item["SK"])
        if kwargs.get("ConditionExpression") and key in self.rows:
            raise ClientError({"Error": {"Code": "ConditionalCheckFailedException"}}, "PutItem")
        self.rows[key] = copy.deepcopy(Item)
        return {}

    def seed(self, pk, sk, model):
        self.rows[(pk, sk)] = {"PK": pk, "SK": sk, "data": jsonable_encoder(model)}


class RuntimeAuthorizationTests(unittest.TestCase):
    def setUp(self):
        patches = ExitStack()
        self.addCleanup(patches.close)
        self.table = RestrictedLedger()
        self.store = DynamoIdentityStore(
            table_name="identity", region="us-east-1", table=self.table,
        )
        self.handle = "synthetic-delegation-handle-for-tests"
        self.workload_id = "agora-agent-fixture"
        self.context = DelegationContext(
            handle_hash=DelegationService.hash_handle(self.handle), principal_id="alice",
            agent_id="agent", invocation_id="invocation", workload_id=self.workload_id,
            created_at=900, expires_at=1100, allowed_asset_ids=("tool",),
        )
        self.table.seed(f"DELEGATION#{self.context.handle_hash}", "CONTEXT", self.context)
        self.binding = AgentToolBinding(
            agent_record_id="agent", asset_id="tool", asset_version="1", operation_id="read",
            gateway_id="gateway", gateway_target_name="target", gateway_action="read",
            approval_state=ApprovalState.APPROVED, desired_state=DesiredState.ALLOWED,
            effective_state=EffectiveState.ACTIVE, policy_revision=1,
            created_by="owner", updated_by="admin",
        )
        self.binding_key = self.store._tool_sk("tool", "1", "read")
        self.table.seed("AGENT#agent", self.binding_key, self.binding)
        self.key = Ed25519PrivateKey.generate()
        public_key = self.encode(self.key.public_key().public_bytes_raw())
        self.public_key = public_key
        registry = Mock()
        registry.get_record.return_value = SimpleNamespace(
            status=RecordStatus.APPROVED, descriptor_type=DescriptorType.AGENT,
            descriptors={}, record_id="agent",
        )
        dependencies = {
            "get_workload_token_verifier": lambda: Mock(),
            "get_registry": lambda: registry,
            "get_registry_id": lambda: "fixture-registry",
            "get_identity_store": lambda: self.store,
            "delegated_workload_binding": lambda _: (self.workload_id, public_key),
            "get_workload_assertion_verifier": lambda: WorkloadAssertionVerifier(
                now=lambda: 1000, claim_nonce=self.store.claim_workload_nonce,
            ),
            "get_delegation_service": lambda: DelegationService(self.store, now=lambda: 1000),
            "get_authorization_service": lambda: AuthorizationService(
                self.store, asset_version=lambda _: "1", now=lambda: 1000,
            ),
            "load_config": lambda: SimpleNamespace(authorization_mode="agent_policy"),
        }
        for name, value in dependencies.items():
            patches.enter_context(patch.object(access_router, name, value))

    @staticmethod
    def encode(raw):
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    def decide(self, nonce="fixture-nonce-00000000000000000001"):
        body = access_router.AuthorizationRequest(
            delegation_handle=self.handle, agent_id="agent", asset_id="tool", operation_id="read",
        )
        signature = self.key.sign(workload_assertion_message(
            workload_id=self.workload_id, timestamp=1000, nonce=nonce,
            request_body=body.model_dump(mode="json"),
        ))
        request = SimpleNamespace(headers={
            "x-agora-workload-id": self.workload_id,
            "x-agora-workload-timestamp": "1000",
            "x-agora-workload-nonce": nonce,
            "x-agora-workload-signature": self.encode(signature),
        })
        return access_router.decide_authorization(body, request)

    def test_allowed_decision_persists_nonce_and_audit_with_scoped_operations(self):
        response = self.decide()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(json.loads(response.body)["decision"], "ALLOW")
        self.assertEqual(self.table.calls, [
            ("PutItem", f"WORKLOAD#{self.workload_id}"),
            ("GetItem", f"DELEGATION#{self.context.handle_hash}"),
            ("GetItem", "AGENT#agent"),
            ("PutItem", "INVOCATION#invocation"),
        ])

    def test_replay_is_rejected_using_persisted_nonce_across_verifier_instances(self):
        self.assertEqual(self.decide().status_code, 200)
        self.assertEqual(self.decide().status_code, 401)
        self.assertEqual(sum(action == "PutItem" and pk.startswith("INVOCATION#")
                             for action, pk in self.table.calls), 1)

    def test_unapproved_binding_is_denied_and_audited(self):
        self.table.seed("AGENT#agent", self.binding_key, replace(
            self.binding, approval_state=ApprovalState.REQUESTED,
        ))
        response = self.decide()
        self.assertEqual(response.status_code, 403)
        self.assertEqual(json.loads(response.body)["decision"], "DENY")
        self.assertIn(("PutItem", "INVOCATION#invocation"), self.table.calls)

    def test_revoked_delegation_is_denied(self):
        self.table.seed(f"DELEGATION#{self.context.handle_hash}", "CONTEXT", replace(
            self.context, revoked_at=999,
        ))
        self.assertEqual(self.decide().status_code, 403)
        self.assertNotIn(("GetItem", "AGENT#agent"), self.table.calls)

    def test_enrolled_external_workload_uses_identity_read_without_control_plane_writes(self):
        self.table.seed("AGENT#agent", "EXTERNAL_WORKLOAD", ExternalWorkloadIdentity(
            agent_id="agent", workload_id=self.workload_id, public_key=self.public_key,
        ))
        with patch.object(access_router, "delegated_workload_binding", return_value=("", "")):
            self.assertEqual(self.decide().status_code, 200)
        self.assertEqual(self.table.calls[0], ("GetItem", "AGENT#agent"))

    def test_audit_access_denied_never_returns_allow(self):
        self.table.deny_audit = True
        with self.assertRaises(HTTPException) as caught:
            self.decide()
        self.assertEqual(caught.exception.status_code, 503)
