"""Source deletion must wait for active writers and outstanding PUT capabilities."""
from unittest.mock import Mock
import hashlib

import boto3
import pytest
from moto import mock_aws

from agora.domains.catalog.sourcestore.dynamo_store import S3DynamoSourceStore
from agora.domains.catalog.sourcestore.models import FileSpec, SourceStoreError
from test_source_snapshot import VersionedS3


@pytest.fixture
def environment():
    with mock_aws():
        boto3.resource("dynamodb", region_name="us-east-1").create_table(
            TableName="source",
            KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"},
                       {"AttributeName": "SK", "KeyType": "RANGE"}],
            AttributeDefinitions=[{"AttributeName": field, "AttributeType": "S"}
                                  for field in ("PK", "SK")],
            BillingMode="PAY_PER_REQUEST",
        )
        store = S3DynamoSourceStore(bucket="source", table_name="source", region="us-east-1")
        store._s3 = VersionedS3()
        clock = [1000]
        if hasattr(store, "_lifecycle"):
            store._lifecycle._now = lambda: clock[0]
        ticket = store.presign_upload(
            "owner/example", "mcp", "1.0.0", [FileSpec("main.py", 4)], principal="owner")
        store._test_put_object("owner/example", "1.0.0", "main.py", b"test")
        return_value = (store, clock, ticket)
        yield return_value


def test_purge_defers_for_put_expiry_and_blocks_new_tickets_and_finalize(environment):
    store, clock, ticket = environment
    result = store.purge_asset("owner/example")
    assert result["purge_state"] == "WAITING_UPLOAD_EXPIRY"
    assert result["versions_deleted"] == 0
    assert store._s3.objects
    with pytest.raises(SourceStoreError):
        store.presign_upload("owner/example", "mcp", "2.0.0", [
            FileSpec("main.py", 4)], principal="owner")
    with pytest.raises(SourceStoreError):
        store.finalize_version("owner/example", "1.0.0", ticket.upload_id, principal="owner")
    clock[0] += 3601
    result = store.purge_asset("owner/example")
    assert not result["s3_errors"]
    assert result["versions_deleted"] == 1
    assert not store._s3.objects


def test_active_finalizer_blocks_purge_before_any_s3_delete(environment):
    store, clock, _ = environment
    clock[0] += 3601
    with store._lifecycle.writer("owner/example", "finalize"):
        with pytest.raises(SourceStoreError):
            store.purge_asset("owner/example")
    assert store._s3.objects
    assert not store.purge_asset("owner/example")["s3_errors"]


def test_unconfirmed_writer_cannot_be_discarded_by_time_or_wrong_token(environment):
    store, clock, _ = environment
    token = store._lifecycle.acquire_writer("owner/example")
    clock[0] += 86400
    with pytest.raises(SourceStoreError):
        store.purge_asset("owner/example")
    with pytest.raises(SourceStoreError):
        store._lifecycle.release_writer("owner/example", "not-the-token")
    store._lifecycle.release_writer("owner/example", token)
    assert not store.purge_asset("owner/example")["s3_errors"]


def test_legacy_source_gets_a_full_capability_expiry_wait(environment):
    store, clock, _ = environment
    store._table.delete_item(Key={"PK": "ASSET#owner/example", "SK": "LIFECYCLE"})
    clock[0] += 86400
    result = store.purge_asset("owner/example")
    assert result["purge_state"] == "WAITING_UPLOAD_EXPIRY"
    assert result["retry_after_seconds"] >= 3600


def test_partial_delete_retains_purge_intent_and_recovery_coordinates(environment):
    store, clock, _ = environment
    store.purge_asset("owner/example")
    clock[0] += 3601
    original = store._s3.delete_objects
    store._s3.delete_objects = Mock(return_value={"Errors": [{"Code": "AccessDenied"}]})
    assert store.purge_asset("owner/example")["s3_errors"]
    assert store._get_version_item("owner/example", "1.0.0")
    with pytest.raises(SourceStoreError):
        store.presign_upload("owner/example", "mcp", "2.0.0", [
            FileSpec("main.py", 4)], principal="owner")
    store._s3.delete_objects = original
    assert not store.purge_asset("owner/example")["s3_errors"]


