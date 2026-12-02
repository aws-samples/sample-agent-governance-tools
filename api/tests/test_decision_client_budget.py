"""Authorization clients must not inherit minute-long waits or replay unknown writes."""
from unittest.mock import Mock

import pytest

from agora.domains.catalog.registry.aws_adapter import AwsRegistryAdapter
from agora.domains.governance.dynamo_store import DynamoGovStore
from agora.domains.identity.dynamo_store import DynamoIdentityStore


@pytest.mark.parametrize("target", ["identity-read", "identity-transaction", "governance-read", "registry"])
def test_sync_decision_clients_have_finite_waits_and_no_sdk_write_replay(monkeypatch, target):
    factory = Mock()
    monkeypatch.setattr("boto3.client", factory)
    monkeypatch.setattr("boto3.resource", factory)
    if target == "identity-read":
        DynamoIdentityStore(table_name="identity", region="us-east-1")._tbl()
    elif target == "identity-transaction":
        DynamoIdentityStore(table_name="identity", region="us-east-1")._client()
    elif target == "governance-read":
        DynamoGovStore(table_name="governance", region="us-east-1")._tbl()
    else:
        AwsRegistryAdapter(region="us-east-1")._clients()
    assert factory.call_args_list
    for call in factory.call_args_list:
        config = call.kwargs["config"]
        assert config.connect_timeout <= 2 and config.read_timeout <= 5
        assert config.retries["total_max_attempts"] == 1
