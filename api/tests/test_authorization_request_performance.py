"""Single-request authorization paths must not sweep unrelated resources."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agora.domains.catalog.registry.models import DescriptorType, RecordStatus
from agora.domains.identity import access_router as routes
from agora.domains.identity.models import ApprovalState
from agora.domains.identity.store import InMemoryIdentityStore
from agora.domains.identity.user_directory import DirectoryUserPage, UserDirectoryNotFound
from test_admin_home_summary import binding


@pytest.fixture
def environment(monkeypatch):
    store = InMemoryIdentityStore()
    current = binding("create_user", sensitivity="CREATE",
                      approval_state=ApprovalState.REQUESTED, created_by="requester")
    store.put_agent_tool_binding(current)
    asset = SimpleNamespace(
        record_id=current.asset_id, version=current.asset_version,
        descriptor_type=DescriptorType.MCP, status=RecordStatus.APPROVED,
    )
    registry = SimpleNamespace(get_record=Mock(return_value=asset),
                               list_records=Mock(return_value=[asset]))
    requester = SimpleNamespace(sub="requester", name="Requester", email="requester@example.invalid")
    directory = SimpleNamespace(
        get_user=Mock(return_value=requester), list_groups=Mock(return_value=("user",)),
        list_users=Mock(side_effect=[
            DirectoryUserPage((), "page2"), DirectoryUserPage((), "page3"),
            DirectoryUserPage((requester,), None),
        ]),
    )
    monkeypatch.setattr(routes, "get_identity_store", lambda: store)
    monkeypatch.setattr(routes, "get_registry", lambda: registry)
    monkeypatch.setattr(routes, "get_registry_id", lambda: "registry")
    monkeypatch.setattr(routes, "get_cognito_user_directory", lambda: directory)
    monkeypatch.setattr(routes, "_mcp_operation_sensitivities", lambda _: SimpleNamespace(
        sensitivities={"create_user": "CREATE"}, status="observed", reason="",
        sources={"create_user": "explicit"},
    ))
    monkeypatch.setattr(routes, "_require_writable_binding", lambda *_: asset)
    approve = Mock(return_value={"policy_deployment": {}})
    grant = Mock(return_value={"outcome": "created", "subject": {"id": "requester"}})
    monkeypatch.setattr(routes, "approve_agent_tool_binding", approve)
    monkeypatch.setattr(routes, "provision_chain_access_grant", grant)
    return current, registry, directory, approve, grant


def coordinates(current):
    return (current.agent_record_id, current.asset_id, current.asset_version, current.operation_id)


def test_single_diagnosis_reads_only_its_exact_mcp(environment):
    current, registry, directory, _, _ = environment
    result = routes.diagnose_authorization_request(*coordinates(current), principal_id="")
    assert result["subjectPrincipalId"] == "requester"
    assert result["requesterObservation"] == "RESOLVED"
    # Full Registry sweeps make every button wait for unrelated asset/state pages.
    assert registry.list_records.call_count == 0
    registry.get_record.assert_called_once_with("registry", current.asset_id)
    assert directory.list_users.call_count == 0


def test_approval_resolves_only_the_saved_requester(environment):
    current, _, directory, approve, grant = environment
    result = routes.approve_authorization_request(*coordinates(current), request=None)
    assert result["completed"] is True
    assert result["requester"] == "requester"
    # Directory population must not multiply this single approval's latency.
    assert directory.list_users.call_count == 0
    directory.get_user.assert_called_once_with("requester")
    approve.assert_called_once()
    assert grant.call_args.args[4].principal_id == "requester"


@pytest.mark.parametrize("failure,expected", [
    (UserDirectoryNotFound("missing"), "NOT_IN_DIRECTORY"),
    (TimeoutError("unavailable"), "UNOBSERVED"),
])
def test_exact_requester_lookup_failure_blocks_before_mutation(environment, failure, expected):
    current, _, directory, approve, grant = environment
    directory.get_user.side_effect = failure
    with pytest.raises(routes.HTTPException) as raised:
        routes.approve_authorization_request(*coordinates(current), request=None)
    assert raised.value.status_code == 409
    assert raised.value.detail["requester_observation"] == expected
    approve.assert_not_called()
    grant.assert_not_called()


def test_next_diagnosis_reads_fresh_registry_state(environment):
    current, registry, _, _, _ = environment
    first = routes.diagnose_authorization_request(*coordinates(current), principal_id="")
    assert first["sensitivityStatus"] == "observed"
    registry.get_record.side_effect = TimeoutError("registry unavailable")
    second = routes.diagnose_authorization_request(*coordinates(current), principal_id="")
    assert second["sensitivityStatus"] == "unknown"
    assert registry.get_record.call_count == 2
    assert registry.list_records.call_count == 0


def test_mismatched_directory_identity_is_not_authorized(environment):
    current, _, directory, approve, grant = environment
    directory.get_user.return_value = SimpleNamespace(
        sub="different-user", name="Different", email="different@example.invalid")
    with pytest.raises(routes.HTTPException) as raised:
        routes.approve_authorization_request(*coordinates(current), request=None)
    assert raised.value.status_code == 409
    approve.assert_not_called()
    grant.assert_not_called()
