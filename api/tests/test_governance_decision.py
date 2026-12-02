"""Reviewer intent must not be reported as an applied Registry decision."""
from contextlib import ExitStack
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException

from agora.domains.catalog.registry.models import RecordStatus
from agora.domains.governance import queue_router
from agora.domains.governance.store import GovStore
from agora.shared import deps


class DecisionTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.store = GovStore()
        self.stack.enter_context(patch.object(deps, "get_gov_store", lambda: self.store))
        self.registry = Mock()
        self.registry.get_record.return_value = SimpleNamespace(status=RecordStatus.PENDING_APPROVAL)
        self.registry.update_status.side_effect = (
            lambda _reg, _rid, status, **_: setattr(
                self.registry.get_record.return_value, "status", status))
        self.stack.enter_context(patch.object(
            deps, "get_current_principal", lambda _request: SimpleNamespace(principal_id="reviewer"),
        ))
        self.stack.enter_context(patch.object(deps, "get_registry", lambda: self.registry))
        self.stack.enter_context(patch.object(deps, "get_registry_id", lambda: "fixture-registry"))
        self.stack.enter_context(patch.object(deps, "get_asset_responsibility_port", Mock()))
        self.clear = self.stack.enter_context(patch.object(queue_router.approval_block, "clear"))
        self.hide = self.stack.enter_context(patch.object(queue_router, "_hide_sibling_versions"))

    def decide(self, decision):
        return queue_router._decide("record", decision, {"reason": "review rationale"}, object())

    def test_rejection_update_error_is_unconfirmed_not_success(self):
        self.registry.update_status.side_effect = RuntimeError("private upstream diagnostic")
        with self.assertRaises(HTTPException) as caught:
            self.decide("REJECT")
        self.assertEqual(caught.exception.status_code, 502)
        self.assertEqual(caught.exception.detail["code"], "registry_decision_unconfirmed")
        self.assertNotIn("private upstream diagnostic", str(caught.exception.detail))
        self.registry.update_status.assert_called_once()
        self.assertEqual(self.store.list_decisions("record")[0].decision, "REJECT")
        self.clear.assert_not_called()
        self.hide.assert_not_called()

    def test_rejection_success_preserves_response_and_intent_audit(self):
        response = self.decide("REJECT")
        self.assertEqual(response["decision"], "REJECT")
        self.registry.update_status.assert_called_once_with(
            "fixture-registry", "record", RecordStatus.REJECTED, reason="review rationale",
        )
        self.assertEqual(len(self.store.list_decisions("record")), 1)
        self.clear.assert_not_called()

    def test_approval_cleanup_requires_successful_registry_update(self):
        self.registry.update_status.side_effect = TimeoutError("unconfirmed")
        with self.assertRaises(HTTPException):
            self.decide("APPROVE")
        self.clear.assert_not_called()
        self.hide.assert_not_called()

    def test_approval_success_runs_cleanup_after_registry_update(self):
        order = []
        def update(_reg, _rid, status, **_):
            self.registry.get_record.return_value.status = status
            order.append("registry")
        self.registry.update_status.side_effect = update
        self.clear.side_effect = lambda *args, **kwargs: order.append("clear")
        self.hide.side_effect = lambda *args, **kwargs: order.append("hide")
        self.assertEqual(self.decide("APPROVE")["decision"], "APPROVE")
        self.assertEqual(order, ["registry", "clear", "hide"])

    def test_in_progress_is_explicit_409_and_never_mutates(self):
        self.store.claim_decision("record", {
            "token": "worker", "target": "REJECTED", "state": "in_progress",
        })
        with self.assertRaises(HTTPException) as caught:
            self.decide("APPROVE")
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(caught.exception.detail["code"], "registry_decision_in_progress")
        self.registry.update_status.assert_not_called()

    def test_unknown_retry_reports_pending_then_confirms_without_replaying(self):
        self.registry.update_status.side_effect = TimeoutError("lost response")
        with self.assertRaises(HTTPException):
            self.decide("APPROVE")
        with self.assertRaises(HTTPException) as caught:
            self.decide("APPROVE")
        self.assertEqual(caught.exception.status_code, 502)
        self.assertEqual(caught.exception.detail["observed_status"], "PENDING_APPROVAL")
        self.assertTrue(caught.exception.detail["recovery_required"])
        self.registry.get_record.return_value.status = RecordStatus.APPROVED
        self.assertEqual(self.decide("APPROVE")["decision"], "APPROVE")
        self.registry.update_status.assert_called_once()
        self.assertEqual(len(self.store.list_decisions("record")), 1)
        self.assertIsNone(self.store.get_decision_claim("record"))


if __name__ == "__main__":
    unittest.main()
