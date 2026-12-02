from types import SimpleNamespace
from unittest.mock import Mock

from agora.domains.governance import inventory_records, inventory_router
from agora.domains.identity.user_directory import DirectoryUser, DirectoryUserPage


def test_inventory_resolves_repeated_owners_once_and_preserves_unknown(monkeypatch):
    records = [SimpleNamespace(record_id=str(i), name=f'Asset {i}', descriptor_type='MCP',
                               status='APPROVED', version='1', owner_user=owner)
               for i, owner in enumerate(['owner', 'owner', 'missing'])]
    registry = Mock()
    registry.list_records.return_value = records
    directory = Mock()
    directory.list_users.return_value = DirectoryUserPage((
        DirectoryUser('owner', 'owner', 'owner@example.test', '홍길동', '', 'CONFIRMED', True),
    ), None)
    monkeypatch.setattr(inventory_records, 'get_registry', lambda: registry)
    monkeypatch.setattr(inventory_records, 'get_registry_id', lambda: 'registry')
    monkeypatch.setattr(inventory_records, 'get_cognito_user_directory', lambda: directory)
    monkeypatch.setattr(inventory_router, '_overlap_map', lambda: {})
    monkeypatch.setattr(inventory_router, '_gateway_target_quota', lambda: {'status': 'unknown'})
    monkeypatch.setattr(inventory_router, 'load_config', lambda: SimpleNamespace(m2_oauth_gateway_mode='', m2_oauth_gateway_id=''))
    result = inventory_router.inventory()
    assert result['assets'][0]['owner_name'] == result['assets'][1]['owner_name'] == '홍길동'
    assert result['assets'][0]['owner_email'] == 'owner@example.test'
    assert result['assets'][2]['owner_name'] == ''
    assert result['assets'][2]['owner_label_reason'] == 'principal_not_found'
    directory.list_users.assert_called_once_with(query='', page=None, limit=60)
    assert result['kpi']['total'] == 3
