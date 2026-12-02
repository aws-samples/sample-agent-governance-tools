"""Failed compensation must remain observable without replaying deletion."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from agora.domains.catalog import router as routes
from agora.domains.catalog.aux_dual_read import DualReadAuxStore
from agora.domains.catalog.aux_store import AuxStore
from agora.domains.catalog.registry.models import RecordAlreadyExists, ValidationError
from agora.domains.catalog.schemas import PublishFinalizeRequest


@pytest.mark.parametrize("failure", [
    RecordAlreadyExists("duplicate"), ValidationError("invalid"), RuntimeError("registry unavailable"),
])
@pytest.mark.parametrize("rollback_failed", [True, False])
def test_registration_failure_reports_rollback_outcome(monkeypatch, failure, rollback_failed, caplog):
    record = SimpleNamespace(
        asset_type="skill", asset_id="owner/sample", version="1.0.0",
        meta={}, s3_prefix="skill/owner/sample/1.0.0/", manifest=Mock(),
    )
    source = Mock()
    source.finalize_version.return_value = record
    if rollback_failed:
        source.rollback_version.side_effect = RuntimeError("private source coordinates must not leak")
    registry = Mock()
    registry.create_record.side_effect = failure
    monkeypatch.setattr(routes, "get_source_store", lambda: source)
    monkeypatch.setattr(routes, "get_registry", lambda: registry)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "_principal", lambda _: "owner")
    monkeypatch.setattr(routes, "_owner_contact", lambda _: "owner@example.test")
    monkeypatch.setattr(routes, "get_binding", lambda _: SimpleNamespace(
        build_descriptors=lambda *_: {"skill": {}}))
    with pytest.raises(HTTPException) as caught:
        routes.publish_finalize(PublishFinalizeRequest(
            asset_id="owner/sample", version="1.0.0", upload_id="upload"), Mock())
    if rollback_failed:
        assert caught.value.status_code == 503
        assert caught.value.detail["code"] == "catalog.source_cleanup_unconfirmed"
        assert caught.value.detail["cleanup_status"] == "unconfirmed"
        assert caught.value.detail["registration_error"] == type(failure).__name__
        assert "unconfirmed" in caplog.text
    else:
        expected = 409 if isinstance(failure, RecordAlreadyExists) else (
            422 if isinstance(failure, ValidationError) else 500)
        assert caught.value.status_code == expected
        assert "unconfirmed" not in caplog.text
    assert "rolled back" not in str(caught.value.detail)
    assert "private source" not in str(caught.value.detail)
    assert "private source" not in caplog.text
    source.rollback_version.assert_called_once_with("owner/sample", "1.0.0", principal="owner")
    source.purge_asset.assert_not_called()


@pytest.mark.parametrize("rollback_failed", [True, False])
def test_rejected_mcp_finalize_reports_compensation_outcome(monkeypatch, rollback_failed):
    source = Mock()
    source.finalize_version.return_value = SimpleNamespace(
        asset_type="mcp", asset_id="owner/sample", version="1.0.0")
    if rollback_failed:
        source.rollback_version.side_effect = RuntimeError("cleanup deferred")
    registry = Mock()
    monkeypatch.setattr(routes, "get_source_store", lambda: source)
    monkeypatch.setattr(routes, "get_registry", lambda: registry)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "_principal", lambda _: "owner")
    with pytest.raises(HTTPException) as caught:
        routes.publish_finalize(PublishFinalizeRequest(
            asset_id="owner/sample", version="1.0.0", upload_id="upload"), Mock())
    assert caught.value.status_code == (503 if rollback_failed else 422)
    assert caught.value.detail[
        "registration_error" if rollback_failed else "code"
    ] == "catalog.mcp_source_finalize_not_allowed"
    source.rollback_version.assert_called_once()
    registry.create_record.assert_not_called()


def test_aux_fallback_failure_surfaces_and_does_not_restore_metadata_in_process(caplog):
    class FailingFallback(AuxStore):
        attempts = 0

        def purge_record(self, record_id):
            self.attempts += 1
            raise OSError("private fallback path")

    primary, fallback = AuxStore(), FailingFallback()
    fallback.set_meta("record", owner_user="former-owner", owner_contact="owner@example.test")
    fallback.increment_views("record")
    dual = DualReadAuxStore(primary=primary, fallback=fallback)
    assert dual.get_ext("record")["owner_user"] == "former-owner"
    with pytest.raises(RuntimeError, match="unconfirmed"):
        dual.purge_record("record")
    assert fallback.attempts == 1
    assert dual.get_ext("record")["owner_user"] == ""
    assert dual.get_meta("record").views == 0
    assert dual.get_many(["record"])["record"].ext["owner_user"] == ""
    assert "unconfirmed" in caplog.text
    assert "private fallback path" not in caplog.text


def test_confirmed_aux_cleanup_removes_both_stores():
    primary, fallback = AuxStore(), AuxStore()
    for store in (primary, fallback):
        store.set_meta("record", owner_user="former-owner")
        store.increment_views("record")
    dual = DualReadAuxStore(primary=primary, fallback=fallback)
    dual.purge_record("record")
    for store in (primary, fallback, dual):
        assert store.get_ext("record")["owner_user"] == ""
        assert store.get_meta("record").views == 0
