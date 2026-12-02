"""Published catalog source remains usable; unapproved source stays owner-only."""
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agora.domains.catalog import router as routes
from agora.domains.catalog.registry.models import DescriptorType, RecordStatus, RegistryRecord
from agora.domains.catalog.sourcestore.models import Manifest, ManifestEntry, VersionRecord, VersionStatus
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.service import IdentityService

BASE = "/api/source/assets/owner/sample/versions"


@pytest.fixture
def environment(monkeypatch):
    manifest = Manifest(entries=(ManifestEntry("SKILL.md", 4, "a" * 64, "v1"),))
    source = VersionRecord(
        "owner/sample", "1.0.0", "skill", "skill/owner/sample/1.0.0/",
        VersionStatus.PUBLISHED, manifest, published_by="owner",
    )
    record = RegistryRecord(
        "record", "reg", "sample", DescriptorType.SKILL, "1.0.0",
        RecordStatus.PENDING_APPROVAL, owner_user="owner",
        descriptors={"skill": {"sourcePrefix": source.s3_prefix}},
    )
    sources = [source]
    records = [record]
    store = SimpleNamespace(
        list_versions=lambda _: sources,
        get_manifest=Mock(return_value=manifest),
        read_file=Mock(return_value=b"test"),
    )
    registry = SimpleNamespace(
        find_by_source_asset_id=lambda *_: records,
        get_record=lambda *_: records[0],
    )
    monkeypatch.setattr(routes, "get_source_store", lambda: store)
    monkeypatch.setattr(routes, "get_registry", lambda: registry)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "reg")
    monkeypatch.setattr(routes, "_count_download", lambda *_: None)
    app = FastAPI()
    app.include_router(routes.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(
        SimpleNamespace(auth_mode="test", stage="test")))
    return TestClient(app), store, sources, records


def headers(user="member", role="user"):
    return {"x-agora-principal": user, "x-agora-roles": role}


@pytest.mark.parametrize("suffix", ["/1.0.0/files/SKILL.md", "/1.0.0/archive"])
@pytest.mark.parametrize("status", [
    RecordStatus.PENDING_APPROVAL, RecordStatus.REJECTED, RecordStatus.DEPRECATED,
])
def test_private_source_denies_members_before_content_reads(environment, suffix, status):
    client, store, _, records = environment
    records[0] = replace(records[0], status=status)
    assert client.get(BASE + suffix, headers=headers()).status_code == 404
    store.get_manifest.assert_not_called()
    store.read_file.assert_not_called()


@pytest.mark.parametrize("user,role", [("owner", "user"), ("reviewer", "admin")])
def test_owner_and_admin_can_review_private_source(environment, user, role):
    client, _, _, _ = environment
    assert client.get(BASE + "/1.0.0/files/SKILL.md", headers=headers(user, role)).status_code == 200
    assert client.get(BASE + "/1.0.0/archive", headers=headers(user, role)).status_code == 200


def test_approved_catalog_source_is_readable_and_lists_only_visible_versions(environment):
    client, _, sources, records = environment
    records[0] = replace(records[0], status=RecordStatus.APPROVED)
    sources.append(replace(sources[0], version="2.0.0"))
    records.append(replace(records[0], version="2.0.0", status=RecordStatus.PENDING_APPROVAL))
    assert client.get(BASE + "/1.0.0/files/SKILL.md", headers=headers()).status_code == 200
    assert client.get(BASE + "/1.0.0/archive", headers=headers()).status_code == 200
    result = client.get(BASE, headers=headers())
    assert result.status_code == 200
    assert [item["version"] for item in result.json()] == ["1.0.0"]
    assert len(client.get(BASE, headers=headers("owner")).json()) == 2


def test_missing_registry_or_deprecated_source_does_not_become_public(environment):
    client, _, sources, records = environment
    records.clear()
    assert client.get(BASE + "/1.0.0/archive", headers=headers()).status_code == 404
    sources[0] = replace(sources[0], status=VersionStatus.DEPRECATED)
    assert client.get(BASE + "/1.0.0/archive", headers=headers()).status_code == 404
    assert client.get(BASE + "/1.0.0/archive", headers=headers("owner")).status_code == 200


def test_install_command_cannot_expose_unapproved_source_version(environment):
    client, store, _, _ = environment
    response = client.get("/api/assets/record/install", headers=headers())
    assert response.status_code == 404
    store.get_manifest.assert_not_called()


def test_anonymous_source_request_requires_authentication(environment):
    _, store, _, _ = environment
    app = FastAPI()
    app.include_router(routes.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(SimpleNamespace(
        auth_mode="cognito", stage="test", auth_cognito_issuer="https://issuer.example",
        auth_cognito_client_id="fixture"), verifier=object()))
    assert TestClient(app).get(BASE + "/1.0.0/files/SKILL.md").status_code == 401
    store.read_file.assert_not_called()
