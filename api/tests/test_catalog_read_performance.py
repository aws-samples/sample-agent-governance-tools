"""Bounded network reads, fresh visibility, and lossless legacy fallback."""
from dataclasses import replace

import boto3
import pytest
from moto import mock_aws

from agora.domains.catalog.aux_store import AuxStore
from agora.domains.catalog.aux_dual_read import DualReadAuxStore
from agora.domains.catalog.aux_dynamo_store import DynamoAuxStore
from agora.domains.catalog.registry.models import (
    DescriptorType, RecordStatus, SearchHit,
)
from agora.domains.catalog import router


@pytest.fixture
def stores():
    with mock_aws():
        resource = boto3.resource("dynamodb", region_name="us-east-1")
        resource.create_table(
            TableName="catalog", BillingMode="PAY_PER_REQUEST",
            KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"},
                       {"AttributeName": "SK", "KeyType": "RANGE"}],
            AttributeDefinitions=[{"AttributeName": key, "AttributeType": "S"}
                                  for key in ("PK", "SK")],
        )
        primary = DynamoAuxStore("catalog", "us-east-1")
        fallback = AuxStore()
        yield primary, fallback, DualReadAuxStore(primary, fallback)


def test_batch_preserves_marker_fallback_and_fresh_visibility(stores):
    primary, fallback, dual = stores
    fallback.set_meta("legacy", owner_user="legacy-owner", tags=("old",))
    fallback.increment_views("legacy")
    primary.increment_views("legacy")  # A views-only row is not migrated metadata.
    primary.set_meta("new", owner_user="owner", descriptors={"agent": {"runtimeArn": "arn"}})
    before = {rid: (dual.get_meta(rid), dual.get_ext(rid)) for rid in ("legacy", "new", "missing")}
    after = dual.get_many(["legacy", "new", "missing", "new"])
    assert len(after) == 3
    for rid, (meta, ext) in before.items():
        assert (after[rid].meta, after[rid].ext) == (meta, ext)
    primary.set_meta("new", search_visible=False)
    assert dual.get_many(["new"])["new"].ext["search_visible"] is False
    dual.purge_record("legacy")
    assert dual.get_many(["legacy"])["legacy"].ext["owner_user"] == ""


def test_60_records_use_two_strongly_consistent_batches(stores, monkeypatch):
    primary, _, _ = stores
    for i in range(60):
        primary.set_meta(str(i), owner_user=f"owner-{i}")
    client = primary._table.meta.client
    real = client.batch_get_item
    calls = []

    def batch(**kwargs):
        calls.append(kwargs)
        return real(**kwargs)

    monkeypatch.setattr(client, "batch_get_item", batch)
    result = primary.get_many([str(i) for i in range(60)])
    assert len(calls) == 2
    assert len(result) == 60
    assert result["59"].ext["owner_user"] == "owner-59"
    assert all(c["RequestItems"]["catalog"]["ConsistentRead"] for c in calls)
    assert all(len(c["RequestItems"]["catalog"]["Keys"]) <= 100 for c in calls)


