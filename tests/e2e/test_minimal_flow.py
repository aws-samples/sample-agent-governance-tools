"""HTTP E2E through real routers and identity middleware, with synthetic AWS adapters."""
from dataclasses import replace
from types import SimpleNamespace

import pytest
from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.governance.deploy_review import process_deploy_governance
from fastapi.testclient import TestClient
from local_api import LocalEnvironment

ADMIN = {"x-agora-principal": "local-admin", "x-agora-roles": "admin", "x-agora-email": "owner@example.test"}
USER = {**ADMIN, "x-agora-roles": "user", "x-agora-principal": "local-user"}

@pytest.fixture
def environment():
    env = LocalEnvironment().start()
    try:
        yield env, TestClient(env.app)
    finally:
        env.close()


def publish(client, **extra):
    response = client.post('/api/publish', headers=USER, json={
        "name": "local-e2e-skill", "descriptor_type": "Agent Skills",
        "skill_markdown": "# Synthetic skill\nFor local testing only.",
        **extra,
    })
    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'PENDING_APPROVAL'
    return response.json()['record_id']


def test_publish_manual_approval_and_rejection(environment):
    env, client = environment
    record_id = publish(client)
    assert not env.registry.search('local-e2e')
    assert client.post(f'/api/governance/queue/{record_id}/approve',headers=USER,json={}).status_code == 403
    response = client.get('/api/governance/queue',headers=ADMIN)
    assert response.json()['items'][0]['status'] == 'PENDING_APPROVAL'
    for field in ('scan_status','risk','stages','progress'):
        assert field not in response.text
    assert client.post(f'/api/governance/queue/{record_id}/approve',headers=ADMIN,json={}).status_code == 200
    assert env.registry.search('local-e2e')[0].status == RecordStatus.APPROVED
    assert len(env.store.list_decisions(record_id)) == 1
    assert client.post(f'/api/governance/queue/{record_id}/reject',headers=ADMIN,json={}).status_code == 422
    assert client.post(f'/api/governance/queue/{record_id}/reject',headers=ADMIN,json={'reason':'Withdraw test asset'}).status_code == 200
    assert not env.registry.search('local-e2e')


def test_missing_contacts_cannot_approve(environment):
    env, client = environment
    record_id = publish(client)
    env.aux.set_meta(record_id, owner_contact='')
    response = client.post(f'/api/governance/queue/{record_id}/approve',headers=ADMIN,json={})
    assert response.status_code == 422
    assert env.registry.records[record_id].status == RecordStatus.PENDING_APPROVAL


def test_mcp_registration_setting_is_admin_only_and_partial_updates_preserve_it(environment):
    env, client = environment
    url = "/api/governance/settings"
    assert client.get(url, headers=ADMIN).json()["auto_approve_mcp_registration"] is False
    assert client.get(url, headers=ADMIN).json()["review_mode"] == "initializr_auto"
    assert client.get(url, headers=USER).status_code == 403
    assert client.put(url, headers=USER,
                      json={"auto_approve_mcp_registration": True}).status_code == 403
    for body in ({}, {"auto_approve_mcp_registration": "true"},
                 {"auto_approve_mcp_registration": None}):
        assert client.put(url, headers=ADMIN, json=body).status_code == 422
    response = client.put(url, headers=ADMIN, json={"auto_approve_mcp_registration": True})
    assert response.status_code == 200
    assert response.json()["review_mode"] == "mcp_and_initializr_auto"
    assert response.json()["updated_by"] == "local-admin"
    response = client.put(url, headers=ADMIN, json={"auto_overlap_review": False})
    assert response.json()["auto_approve_mcp_registration"] is True
    assert response.json()["auto_overlap_review"] is False
    # The deployed-MCP hook observes the setting saved through the real HTTP router.
    # Deployment itself is synthetic; responsibility and approval logic are real.
    def complete_mcp(name):
        rec = env.registry.create_record(
            "local-e2e", name, DescriptorType.MCP, [], "1.0.0",
            owner_contact="owner@example.test",
        )
        process_deploy_governance(SimpleNamespace(
            phase="READY", asset_type="mcp", record_id=rec.record_id,
            principal="local-user", is_redeploy=False,
        ))
        return env.registry.get_record("local-e2e", rec.record_id)

    registered = complete_mcp("synthetic-mcp")
    assert registered.status is RecordStatus.APPROVED
    assert len(env.store.list_decisions(registered.record_id)) == 1
    publish(client)  # Skills still require manual approval.
    client.put(url, headers=ADMIN, json={"auto_approve_mcp_registration": False})
    assert complete_mcp("manual-mcp").status is RecordStatus.PENDING_APPROVAL


