"""Initializr approval defaults to ON without trusting caller-provided origin flags."""
from dataclasses import replace

from agora.domains.governance.models import ConsoleSettings
from agora.domains.governance.store import GovStore
from agora.domains.governance.console_router import SettingsRequest, settings_view

import hashlib
from types import SimpleNamespace
from unittest.mock import Mock

import boto3
import pytest
from moto import mock_aws

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.catalog.sourcestore.models import Manifest, ManifestEntry
from agora.domains.governance.dynamo_store import DynamoGovStore
from agora.domains.governance.registration_gate import GovernanceRegistrationGate
from agora.domains.runtime.deploy.models import DeployPhase, SourceRef
from agora.shared.governance import GovernanceDecision, RegistrationRequest, RegistrationTrigger
from agora.shared.initializr_provenance import remember_generated_files, source_digest


def test_initializr_default_on_and_legacy_settings_receive_default():
    assert ConsoleSettings().auto_approve_initializr_agents is True
    store = GovStore()
    store._settings = {"auto_overlap_review": False, "auto_approve_mcp_registration": False}
    assert store.get_settings().auto_approve_initializr_agents is True
    assert settings_view(store.get_settings())["auto_approve_initializr_agents"] is True


def test_initializr_switch_is_independent_and_strict():
    store = GovStore()
    store.patch_settings({"auto_approve_initializr_agents": False})
    assert store.get_settings().auto_approve_initializr_agents is False
    assert store.get_settings().auto_approve_mcp_registration is False
    assert SettingsRequest(auto_approve_initializr_agents=True).model_dump(exclude_unset=True) == {
        "auto_approve_initializr_agents": True}
    assert replace(store.get_settings(), auto_approve_mcp_registration=True).auto_approve_initializr_agents is False


def make_manifest(files):
    return Manifest(entries=tuple(ManifestEntry(path, len(content), hashlib.sha256(content).hexdigest())
                                  for path, content in files.items()), version_id="manifest-version")


@pytest.fixture
def initializr(monkeypatch):
    from agora.domains.governance import decisions
    monkeypatch.setattr(decisions, "_hide_sibling_versions", Mock())
    files = {"main.py": b"print('generated')\n", "agent/tools.py": b"tools=[]\n"}
    manifest = make_manifest(files)
    record = SimpleNamespace(record_id="agent", version="1.0.0", owner_user="owner",
                             status=RecordStatus.DRAFT, descriptor_type=DescriptorType.AGENT)
    registry = Mock()
    registry.get_record.side_effect = lambda *_: record
    def submit(*_):
        record.status = RecordStatus.PENDING_APPROVAL
        return record.status
    registry.submit_for_approval.side_effect = submit
    registry.update_status.side_effect = lambda _reg, _rid, status, **_: setattr(record, "status", status)
    job = SimpleNamespace(job_id="job", asset_type="agent", phase=DeployPhase.READY,
                          record_id="agent", principal="owner", is_redeploy=False,
                          meta={"deployment_source": "initializr"}, verify_report={"ok": True},
                          source_ref=SourceRef("owner/agent", "1.0.0", manifest_sha256=manifest.sha256,
                                               manifest_version_id=manifest.version_id))
    store = GovStore()
    remember_generated_files(files, "owner", store)
    source = Mock()
    source.get_manifest.return_value = manifest
    lookup = Mock(return_value=job)
    responsibility = Mock()
    gate = GovernanceRegistrationGate(registry, "registry", store, responsibility=responsibility,
                                     deployment_lookup=lookup, source_store=source)
    request = RegistrationRequest("agent", "owner", RegistrationTrigger.DEPLOY_REGISTER, "job")
    return SimpleNamespace(gate=gate, request=request, record=record, registry=registry, job=job,
                           store=store, source=source, lookup=lookup, responsibility=responsibility,
                           files=files, manifest=manifest)


def test_verified_new_initializr_agent_auto_approves_by_default(initializr):
    x = initializr
    assert x.gate.on_registered(x.request).decision is GovernanceDecision.APPROVED
    assert x.record.status is RecordStatus.APPROVED
    x.responsibility.require_for_approval.assert_called_once_with("agent")
    audit = x.store.list_decisions("agent")
    assert len(audit) == 1 and audit[0].principal == "system:initializr-agent-auto-approval"
    x.gate.on_registered(x.request)
    x.registry.update_status.assert_called_once()


def test_switch_off_never_consults_provenance_or_approves(initializr):
    x = initializr
    x.store.patch_settings({"auto_approve_initializr_agents": False})
    assert x.gate.on_registered(x.request).status == "PENDING_APPROVAL"
    x.lookup.assert_not_called()
    x.registry.update_status.assert_not_called()


@pytest.mark.parametrize("case", ["receipt_absent", "other_owner_receipt", "edited_files", "extra_file",
                                  "job_failed", "verify_failed", "verify_unknown", "wrong_record",
                                  "wrong_owner", "wrong_version", "stale_manifest", "redeploy",
                                  "missing_manifest_version", "wrong_manifest_version",
                                  "caller_origin_flag_only", "external_connect", "missing_job"])
