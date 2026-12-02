from types import SimpleNamespace
from unittest.mock import Mock

from agora.domains.governance.owner_labels import registrant_labels
from agora.domains.identity.user_directory import DirectoryUser, DirectoryUserPage


def user(sub, name):
    return DirectoryUser(sub, sub, sub + '@example.test', name, '', 'CONFIRMED', True)


def test_repeated_owners_use_one_bulk_read_and_registrant_not_contact():
    directory = Mock()
    directory.list_users.return_value = DirectoryUserPage((user('owner', '홍길동'), user('other', 'Other')), None)
    records = [SimpleNamespace(owner_user='owner', owner_contact='replacement@example.test') for _ in range(100)]
    labels = registrant_labels(records, lambda: directory)
    assert labels['owner']['owner_name'] == '홍길동'
    assert labels['owner']['owner_email'] == 'owner@example.test'
    assert set(labels) == {'owner'}
    directory.list_users.assert_called_once_with(query='', page=None, limit=60)
    directory.get_user.assert_not_called()
    directory.list_groups.assert_not_called()


def test_empty_page_continues_and_lookup_failure_remains_unknown():
    directory = Mock()
    directory.list_users.side_effect = [DirectoryUserPage((), 'next'), DirectoryUserPage((user('owner','Name'),), None)]
    rows = [SimpleNamespace(owner_user='owner')]
    assert registrant_labels(rows, lambda: directory)['owner']['owner_name'] == 'Name'
    directory.list_users.side_effect = RuntimeError('unavailable')
    label = registrant_labels(rows, lambda: directory)['owner']
    assert label['owner_name'] == '' and label['owner_label_reason'] == 'principal_directory_unobserved'


def test_legacy_email_and_missing_owner_do_not_invent_names():
    factory = Mock(side_effect=AssertionError('No lookup needed'))
    labels = registrant_labels([SimpleNamespace(owner_user='legacy@example.test'), SimpleNamespace(owner_user='')], factory)
    assert labels['legacy@example.test']['owner_email'] == 'legacy@example.test'
    assert labels['legacy@example.test']['owner_name'] == ''
    assert labels['']['owner_label_reason'] == 'principal_not_recorded'