def test_removed_routes_settings_and_aggregate_fields(environment):
    _env, client = environment
    record_id = publish(client)
    for suffix in ('scan','gates/tool/rescan'):
        assert client.post(f'/api/governance/queue/{record_id}/{suffix}',headers=ADMIN,json={}).status_code == 404
    for url in ('/api/governance/tools','/api/governance/dashboard',
                f'/api/governance/queue/{record_id}/gates',f'/api/governance/queue/{record_id}/report.md'):
        assert client.get(url,headers=ADMIN).status_code == 404
    assert client.put('/api/governance/settings', headers=ADMIN, json={'auto_scan':True}).status_code == 422
    assert client.put('/api/governance/settings', headers=ADMIN, json={'auto_overlap_review':'false'}).status_code == 422
    assert client.put('/api/governance/settings', headers=ADMIN, json={'auto_overlap_review':False}).status_code == 200
    assert client.get('/api/admin/agents/monitoring', headers=USER).status_code == 403
    response = client.get('/api/admin/agents/monitoring',headers=ADMIN)
    assert response.status_code == 200
    assert set(response.json()) == {'agents','observed_population','truncated'}


def test_initializr_and_historical_scan_never_autoapprove(environment):
    env, client = environment
    record_id = publish(client)
    env.registry.records[record_id] = replace(env.registry.records[record_id], status=RecordStatus.DRAFT)
    # Legacy JSON can contain old completed scans. They no longer participate in decisions.
    env.store._scans[record_id] = [{'status':'done','risk':'none','version':'1.0.0'}]
    env.store._settings['auto_scan'] = True
    job = SimpleNamespace(phase='READY',record_id=record_id,asset_type='agent',
                          meta={'deployment_source':'initializr'},is_redeploy=False)
    process_deploy_governance(job)
    assert env.registry.records[record_id].status == RecordStatus.PENDING_APPROVAL
    trust = __import__('agora.shared.deps',fromlist=['get_trust_summary_port']).get_trust_summary_port().summarize(record_id)
    assert trust.scan_state.value == 'removed'
    assert trust.scan_risk is None and trust.verdict == 'pending'


def test_nonempty_monitoring_has_only_metadata(environment):
    env, client = environment
    record = SimpleNamespace(record_id='agent-e2e', name='Synthetic agent', version='2.0.0',
                             status=RecordStatus.APPROVED, owner_user='local-user',
                             declared_tool_names=('reader',))
    env.registry.list_agent_monitoring_records = lambda _id: SimpleNamespace(
        records=[record], observed_population=1, truncated=False)
    env.deploy.batch_agent_monitoring_jobs.return_value = {'agent-e2e': SimpleNamespace(
        phase='READY', updated_at='2026-01-01T00:00:00Z', observed_source='runtime_selfcheck',
        observed_tools=('reader',), source_version='1.0.0', reason=None, verify_verdict='coherent')}
    response = client.get('/api/admin/agents/monitoring', headers=ADMIN)
    assert response.status_code == 200, response.text
    row = response.json()['agents'][0]
    assert set(row) == {'record_id','name','version','registry_status','owner','deployment','reconciliation'}
    assert row['reconciliation']['verdict'] == 'unknown'
    assert row['reconciliation']['reason'] == 'deployment_version_mismatch'


def test_production_app_does_not_mount_scanner_routes():
    from agora.server import app
    paths = set(app.openapi()['paths'])
    assert '/api/governance/queue/{record_id}/approve' in paths
    for path in ('/api/governance/tools','/api/governance/tiers/{tier}/tools',
                 '/api/governance/dashboard','/api/governance/queue/{record_id}/scan',
                 '/api/governance/queue/{record_id}/gates',
                 '/api/governance/queue/{record_id}/report.md'):
        assert path not in paths


def test_initializr_setting_default_and_scaffold_receipt_use_authenticated_owner(environment):
    from agora.shared.initializr_provenance import source_digest
    from agora.domains.catalog.sourcestore.models import ManifestEntry
    import hashlib
    env, client = environment
    from agora.domains.playground.router import router as playground_router
    env.app.include_router(playground_router)
    url = "/api/governance/settings"
    assert client.get(url, headers=ADMIN).json()["auto_approve_initializr_agents"] is True
    assert client.put(url, headers=USER, json={"auto_approve_initializr_agents": False}).status_code == 403
    assert client.put(url, headers=ADMIN, json={"auto_approve_initializr_agents": "false"}).status_code == 422
    response = client.put(url, headers=ADMIN, json={"auto_approve_initializr_agents": False})
    assert response.json()["auto_approve_initializr_agents"] is False
    assert response.json()["auto_approve_mcp_registration"] is False
    response = client.post("/api/playground/scaffold", headers=USER, json={
        "name": "receipt-e2e", "model": "haiku-4-5", "tools": [],
        "system_prompt": "Generated test Agent", "language": "en",
    })
    assert response.status_code == 200, response.text
    entries = []
    def visit(nodes):
        for node in nodes:
            if node["kind"] == "dir":
                visit(node["children"])
            else:
                raw = node["content"].encode()
                entries.append(ManifestEntry(node["path"], len(raw), hashlib.sha256(raw).hexdigest()))
    visit(response.json()["files"])
    digest = source_digest(entries)
    assert env.store.has_initializr_source("local-user", digest)
    assert not env.store.has_initializr_source("local-admin", digest)
