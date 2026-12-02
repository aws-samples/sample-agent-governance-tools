"""All HTTP review paths share claims, audit and confirmed Registry readback."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agora.domains.catalog.registry.models import RecordStatus
from agora.domains.governance import queue_router, router as routes
from agora.domains.governance.store import GovStore
from agora.shared import deps


@pytest.fixture
def env(monkeypatch):
    record = SimpleNamespace(record_id="asset", status=RecordStatus.PENDING_APPROVAL)
    registry = Mock()
    registry.get_record.side_effect = lambda *_: record
    registry.update_status.side_effect = lambda _reg, _id, status, *_, **__: (
        setattr(record, "status", status) or status
    )
    store = GovStore()
    principal = SimpleNamespace(principal_id="reviewer", is_admin=True, roles=("admin",))
    responsibility = Mock()
    for module in (deps, routes):
        monkeypatch.setattr(module, "get_current_principal", lambda _: principal)
        monkeypatch.setattr(module, "get_registry", lambda: registry, raising=False)
        monkeypatch.setattr(module, "get_registry_id", lambda: "registry", raising=False)
        monkeypatch.setattr(module, "get_asset_responsibility_port", lambda: responsibility, raising=False)
    monkeypatch.setattr(deps, "get_gov_store", lambda: store)
    monkeypatch.setattr(queue_router, "_hide_sibling_versions", Mock())
    app = FastAPI()
    app.include_router(routes.router)
    return SimpleNamespace(client=TestClient(app), record=record, registry=registry,
                           store=store, principal=principal, responsibility=responsibility)


@pytest.mark.parametrize("status, decision", [
    ("APPROVED", "APPROVE"), ("REJECTED", "REJECT"), ("DEPRECATED", "DEPRECATE"),
])
def test_legacy_patch_audits_actor_and_releases_confirmed_claim(env, status, decision):
    response = env.client.patch("/api/assets/asset/status",
                                json={"status": status, "reason": "reviewed reason"})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == status
    audit = env.store.list_decisions("asset")
    assert len(audit) == 1
    assert (audit[0].principal, audit[0].decision, audit[0].reason) == (
        "reviewer", decision, "reviewed reason")
    assert env.store.get_decision_claim("asset") is None


def test_legacy_patch_cannot_interleave_with_existing_queue_claim(env):
    claim = {"token": "queue-worker", "target": "REJECTED", "state": "in_progress"}
    env.store.claim_decision("asset", claim)
    response = env.client.patch("/api/assets/asset/status", json={"status": "APPROVED"})
    assert response.status_code == 409
    env.registry.update_status.assert_not_called()
    assert env.store.get_decision_claim("asset") == claim


def test_legacy_patch_audit_failure_prevents_registry_write(env):
    env.store.add_decision = Mock(side_effect=RuntimeError("audit unavailable"))
    response = env.client.patch("/api/assets/asset/status", json={"status": "APPROVED"})
    assert response.status_code == 502
    env.registry.update_status.assert_not_called()
    assert env.store.get_decision_claim("asset") is None


def test_legacy_patch_unknown_write_is_retained_and_never_replayed(env):
    env.registry.update_status.side_effect = TimeoutError("unknown remote result")
    for _ in range(2):
        response = env.client.patch("/api/assets/asset/status", json={"status": "APPROVED"})
        assert response.status_code == 502
    env.registry.update_status.assert_called_once()
    assert env.store.get_decision_claim("asset")["state"] == "unconfirmed"


def test_legacy_patch_rejects_nonadmin_before_read_or_write(env):
    env.principal.is_admin = False
    response = env.client.patch("/api/assets/asset/status", json={"status": "APPROVED"})
    assert response.status_code == 403
    env.registry.get_record.assert_not_called()
    env.registry.update_status.assert_not_called()


@pytest.mark.parametrize("status", ["PENDING_APPROVAL", "CREATING", "DRAFT", "UPDATING"])
def test_legacy_patch_does_not_expose_internal_lifecycle_transitions(env, status):
    response = env.client.patch("/api/assets/asset/status", json={"status": status})
    assert response.status_code == 400
    env.registry.update_status.assert_not_called()


def test_legacy_deprecation_does_not_submit_a_draft_for_approval(env):
    env.record.status = RecordStatus.DRAFT
    response = env.client.patch("/api/assets/asset/status", json={"status": "DEPRECATED"})
    assert response.status_code == 200
    env.registry.submit_for_approval.assert_not_called()
