"""Read-side observations must preserve missing data and real authorization semantics."""
import time
from types import SimpleNamespace

import pytest

from agora.domains.identity.gateway_interceptor import GatewayRequestAuthorizer
from agora.domains.identity.models import DesiredState, GrantStatus
from agora.domains.identity.store import IdentityRecordNotFound
from agora.domains.playground.invoke_service import _sanitize_agent_usage
from agora.shared import deps


def test_usage_only_passes_known_optional_stop_reasons():
    assert _sanitize_agent_usage({}) == (None, {})
    assert _sanitize_agent_usage({'stop_reason': 'private error', 'limit_hit': '<script>'}) == (None, {})
    metrics, _ = _sanitize_agent_usage({'stop_reason': 'end_turn', 'limit_hit': 'iteration_limit'})
    assert metrics == {'stop_reason': 'end_turn', 'limit_hit': 'iteration_limit'}


@pytest.mark.parametrize('status,expires,expected', [
    (GrantStatus.ACTIVE, None, True),
    (GrantStatus.ACTIVE, 99, False),
    (GrantStatus.ACTIVE, 100, False),
    (GrantStatus.ACTIVE, 101, True),
    (GrantStatus.REVOKED, None, False),
])
def test_read_projection_matches_authorizer(status, expires, expected):
    class Store:
        def get_tool_grant(self, **kwargs):
            return SimpleNamespace(status=status, expires_at=expires)
    authorizer = GatewayRequestAuthorizer(Store(), now=lambda: 100)
    binding = SimpleNamespace(asset_id='asset', operation_id='op')
    context = SimpleNamespace(principal_id='user', principal_groups=())
    assert authorizer.tool_grant_applies('user', (), binding) is expected
    assert authorizer._has_tool_grant(context, binding) is expected


def test_current_group_grant_and_missing_grants(monkeypatch):
    class Store:
        def list_agent_tool_bindings(self, agent_id):
            return [SimpleNamespace(asset_id='asset', operation_id='op',
                                    desired_state=DesiredState.ALLOWED,
                                    gateway_action='target___op')]
        def get_tool_grant(self, **kwargs):
            if kwargs.get('subject_group') == 'developers':
                return SimpleNamespace(status=GrantStatus.ACTIVE, expires_at=time.time() + 60)
            raise IdentityRecordNotFound('missing')
    monkeypatch.setattr(deps, 'get_identity_store', lambda: Store())
    assert deps.read_tool_grant_states('agent', principal_id='user') == {'target___op': False}
    assert deps.read_tool_grant_states('agent', principal_id='user', groups=('developers',)) == {'target___op': True}


def test_failed_grant_read_is_unknown(monkeypatch):
    from agora.domains.playground import router
    def fail(*args, **kwargs):
        raise RuntimeError('unavailable')
    monkeypatch.setattr(router, 'read_tool_grant_states', fail)
    assert router._tool_grant_states('agent', 'user', ()) is None
