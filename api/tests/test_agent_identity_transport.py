"""Uncertain client provisioning retains claims and never repeats Cognito creation."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from botocore.exceptions import ConnectionClosedError
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agora.domains.identity.agent_identity_issuer import AgentIdentityIssuer
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.service import IdentityService
from agora.domains.identity.store import InMemoryIdentityStore
from agora.domains.runtime import router as routes
from agora.domains.runtime.deploy.service import _provision_client_with_readback
from agora.shared import deps


def closed():
    return ConnectionClosedError(endpoint_url="https://private-provider.example/")


@pytest.fixture
def environment():
    store = InMemoryIdentityStore()
    store.release_managed_client_reservation = Mock(
        wraps=store.release_managed_client_reservation)
    cognito = Mock()
    paginator = cognito.get_paginator.return_value
    paginator.paginate.return_value = [{"UserPoolClients": []}]
    issuer = AgentIdentityIssuer(
        store, cognito_client=cognito, user_pool_id="pool", invoke_scope="invoke",
        reservation_poll_attempts=1, sleep=lambda _: None,
    )
    return issuer, store, cognito, paginator


@pytest.mark.parametrize("applied", [False, True])
def test_reservation_transport_failure_requires_readback_before_creation(environment, applied):
    issuer, store, cognito, _ = environment
    original = store.reserve_managed_client

    def uncertain(agent, token):
        if applied:
            original(agent, token)
        raise closed()

    store.reserve_managed_client = Mock(side_effect=uncertain)
    with pytest.raises(RuntimeError, match="readback") as caught:
        issuer.provision_managed_runtime_client_with_provenance("agent")
    assert caught.value.readback_required is True
    assert caught.value.record_id == "agent"
    assert (store.get_managed_client_reservation("agent") is not None) is applied
    store.reserve_managed_client.assert_called_once()
    cognito.create_user_pool_client.assert_not_called()
    store.release_managed_client_reservation.assert_not_called()


def test_lost_client_creation_response_keeps_claim_and_adopts_observed_client(environment):
    issuer, store, cognito, paginator = environment
    cognito.create_user_pool_client.side_effect = closed()
    with pytest.raises(RuntimeError, match="readback"):
        issuer.provision_managed_runtime_client_with_provenance("agent")
    assert store.get_managed_client_reservation("agent") is not None
    store.release_managed_client_reservation.assert_not_called()
    paginator.paginate.return_value = [{"UserPoolClients": [{
        "ClientId": "observed-client", "ClientName": issuer._client_name("agent"),
    }]}]
    result = issuer.provision_managed_runtime_client_with_provenance("agent")
    assert result.client_id == "observed-client"
    assert result.created is False
    assert cognito.create_user_pool_client.call_count == 1


def test_unobserved_reservation_does_not_wait_or_create_again(environment):
    issuer, store, cognito, paginator = environment
    store.reserve_managed_client("agent", "another-request")
    issuer._reservation_poll_attempts = 600
    with pytest.raises(RuntimeError, match="readback"):
        issuer.provision_managed_runtime_client_with_provenance("agent")
    assert paginator.paginate.call_count == 1
    cognito.create_user_pool_client.assert_not_called()
    store.release_managed_client_reservation.assert_not_called()


def test_client_completion_transport_failure_is_not_a_second_creation(environment):
    issuer, store, cognito, paginator = environment
    cognito.create_user_pool_client.return_value = {"UserPoolClient": {"ClientId": "client"}}
    original = store.complete_managed_client_reservation
    store.complete_managed_client_reservation = Mock(side_effect=closed())
    with pytest.raises(RuntimeError, match="readback"):
        issuer.provision_managed_runtime_client_with_provenance("agent")
    store.complete_managed_client_reservation = original
    paginator.paginate.return_value = [{"UserPoolClients": [{
        "ClientId": "client", "ClientName": issuer._client_name("agent"),
    }]}]
    assert issuer.provision_managed_runtime_client("agent") == "client"
    assert cognito.create_user_pool_client.call_count == 1
    store.release_managed_client_reservation.assert_not_called()


def test_lookup_failure_before_reservation_does_not_strand_a_new_claim(environment):
    issuer, store, cognito, paginator = environment
    paginator.paginate.side_effect = closed()
    with pytest.raises(RuntimeError, match="readback") as caught:
        issuer.provision_managed_runtime_client("agent")
    assert caught.value.phase == "client_lookup"
    assert store.get_managed_client_reservation("agent") is None
    cognito.create_user_pool_client.assert_not_called()


def test_transport_error_is_503_with_original_request_coordinates(environment, monkeypatch):
    issuer, store, _, _ = environment
    store.reserve_managed_client = Mock(side_effect=closed())
    admitted = []

    def create_job(source, meta, principal, **kwargs):
        admitted.append((source.asset_id, source.version, principal, kwargs["job_id"]))
        return _provision_client_with_readback(
            issuer.provision_managed_runtime_client_with_provenance, "agent", kwargs["job_id"])

    monkeypatch.setattr(deps, "get_deploy_service", lambda: SimpleNamespace(create_job=create_job))
    monkeypatch.setattr(deps, "get_source_store", lambda: SimpleNamespace(
        list_versions=lambda _: [SimpleNamespace(version="1.0.0", meta={"name": "agent"})],
    ))
    app = FastAPI()
    app.include_router(routes.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(
        SimpleNamespace(stage="test", auth_mode="test")))
    response = TestClient(app).post("/api/agent/deploy", json={
        "asset_id": "owner/agent", "version": "1.0.0", "request_id": "same-request-001",
    }, headers={"x-agora-principal": "owner", "x-agora-roles": "user"})
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["readback_required"] is True
    assert detail["request_id"] == "same-request-001"
    assert detail["job_id"] == admitted[0][3]
    assert detail["record_id"] == "agent"
    assert detail["phase"] == "managed_client:reservation_write"
    assert "private-provider.example" not in response.text
    assert "reservation_id" not in response.text
    store.reserve_managed_client.assert_called_once()
    store.release_managed_client_reservation.assert_not_called()
