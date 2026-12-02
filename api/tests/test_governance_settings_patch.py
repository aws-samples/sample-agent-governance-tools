"""Partial settings writes must not restore stale auto-approval policy."""
from dataclasses import replace
from types import SimpleNamespace

import boto3
import pytest
from moto import mock_aws

from agora.domains.governance import console_router as routes
from agora.domains.governance.dynamo_store import DynamoGovStore
from agora.domains.governance.models import ConsoleSettings
from agora.domains.governance.models import DecisionRecord
from agora.domains.governance.store import GovStore


@pytest.fixture(params=["local", "dynamo"])
def store(request):
    with mock_aws():
        if request.param == "local":
            yield GovStore()
        else:
            table = boto3.resource("dynamodb", region_name="us-east-1").create_table(
                TableName="settings",
                KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"},
                           {"AttributeName": "SK", "KeyType": "RANGE"}],
                AttributeDefinitions=[
                    {"AttributeName": key, "AttributeType": "S"} for key in ("PK", "SK")
                ],
                BillingMode="PAY_PER_REQUEST",
            )
            yield DynamoGovStore(table_name="settings", region="us-east-1", client=table)


def test_overlap_patch_cannot_restore_disabled_auto_approval(store, monkeypatch):
    enabled = ConsoleSettings(auto_approve_mcp_registration=True)
    store.put_settings(enabled)
    original_get = store.get_settings

    def stale_read_after_disable():
        # Reproduce disable completing after an overlap request reads the old document.
        store.put_settings(replace(enabled, auto_approve_mcp_registration=False))
        return enabled

    # Complete the disable before a patch, too: a patch must never use this stale read.
    store.put_settings(replace(enabled, auto_approve_mcp_registration=False))
    monkeypatch.setattr(store, "get_settings", stale_read_after_disable)
    monkeypatch.setattr(routes, "get_gov_store", lambda: store)
    monkeypatch.setattr(
        routes, "current_principal", lambda _: SimpleNamespace(principal_id="settings-admin"),
    )
    result = routes.put_settings(routes.SettingsRequest(auto_overlap_review=False), None)
    assert result["auto_approve_mcp_registration"] is False
    observed = original_get()
    assert observed.auto_approve_mcp_registration is False
    assert observed.auto_overlap_review is False
    assert observed.updated_by == "settings-admin"


def test_patch_initializes_defaults_without_enabling_approval(store):
    result = store.patch_settings({"auto_overlap_review": False, "updated_by": "admin"})
    assert result.auto_overlap_review is False
    assert result.auto_approve_mcp_registration is False
    assert store.get_settings() == result


def test_separate_patches_preserve_other_admin_change(store):
    store.patch_settings({"auto_approve_mcp_registration": True})
    store.patch_settings({"auto_overlap_review": False})
    result = store.patch_settings({"auto_approve_mcp_registration": False})
    assert result.auto_overlap_review is False
    assert result.auto_approve_mcp_registration is False


@pytest.mark.parametrize("setting, default_enabled", [
    ("auto_approve_initializr_agents", True), ("auto_approve_mcp_registration", False),
])
def test_atomic_auto_intent_observes_policy_disable_before_reservation(store, setting, default_enabled):
    decision = DecisionRecord("now", "system:auto", "APPROVE")
    # Defaults apply to an absent settings document as well as older stored documents.
    assert store.reserve_auto_approval("default", decision, approval_setting=setting) is default_enabled
    store.patch_settings({setting: True})
    previously_observed = store.get_settings()
    store.patch_settings({setting: False})
    assert getattr(previously_observed, setting) is True
    assert not store.reserve_auto_approval("disabled", decision, approval_setting=setting)
    assert store.list_decisions("disabled") == []
    store.patch_settings({setting: True})
    assert store.reserve_auto_approval("enabled", decision, approval_setting=setting)
    assert not store.reserve_auto_approval("enabled", decision, approval_setting=setting)
    assert len(store.list_decisions("enabled")) == 1
