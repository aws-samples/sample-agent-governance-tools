"""Exercise current-ledger administration without issuing live grants or Agent calls."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from agora.domains.identity import access_router as routes
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.service import IdentityService
from agora.domains.identity.store import InMemoryIdentityStore
from agora.domains.identity.models import ApprovalState
from agora.domains.catalog.registry.models import RegistryRecord, DescriptorType, RecordStatus
from agora.shared import deps
from test_admin_home_summary import binding

ADMIN = {'x-agora-principal': 'administrator', 'x-agora-roles': 'admin'}
APPROVE = '/api/admin/authorization-requests/agent-user-info-bot/asset-user-table/1.0.0/op/approve'
REVERSE = '/api/admin/tools/asset-user-table/op/agent-bindings'


@pytest.fixture
def environment(monkeypatch):
    store = InMemoryIdentityStore()
    monkeypatch.setattr(deps, '_identity_store', store)
    monkeypatch.setattr(routes, '_requested_at_index', lambda: {})

    class Context:
        directory_observed = True
        requester = routes.RequesterObservation.RESOLVED
        def __init__(self, *, single=False):
            self.assets = {}
            self.agents = {}
        def record(self, cache, record_id, **kwargs):
            return RegistryRecord(record_id=record_id, registry_id='reg', name=record_id,
                descriptor_type=DescriptorType.MCP if record_id == 'asset-user-table' else DescriptorType.AGENT,
                version='1.0.0', status=RecordStatus.APPROVED, owner_user='creator')
        def registry_observation(self, record_id):
            return 'observed'
        def person(self, principal):
            return principal, principal + '@example.invalid', self.requester
        def sensitivity(self, asset, operation):
            return 'READ', 'observed', '', 'explicit'
    monkeypatch.setattr(routes, '_AuthorizationRequestContext', Context)
    app = FastAPI()
    app.include_router(routes.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(SimpleNamespace(stage='test', auth_mode='test')))
    return TestClient(app), store, Context


def test_reverse_list_preserves_versions_exact_tool_and_filtered_total(environment):
    client, store, _ = environment
    for index in range(12):
        store.put_agent_tool_binding(binding('op', sensitivity='READ', agent_record_id=f'agent-{index:02}'))
    store.put_agent_tool_binding(binding('op', sensitivity='READ', agent_record_id='agent-00', asset_version='2.0.0'))
    store.put_agent_tool_binding(binding('other', sensitivity='READ', agent_record_id='unrelated'))
    before = store.get_agent_authorization_ledger_snapshot()
    page = client.get(REVERSE, params={'page': 2, 'page_size': 8}, headers=ADMIN)
    assert page.status_code == 200
    assert page.json()['pagination']['total_items'] == 13
    assert len(page.json()['bindings']) == 5
    filtered = client.get(REVERSE, params={'q': 'agent-00'}, headers=ADMIN).json()
    assert filtered['pagination']['total_items'] == 2
    assert {r['assetVersion'] for r in filtered['bindings']} == {'1.0.0', '2.0.0'}
    assert store.get_agent_authorization_ledger_snapshot() == before


def test_requested_list_and_home_summary_agree_above_legacy_cap(environment):
    client, store, _ = environment
    for i in range(205):
        store.put_agent_tool_binding(binding(f'op-{i}', sensitivity='READ', approval_state=ApprovalState.REQUESTED))
    store.put_agent_tool_binding(binding('done', sensitivity='READ'))
    summary = client.get('/api/admin/authorization-requests/summary', headers=ADMIN).json()
    result = client.get('/api/admin/authorization-requests', params={'include': 'requested', 'page': 26, 'page_size': 8}, headers=ADMIN)
    assert result.status_code == 200, result.text
    data = result.json()
    assert data['pagination']['total_items'] == summary['pending'] == 205
    assert len(data['requests']) == 5
    assert data['counts']['truncated'] is False
    for invalid in [{'page': 0}, {'page': 1, 'requested_from': '2026-02-30'}]:
        assert client.get('/api/admin/authorization-requests', params=invalid, headers=ADMIN).status_code == 422


def stage_spies(monkeypatch):
    calls = []
    monkeypatch.setattr(routes, '_require_writable_binding', lambda *args: None)
    def approve(*args):
        calls.append(('approval', args[:4]))
        return {'policy_deployment': {}}
    def grant(agent, asset, version, operation, body, request):
        calls.append(('grant', body.principal_id, body.subject_group, asset, operation))
        return {'outcome': 'created', 'subject': body.principal_id}
    monkeypatch.setattr(routes, 'approve_agent_tool_binding', approve)
    monkeypatch.setattr(routes, 'provision_chain_access_grant', grant)
    return calls


def test_facade_uses_persisted_requester_and_rejects_admin_supplied_subject(environment, monkeypatch):
    client, store, _ = environment
    store.put_agent_tool_binding(binding('op', sensitivity='READ', approval_state=ApprovalState.REQUESTED, created_by='original-requester'))
    calls = stage_spies(monkeypatch)
    for body in [{'principal_id': 'administrator'}, {'subject_group': 'admin'}, {'expires_at': None}]:
        assert client.post(APPROVE, json=body, headers=ADMIN).status_code == 422
    assert calls == []
    result = client.post(APPROVE, json={}, headers=ADMIN)
    assert result.status_code == 200 and result.json()['completed'] is True
    assert calls[1] == ('grant', 'original-requester', '', 'asset-user-table', 'op')


def test_unobserved_requester_blocks_before_any_mutation(environment, monkeypatch):
    client, store, context = environment
    context.requester = routes.RequesterObservation.UNOBSERVED
    store.put_agent_tool_binding(binding('op', sensitivity='READ', approval_state=ApprovalState.REQUESTED))
    calls = stage_spies(monkeypatch)
    result = client.post(APPROVE, json={}, headers=ADMIN)
    assert result.status_code == 409
    assert result.json()['detail']['code'] == 'authorization.requester_unresolved'
    assert calls == []


def test_facade_reports_partial_failure_and_never_changes_coordinates(environment, monkeypatch):
    client, store, _ = environment
    store.put_agent_tool_binding(binding('op', sensitivity='READ', approval_state=ApprovalState.REQUESTED))
    calls = stage_spies(monkeypatch)
    def fail(*args):
        raise HTTPException(503, 'grant unavailable')
    monkeypatch.setattr(routes, 'provision_chain_access_grant', fail)
    result = client.post(APPROVE, json={}, headers=ADMIN).json()
    assert result['completed'] is False
    assert [s['step'] for s in result['steps']] == ['tool_binding', 'human_grant']
    assert result['steps'][1]['outcome'] == 'failed'
    assert len(calls) == 1
    assert client.post(APPROVE.replace('/1.0.0/', '/2.0.0/'), json={}, headers=ADMIN).status_code == 404


def test_admin_required_for_new_reads_and_approval(environment):
    client, store, _ = environment
    member = {'x-agora-principal': 'member', 'x-agora-roles': 'user'}
    assert client.get(REVERSE, headers=member).status_code == 403
    assert client.post(APPROVE, json={}, headers=member).status_code == 403


def test_legacy_modifier_is_not_presented_as_approval_history():
    from agora.domains.identity.models import AccessGrant, GrantStatus
    grant = AccessGrant(grant_id='old', principal_id='user', status=GrantStatus.REVOKED,
                        version=2, granted_by='last-modifier', created_at='2020-01-01T00:00:00Z',
                        updated_at='2026-01-01T00:00:00Z', asset_id='asset', operation_id='op')
    result = routes._tool_grant_payload(grant)
    assert result['grantedBy'] == 'last-modifier'
    assert not result.get('approvedBy') and not result.get('approvedAt') and not result.get('revokedAt')


def test_date_excluded_requests_do_not_read_registry_or_people(environment, monkeypatch):
    client, store, context = environment
    store.put_agent_tool_binding(binding('op', sensitivity='READ', approval_state=ApprovalState.REQUESTED))
    monkeypatch.setattr(routes, '_requested_at_index', lambda: {
        'agent-user-info-bot#asset-user-table#op': '2026-10-01T00:00:00Z',
    })
    calls = []
    original = context.record
    def observe(self, *args, **kwargs):
        calls.append(args)
        return original(self, *args, **kwargs)
    monkeypatch.setattr(context, 'record', observe)
    result = client.get('/api/admin/authorization-requests', params={
        'include': 'requested', 'page': 1, 'page_size': 8,
        'requested_from': '2026-11-01', 'requested_to': '2026-11-16',
    }, headers=ADMIN)
    assert result.status_code == 200
    assert result.json()['pagination']['total_items'] == 0
    assert result.json()['counts']['totalBindings'] == 1
    assert calls == []
    current = client.get('/api/admin/authorization-requests', params={
        'include': 'requested', 'page': 1, 'page_size': 8,
        'requested_from': '2026-10-01', 'requested_to': '2026-11-16',
    }, headers=ADMIN)
    assert current.json()['pagination']['total_items'] == 1
    assert calls  # In-range requests still go through the real observation path.
