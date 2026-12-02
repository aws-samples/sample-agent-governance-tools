"""Delegation lifetime and revocation are enforced without waiting for Dynamo TTL cleanup."""
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.identity import access_router as routes
from agora.domains.identity.delegation import DelegationError, DelegationService
from agora.domains.identity.models import Principal
from agora.domains.identity.store import InMemoryIdentityStore


@pytest.fixture
def env(monkeypatch):
    store = InMemoryIdentityStore()
    clock = [1000]
    delegation = DelegationService(store, now=lambda: clock[0])
    principal = [Principal("owner", ("user",), "cognito", token_expires_at=1200)]
    record = SimpleNamespace(
        descriptor_type=DescriptorType.AGENT, status=RecordStatus.APPROVED, owner_user="owner",
        descriptors={"agent": {"runtimeArn": "fixture-runtime"}},
    )
    monkeypatch.setattr(routes, "current_principal", lambda _: principal[0])
    monkeypatch.setattr(routes, "get_registry", lambda: SimpleNamespace(get_record=lambda *_: record))
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "get_identity_store", lambda: store)
    monkeypatch.setattr(routes, "get_delegation_service", lambda: delegation)
    monkeypatch.setattr(routes, "enforce_agent_invoke_gate", Mock())
    app = FastAPI()
    app.include_router(routes.router)
    return SimpleNamespace(client=TestClient(app), store=store, service=delegation,
                           principal=principal, clock=clock)


def issue(env):
    return env.service.issue(principal_id="owner", agent_id="agent", workload_id="workload")[0]


def test_invocation_cannot_outlive_verified_access_token(env):
    response = env.client.post("/api/invocations", json={"agent_id": "agent"})
    assert response.status_code == 200, response.text
    assert response.json()["expires_at"] == 1200


@pytest.mark.parametrize("expires", [0, 999, 1000, 1059])
def test_expired_or_nearly_expired_login_cannot_mint_new_handle(env, expires):
    env.principal[0] = replace(env.principal[0], token_expires_at=expires)
    response = env.client.post("/api/invocations", json={"agent_id": "agent"})
    assert response.status_code == 401


@pytest.mark.parametrize("admin", [False, True])
def test_owner_or_admin_revoke_readback_and_old_handle_deny(env, admin):
    handle = issue(env)
    if admin:
        env.principal[0] = Principal("administrator", ("admin",), "cognito")
    response = env.client.post("/api/invocations/revoke", json={"delegation_handle": handle})
    assert response.status_code == 200, response.text
    assert response.json()["outcome"] == "revoked"
    with pytest.raises(DelegationError):
        env.service.validate(handle, agent_id="agent", workload_id="workload")
    # Revocation is per invocation: another authorized invocation is independent.
    env.service.validate(issue(env), agent_id="agent", workload_id="workload")
    again = env.client.post("/api/invocations/revoke", json={"delegation_handle": handle})
    assert again.json()["outcome"] == "already_revoked"


def test_other_principal_cannot_revoke_known_handle(env):
    handle = issue(env)
    env.principal[0] = Principal("other", ("user",), "cognito")
    response = env.client.post("/api/invocations/revoke", json={"delegation_handle": handle})
    assert response.status_code == 403
    env.service.validate(handle, agent_id="agent", workload_id="workload")


def test_revoke_audit_failure_never_claims_success(env):
    handle = issue(env)
    env.store.append_audit = Mock(side_effect=RuntimeError("audit unavailable"))
    response = env.client.post("/api/invocations/revoke", json={"delegation_handle": handle})
    assert response.status_code == 503
    env.service.validate(handle, agent_id="agent", workload_id="workload")


def test_revoke_noop_or_unobservable_write_is_not_reported_as_complete(env, monkeypatch):
    handle = issue(env)
    monkeypatch.setattr(env.service, "revoke", Mock())
    response = env.client.post("/api/invocations/revoke", json={"delegation_handle": handle})
    assert response.status_code == 503
    env.service.validate(handle, agent_id="agent", workload_id="workload")


def test_expiration_denies_even_while_row_still_exists(env):
    handle = issue(env)
    env.clock[0] = 1900
    assert env.store.get_delegation(env.service.hash_handle(handle))
    with pytest.raises(DelegationError):
        env.service.validate(handle, agent_id="agent", workload_id="workload")


def test_playground_observation_also_caps_human_token_snapshot(env, monkeypatch):
    from agora.domains.playground import router as playground

    monkeypatch.setattr(playground, "get_delegation_service", lambda: env.service)
    handle = playground._observation_call_handle("agent", env.principal[0], {"descriptors": {}})
    assert handle
    assert env.store.get_delegation(env.service.hash_handle(handle)).expires_at == 1200
    env.principal[0] = replace(env.principal[0], token_expires_at=1059)
    assert playground._observation_call_handle("agent", env.principal[0], {"descriptors": {}}) is None


def test_explicit_issuer_cap_uses_issuance_time_and_cannot_extend_existing_token(env):
    env.clock[0] = 1020
    handle, context = env.service.issue(
        principal_id="owner", agent_id="agent", workload_id="", max_expires_at=1080,
    )
    assert context.expires_at == 1080
    env.clock[0] = 1080
    with pytest.raises(DelegationError):
        env.service.validate(handle, agent_id="agent", workload_id="")
