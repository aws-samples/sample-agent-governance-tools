"""Owner-only approval and persistence, including legacy secondary-contact data."""
from dataclasses import asdict
from types import SimpleNamespace
from unittest.mock import Mock

import boto3
import pytest
from moto import mock_aws

from agora.domains.catalog.aux_dynamo_store import DynamoAuxStore
from agora.domains.catalog.aux_store import AuxStore
from agora.domains.catalog.responsibility import (
    CatalogAssetResponsibility,
    responsibility_status,
)
from agora.shared.responsibility import ResponsibilityConflict


def test_owner_alone_satisfies_approval_without_granting_authority():
    status = responsibility_status("asset", "owner@example.test")
    assert status.status == "complete"
    assert status.authorization_effect == "none"
    assert asdict(status.contacts) == {"owner_contact": "owner@example.test"}
    assert responsibility_status("asset", "").blocking_reasons == (
        "owner_contact_required",
    )


def test_legacy_local_metadata_is_not_exposed_or_accepted_as_a_new_field():
    store = AuxStore()
    store._ext["asset"] = {
        "owner_contact": "owner@example.test",
        "escalation_contact": "legacy@example.test",
    }
    assert "escalation_contact" not in store.get_ext("asset")
    store.set_meta("new", escalation_contact="legacy@example.test")
    assert "escalation_contact" not in store._ext["new"]


@mock_aws
def test_owner_change_is_atomic_and_history_has_no_secondary_contact(monkeypatch):
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-1")
    table = boto3.resource("dynamodb", region_name="us-east-1").create_table(
        TableName="catalog-test",
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    store = DynamoAuxStore("catalog-test", "us-east-1")
    store.set_meta("asset", owner_contact="owner@example.test", category="keep")
    service = CatalogAssetResponsibility(
        SimpleNamespace(get_record=Mock()), "registry", store,
        now=lambda: "2026-11-16T00:00:00Z", new_id=lambda: "event-1",
    )
    result = service.change(
        "asset", owner_contact="replacement@example.test",
        changed_by="admin", reason="Change owner",
    )
    assert result.status == "complete"
    event = service.history("asset")[0]
    assert asdict(event.before) == {"owner_contact": "owner@example.test"}
    assert asdict(event.after) == {"owner_contact": "replacement@example.test"}
    assert store.get_ext("asset")["category"] == "keep"
    for item in table.scan()["Items"]:
        assert not any("escalation" in key for key in item)
    with pytest.raises(ResponsibilityConflict):
        store.apply_responsibility_change(event)
    assert store.get_ext("asset")["owner_contact"] == "replacement@example.test"
