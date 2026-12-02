"""Two API processes must not perform the same deployment side effect together."""
import copy
import threading
import unittest
from unittest.mock import Mock, patch

from botocore.exceptions import ClientError

from agora.domains.runtime.deploy.jobs_dynamo import DynamoJobStore
from agora.domains.runtime.deploy.models import DeployJob, DeployPhase, SourceRef
from agora.domains.runtime.deploy.service import DeployService


class SharedStore:
    supports_poll_claims = True

    def __init__(self):
        self.row = DeployJob("job", DeployPhase.BUILDING, "owner",
                             SourceRef("owner/tool", "1.0.0"), {}, "codezip")
        self.lock = threading.Lock()
        self.claim = None
        self.expired = False

    def get(self, _):
        return copy.deepcopy(self.row)

    def claim_poll(self, job_id, owner, **_):
        with self.lock:
            if self.expired:
                return "expired"
            if self.claim:
                return "busy"
            self.claim = owner
            return "acquired"

    def release_poll(self, job_id, owner):
        with self.lock:
            assert self.claim == owner
            self.claim = None
            return True

    def put_if_phase(self, row, phase, revision):
        with self.lock:
            if self.row.phase != phase or self.row.state_revision != revision:
                return False
            self.row = copy.deepcopy(row)
            return True


def service(store):
    return DeployService(
        port=Mock(), store=store, gateway_id="gateway", exec_role_arn="role",
        source_store=Mock(), registry=Mock(), registry_id="registry", gate=Mock(),
        now=lambda: "2026-10-28T00:00:00Z", new_id=lambda: "unused",
    )


class PollClaimTests(unittest.TestCase):
    def test_two_processes_do_not_enter_side_effect_together(self):
        store = SharedStore()
        owner, observer = service(store), service(store)
        entered, release = threading.Event(), threading.Event()
        calls, errors = [], []

        def advance(job, *_args, **_kwargs):
            calls.append(job.job_id)
            if len(calls) > 1:
                raise AssertionError("Concurrent external mutation")
            entered.set()
            if not release.wait(5):
                raise TimeoutError("test synchronization failed")
            job.phase = DeployPhase.REGISTERING_TARGET
            return job

        def run():
            try:
                owner.poll("job")
            except Exception as error:
                errors.append(error)

        with patch("agora.domains.runtime.deploy.service.advance", advance):
            thread = threading.Thread(target=run)
            thread.start()
            try:
                self.assertTrue(entered.wait(5))
                self.assertEqual(observer.poll("job").phase, DeployPhase.BUILDING)
            finally:
                release.set()
                thread.join(5)
        self.assertEqual(errors, [])
        self.assertEqual(calls, ["job"])
        self.assertEqual(store.row.phase, DeployPhase.REGISTERING_TARGET)
        self.assertIsNone(store.claim)

    def test_expired_claim_requires_readback_without_side_effect(self):
        store = SharedStore()
        store.expired = True
        with patch("agora.domains.runtime.deploy.service.advance") as advance:
            result = service(store).poll("job")
        self.assertEqual(result.phase, DeployPhase.BUILD_READBACK_REQUIRED)
        self.assertEqual(result.error["phase"], "advance_readback_required")
        advance.assert_not_called()

    def test_claim_released_if_step_raises(self):
        store = SharedStore()
        with patch("agora.domains.runtime.deploy.service.advance", side_effect=ValueError("test")):
            with self.assertRaises(ValueError):
                service(store).poll("job")
        self.assertIsNone(store.claim)

    def test_dynamo_claim_is_conditional_and_expiry_does_not_steal(self):
        table = Mock()
        store = DynamoJobStore(table_name="jobs", region="us-east-1", client=table)
        self.assertEqual(store.claim_poll("job", "owner-a", now=100), "acquired")
        self.assertEqual(table.put_item.call_args.kwargs["ConditionExpression"],
                         "attribute_not_exists(PK)")
        table.put_item.side_effect = ClientError(
            {"Error": {"Code": "ConditionalCheckFailedException"}}, "PutItem")
        table.get_item.return_value = {"Item": {"owner": "owner-a", "lease_deadline": 200}}
        self.assertEqual(store.claim_poll("job", "owner-b", now=150), "busy")
        self.assertEqual(store.claim_poll("job", "owner-b", now=250), "expired")
        self.assertEqual(table.get_item.call_count, 2)

    def test_release_does_not_delete_another_owner_claim(self):
        table = Mock()
        table.delete_item.side_effect = ClientError(
            {"Error": {"Code": "ConditionalCheckFailedException"}}, "DeleteItem")
        store = DynamoJobStore(table_name="jobs", region="us-east-1", client=table)
        self.assertFalse(store.release_poll("job", "wrong-owner"))
        self.assertEqual(table.delete_item.call_args.kwargs["ExpressionAttributeValues"],
                         {":owner": "wrong-owner"})