def test_unprocessed_keys_retry_only_missing_and_never_become_empty(stores, monkeypatch):
    primary, _, _ = stores
    primary.set_meta("one", owner_user="owner")
    client = primary._table.meta.client
    real = client.batch_get_item
    calls = []

    def partially_processed(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return {"Responses": {}, "UnprocessedKeys": kwargs["RequestItems"]}
        return real(**kwargs)

    monkeypatch.setattr(client, "batch_get_item", partially_processed)
    monkeypatch.setattr("agora.domains.catalog.aux_dynamo_store.time.sleep", lambda _: None)
    assert primary.get_many(["one"])["one"].ext["owner_user"] == "owner"
    assert len(calls) == 2
    monkeypatch.setattr(client, "batch_get_item", lambda **kw: {
        "Responses": {}, "UnprocessedKeys": kw["RequestItems"],
    })
    with pytest.raises(RuntimeError, match="unprocessed"):
        primary.get_many(["one"])


def test_catalog_only_enriches_visible_page_preserving_sort_and_total(monkeypatch):
    class CountingAux(AuxStore):
        def __init__(self):
            super().__init__()
            self.reads = []

        def get_meta(self, rid):
            self.reads.append(rid)
            return super().get_meta(rid)

    aux = CountingAux()
    hit = SearchHit("id", "reg", "name", DescriptorType.AGENT, "1",
                    RecordStatus.APPROVED)
    hits = [replace(hit, record_id=str(i), name=f"agent-{i:02}", updated_at=f"{i:02}")
            for i in range(40)]
    class Registry:
        def search(self, *args, **kwargs):
            return hits
    monkeypatch.setattr(router, "get_registry", Registry)
    monkeypatch.setattr(router, "get_registry_id", lambda: "reg")
    monkeypatch.setattr(router, "get_aux", lambda: aux)
    result = router.list_catalog(type="Agent", offset=6, limit=6)
    assert result.total == 40
    assert [item.record_id for item in result.items] == ["33", "32", "31", "30", "29", "28"]
    assert len(aux.reads) == 6


def test_deployment_batch_matches_individual_reads_and_fails_on_unknown(monkeypatch):
    from agora.domains.runtime.deploy.jobs_dynamo import DynamoJobStore
    from agora.domains.runtime.deploy.models import DeployJob, DeployPhase, SourceRef

    with mock_aws():
        table = boto3.resource("dynamodb", region_name="us-east-1").create_table(
            TableName="jobs", BillingMode="PAY_PER_REQUEST",
            KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}],
            AttributeDefinitions=[{"AttributeName": "PK", "AttributeType": "S"}],
        )
        store = DynamoJobStore(table_name="jobs", region="us-east-1", client=table)
        for job_id in ("a", "b"):
            job = DeployJob(job_id=job_id, phase=DeployPhase.BUILDING, principal="owner",
                            source_ref=SourceRef("owner/asset", "1"), meta={}, build_type="codezip")
            table.put_item(Item={"PK": f"JOB#{job_id}", **job.to_dict()})
        expected = {job_id: store.get(job_id) for job_id in ("a", "b", "missing")}
        result = store.get_many(["a", "b", "missing", "a"])
        assert result == expected
        monkeypatch.setattr(table.meta.client, "batch_get_item", lambda **kw: {
            "Responses": {}, "UnprocessedKeys": kw["RequestItems"],
        })
        monkeypatch.setattr("time.sleep", lambda _: None)
        with pytest.raises(RuntimeError, match="unprocessed"):
            store.get_many(["a"])


def test_tool_access_loads_aux_metadata_only_for_mcp(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from agora.domains.catalog.registry.aws_adapter import AwsRegistryAdapter
    from agora.domains.catalog.registry import aws_mapping
    from agora.domains.catalog.registry.models import RegistryRecord
    from agora.domains.catalog.mcp.drift_service import McpDriftService

    records = {
        'mcp': RegistryRecord('mcp', 'reg', 'Tools', DescriptorType.MCP, '1', RecordStatus.APPROVED),
        'agent': RegistryRecord('agent', 'reg', 'Agent', DescriptorType.AGENT, '1', RecordStatus.APPROVED),
    }
    touched = []
    def merge(rows):
        touched.extend(r.record_id for r in rows)
        return rows
    ctrl = SimpleNamespace(list_registry_records=Mock(side_effect=[
        {'registryRecords': [{'id': key, 'descriptorType': 'unused'} for key in records]},
        {'registryRecords': []}, {'registryRecords': []}, {'registryRecords': []},
    ]))
    adapter = AwsRegistryAdapter(region='us-east-1', registry_id='reg', aux=SimpleNamespace(merge_many=merge))
    monkeypatch.setattr(adapter, '_clients', lambda: (ctrl, None))
    monkeypatch.setattr(aws_mapping, 'to_record', lambda item, **kw: records[item['id']])
    service = McpDriftService(registry=adapter, registry_id='reg', store=Mock())
    selected = service._mcp_records()
    assert [r.record_id for r in selected] == ['mcp']
    assert touched == ['mcp']  # The other asset never needs DynamoDB descriptors/metadata.