def test_interrupted_sdk_writer_keeps_purge_blocked(environment):
    store, clock, _ = environment
    with pytest.raises(TimeoutError):
        with store._lifecycle.writer("owner/example", "finalize"):
            raise TimeoutError("S3 response outcome unknown")
    clock[0] += 86400
    with pytest.raises(SourceStoreError):
        store.purge_asset("owner/example")


def test_completed_purge_allows_a_new_source_lifecycle(environment):
    store, clock, _ = environment
    store.purge_asset("owner/example")
    clock[0] += 3601
    assert not store.purge_asset("owner/example")["s3_errors"]
    ticket = store.presign_upload("owner/example", "mcp", "2.0.0", [
        FileSpec("main.py", 4)], principal="owner")
    assert ticket.upload_id
    assert store.purge_asset("owner/example")["purge_state"] == "WAITING_UPLOAD_EXPIRY"


def test_expiry_never_shortens_another_ticket_lifetime(environment):
    store, clock, _ = environment
    first = store._lifecycle.acquire_writer("owner/example")
    second = store._lifecycle.acquire_writer("owner/example")
    clock[0] = 2000
    store._lifecycle.note_upload_urls("owner/example", second)
    clock[0] = 1001
    store._lifecycle.note_upload_urls("owner/example", first)
    store._lifecycle.release_writer("owner/example", first)
    store._lifecycle.release_writer("owner/example", second)
    assert store.purge_asset("owner/example")["retry_after_seconds"] == 4599


def quota_key(principal="quota-user"):
    return {"PK": "UPLOAD_QUOTA#" + hashlib.sha256(principal.encode()).hexdigest(), "SK": "HOUR"}


def test_ticket_and_byte_budgets_are_per_principal_and_roll_over(environment):
    store, clock, _ = environment
    for _ in range(20):
        store._lifecycle.reserve_upload("quota-user", 1)
    with pytest.raises(SourceStoreError):
        store._lifecycle.reserve_upload("quota-user", 1)
    for _ in range(8):
        store._lifecycle.reserve_upload("large-user", 64 * 1024 * 1024)
    with pytest.raises(SourceStoreError):
        store._lifecycle.reserve_upload("large-user", 1)
    clock[0] += 3600
    store._lifecycle.reserve_upload("quota-user", 1)
    observed = store._table.get_item(Key=quota_key(), ConsistentRead=True)["Item"]
    assert observed["tickets"] == 1


@pytest.mark.parametrize("size", [-1, True, 1.5])
def test_invalid_size_cannot_refund_upload_budget(environment, size):
    store, _, _ = environment
    with pytest.raises(ValueError):
        store._lifecycle.reserve_upload("quota-user", size)
    assert "Item" not in store._table.get_item(Key=quota_key())


def test_concurrent_window_reset_cannot_erase_another_reservation(environment):
    store, clock, _ = environment
    store._lifecycle.reserve_upload("quota-user", 10)
    clock[0] += 3600
    original = store._table.update_item
    raced = False

    def interleave(**kwargs):
        nonlocal raced
        if kwargs["Key"] == quota_key() and not raced:
            raced = True
            store._lifecycle.reserve_upload("quota-user", 20)
        return original(**kwargs)

    store._table.update_item = interleave
    store._lifecycle.reserve_upload("quota-user", 30)
    observed = store._table.get_item(Key=quota_key(), ConsistentRead=True)["Item"]
    assert observed["tickets"] == 2
    assert observed["bytes"] == 50


def test_lost_quota_write_response_is_not_retried_or_refunded(environment):
    store, _, _ = environment
    original = store._table.update_item
    calls = 0

    def lose_response(**kwargs):
        nonlocal calls
        calls += 1
        original(**kwargs)
        raise TimeoutError("write response unknown")

    store._table.update_item = lose_response
    with pytest.raises(TimeoutError):
        store._lifecycle.reserve_upload("quota-user", 30)
    assert calls == 1
    observed = store._table.get_item(Key=quota_key(), ConsistentRead=True)["Item"]
    assert observed["tickets"] == 1
    assert observed["bytes"] == 30


def test_unresolved_writer_membership_is_bounded(environment):
    store, _, _ = environment
    tokens = [store._lifecycle.acquire_writer("owner/example") for _ in range(32)]
    with pytest.raises(SourceStoreError):
        store._lifecycle.acquire_writer("owner/example")
    for token in tokens:
        store._lifecycle.release_writer("owner/example", token)