def test_untrusted_or_unverified_agents_remain_manual(initializr, case):
    x = initializr
    if case in ("receipt_absent", "caller_origin_flag_only"):
        x.store._initializr_sources = {}
    elif case == "other_owner_receipt":
        x.store._initializr_sources = {}
        remember_generated_files(x.files, "different-owner", x.store)
    elif case in ("edited_files", "extra_file"):
        changed = {**x.files, "main.py" if case == "edited_files" else "injected.py": b"arbitrary code"}
        manifest = make_manifest(changed)
        x.source.get_manifest.return_value = manifest
        x.job.source_ref = replace(x.job.source_ref, manifest_sha256=manifest.sha256)
    elif case == "job_failed":
        x.job.phase = DeployPhase.FAILED
    elif case == "verify_failed":
        x.job.verify_report = {"ok": False}
    elif case == "verify_unknown":
        x.job.verify_report = None
    elif case == "wrong_record":
        x.job.record_id = "other-record"
    elif case == "wrong_owner":
        x.record.owner_user = "other-owner"
    elif case == "wrong_version":
        x.record.version = "1.0.1"
    elif case == "stale_manifest":
        x.job.source_ref = replace(x.job.source_ref, manifest_sha256="0" * 64)
    elif case == "missing_manifest_version":
        x.job.source_ref = replace(x.job.source_ref, manifest_version_id="")
    elif case == "wrong_manifest_version":
        x.job.source_ref = replace(x.job.source_ref, manifest_version_id="another-version")
    elif case == "redeploy":
        x.job.is_redeploy = True
    elif case == "external_connect":
        x.request = replace(x.request, trigger=RegistrationTrigger.AGENT_CONNECT)
    elif case == "missing_job":
        x.request = replace(x.request, deployment_job_id="")
    assert x.gate.on_registered(x.request).decision is GovernanceDecision.PENDING_REVIEW
    assert x.record.status is RecordStatus.PENDING_APPROVAL
    x.registry.update_status.assert_not_called()
    assert x.store.list_decisions("agent") == []


def test_existing_pending_initializr_is_not_retroactively_approved(initializr):
    x = initializr
    x.record.status = RecordStatus.PENDING_APPROVAL
    assert x.gate.on_registered(x.request).status == "PENDING_APPROVAL"
    x.lookup.assert_not_called()


def test_admin_disable_during_provenance_check_prevents_autoapproval_reservation(initializr):
    x = initializr
    x.responsibility.require_for_approval.side_effect = lambda _: x.store.patch_settings({
        "auto_approve_initializr_agents": False,
    })
    assert x.gate.on_registered(x.request).status == "PENDING_APPROVAL"
    x.registry.update_status.assert_not_called()
    assert x.store.list_decisions("agent") == []


def test_receipt_failure_keeps_generated_code_but_does_not_record_origin():
    store = Mock()
    store.remember_initializr_source.side_effect = RuntimeError("storage unavailable")
    files = {"main.py": b"sample"}
    remember_generated_files(files, "owner", store)
    assert files == {"main.py": b"sample"}


def test_canonical_receipt_is_independent_of_file_order_and_s3_version_ids():
    files = {"a.py": b"a", "b.py": b"b"}
    one = make_manifest(files)
    two = replace(one, entries=tuple(replace(e, version_id="other") for e in reversed(one.entries)))
    assert source_digest(one.entries) == source_digest(two.entries)
    with pytest.raises(ValueError):
        source_digest((one.entries[0], one.entries[0]))


@mock_aws
def test_dynamo_receipt_is_shared_and_owner_bound():
    ddb = boto3.resource("dynamodb", region_name="us-east-1")
    table = ddb.create_table(TableName="gov", BillingMode="PAY_PER_REQUEST",
        KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}, {"AttributeName": "SK", "KeyType": "RANGE"}],
        AttributeDefinitions=[{"AttributeName": "PK", "AttributeType": "S"}, {"AttributeName": "SK", "AttributeType": "S"}])
    a = DynamoGovStore(table_name="gov", region="us-east-1", client=table)
    b = DynamoGovStore(table_name="gov", region="us-east-1", client=table)
    remember_generated_files({"main.py": b"sample"}, "owner", a)
    digest = source_digest(make_manifest({"main.py": b"sample"}).entries)
    assert b.has_initializr_source("owner", digest)
    assert not b.has_initializr_source("other-owner", digest)
    assert b.get_settings().auto_approve_initializr_agents is True
    a.patch_settings({"auto_approve_initializr_agents": False})
    b.patch_settings({"auto_overlap_review": False})
    assert b.get_settings().auto_approve_initializr_agents is False


def test_local_receipt_survives_restart(tmp_path):
    store = GovStore(tmp_path / "gov.json")
    files = {"main.py": b"sample"}
    remember_generated_files(files, "owner", store)
    assert GovStore(tmp_path / "gov.json").has_initializr_source(
        "owner", source_digest(make_manifest(files).entries))
