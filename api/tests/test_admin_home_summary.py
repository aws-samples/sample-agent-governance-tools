"""IA-135: read-only admin summaries with independently specified counts."""

from dataclasses import asdict, replace
from datetime import datetime, timezone
from types import SimpleNamespace
import pytest
import boto3
from fastapi.testclient import TestClient
from moto import mock_aws
from agora.domains.identity.models import AgentToolBinding, EffectiveState
from agora.domains.catalog.registry import AwsRegistryAdapter
from agora.domains.catalog.registry.models import DescriptorType, RecordStatus, RegistryRecord
from agora.domains.catalog.requests.models import PublishRequest, RequestKind, RequestStatus
from agora.domains.catalog.requests.store import DynamoRequestLog
from agora.domains.identity import access_router
from agora.domains.identity.dynamo_store import DynamoIdentityStore
from agora.domains.identity.models import (
    AgentAuthorizationLedgerSnapshot, ApprovalState, DesiredState,
)
from agora.domains.runtime.deploy.models import DeployJob, DeployPhase, SourceRef
from fastapi import FastAPI
from agora.domains.catalog.admin_summary import router as summary_router
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.service import IdentityService
from agora.domains.identity.store import InMemoryIdentityStore
from agora.shared import deps




def binding(operation_id, *, sensitivity, **changes):
    return replace(AgentToolBinding(
        agent_record_id="agent-user-info-bot", asset_id="asset-user-table",
        asset_version="1.0.0", operation_id=operation_id,
        gateway_id="gateway-test", gateway_target_name="user-table",
        gateway_action=f"user-table___{operation_id}",
        approval_state=ApprovalState.APPROVED, desired_state=DesiredState.ALLOWED,
        effective_state=EffectiveState.ACTIVE, policy_revision=1,
        created_by="hayley-sub", updated_by="admin-1", approved_by="admin-1",
        sensitivity=sensitivity, request_justification="Business need"), **changes)


app = FastAPI()
app.include_router(summary_router)
app.include_router(access_router.router)
app.add_middleware(IdentityMiddleware, service=IdentityService(SimpleNamespace(auth_mode="test",stage="test")))

@pytest.fixture(autouse=True)
def isolate_summary(monkeypatch):
    monkeypatch.setattr(deps, "_identity_store", InMemoryIdentityStore())
    monkeypatch.setattr(deps, "_backends_ready", True)
    monkeypatch.setattr(deps, "_registry_id", "reg1")
    monkeypatch.setattr(deps, "_request_log", _Requests())


ADMIN = {"x-agora-principal": "admin-summary", "x-agora-roles": "admin"}
CATALOG_URL = "/api/admin/catalog-summary"
AUTHORIZATION_URL = "/api/admin/authorization-requests/summary"


def test_authorization_summary_counts_requested_not_actionable():
    store = deps.get_identity_store()
    for operation, approval, desired in [
        ("read-request", ApprovalState.REQUESTED, DesiredState.ALLOWED),
        ("write-request", ApprovalState.REQUESTED, DesiredState.ALLOWED),
        ("approved-write", ApprovalState.APPROVED, DesiredState.ALLOWED),
        ("rejected", ApprovalState.REJECTED, DesiredState.ALLOWED),
        ("revoked", ApprovalState.REQUESTED, DesiredState.REVOKED),
    ]:
        store.put_agent_tool_binding(binding(
            operation, sensitivity="UPDATE", approval_state=approval, desired_state=desired,
        ))

    before = store.get_agent_authorization_ledger_snapshot()
    response = TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["pending"] == 2
    assert set(payload) == {"pending", "observed_at"}
    assert datetime.fromisoformat(payload["observed_at"]).utcoffset() == timezone.utc.utcoffset(
        None
    )
    assert store.get_agent_authorization_ledger_snapshot() == before


class _Registry:
    def __init__(self, rows):
        self.rows = rows

    def list_records(self, registry_id, *, statuses=None, max_results=1000):
        assert registry_id == "reg1"
        rows = [row for row in self.rows if statuses is None or row.status in statuses]
        return rows if max_results is None else rows[:max_results]


class _Requests:
    def __init__(self, rows=()):
        self.rows = list(rows)

    def list_publications(self):
        return self.rows


def _record(record_id, descriptor_type, status):
    return RegistryRecord(
        record_id=record_id, registry_id="reg1", name=record_id,
        descriptor_type=descriptor_type, version="1.0.0", status=status,
    )


def test_catalog_summary_counts_lifecycle_across_all_types(monkeypatch):
    rows = [
        _record("mcp-new", DescriptorType.MCP, RecordStatus.CREATING),
        _record("mcp-review", DescriptorType.MCP, RecordStatus.PENDING_APPROVAL),
        _record("mcp-live", DescriptorType.MCP, RecordStatus.APPROVED),
        _record("skill-draft", DescriptorType.SKILL, RecordStatus.DRAFT),
        _record("skill-live", DescriptorType.SKILL, RecordStatus.APPROVED),
        _record("agent-update", DescriptorType.AGENT, RecordStatus.UPDATING),
        _record("agent-live", DescriptorType.AGENT, RecordStatus.APPROVED),
        _record("app-review", DescriptorType.APP, RecordStatus.DRAFT),
        _record("model-review", DescriptorType.MODEL, RecordStatus.PENDING_APPROVAL),
        _record("custom-review", DescriptorType.CUSTOM, RecordStatus.PENDING_APPROVAL),
        _record("rejected", DescriptorType.MCP, RecordStatus.REJECTED),
        _record("deprecated", DescriptorType.AGENT, RecordStatus.DEPRECATED),
    ]
    monkeypatch.setattr(deps, "_adapter", _Registry(rows + [rows[1], rows[4]]))
    monkeypatch.setattr(deps, "_request_log", _Requests())
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["pending_review"] == 5
    assert payload["asset_status"] == [
        {"asset_type": "MCP", "requested": 2, "published": 1},
        {"asset_type": "Skill", "requested": 1, "published": 1},
        {"asset_type": "Agent", "requested": 1, "published": 1},
    ]
    assert datetime.fromisoformat(payload["observed_at"]).utcoffset() == timezone.utc.utcoffset(
        None
    )


def _publication(request_id, kind=RequestKind.DEPLOY_MCP, **kwargs):
    return PublishRequest(
        request_id=request_id, principal="publisher", kind=kind,
        status=kwargs.pop("status", RequestStatus.RUNNING), title="Publication", **kwargs,
    )


class _Deployments:
    def __init__(self, jobs):
        self.jobs = {job.job_id: job for job in jobs}
        self.reads = []

    def get_deployment(self, job_id):
        self.reads.append(job_id)
        return self.jobs.get(job_id)


def _job(job_id, **kwargs):
    return DeployJob(
        job_id=job_id, phase=kwargs.pop("phase", DeployPhase.BUILDING),
        principal="publisher", source_ref=SourceRef("publisher/service", "1.0.0"),
        meta={}, build_type="codezip", **kwargs,
    )


def test_catalog_counts_only_genuine_unregistered_publications(monkeypatch):
    monkeypatch.setattr(deps, "_adapter", _Registry([
        _record("published", DescriptorType.MCP, RecordStatus.APPROVED),
        _record("rejected", DescriptorType.AGENT, RecordStatus.REJECTED),
    ]))
    monkeypatch.setattr(deps, "_request_log", _Requests([
        _publication("new-mcp", job_id="mcp"),
        _publication("same-job", job_id="mcp"),
        _publication("new-agent", RequestKind.DEPLOY_AGENT, job_id="agent"),
        _publication("new-skill", RequestKind.SKILL),
        _publication("new-connect", RequestKind.MCP_CONNECT),
        _publication("new-json", RequestKind.AGENT_JSON),
        _publication("new-domain", RequestKind.AGENT_DOMAIN),
        _publication("tool", RequestKind.TOOL_REQUEST),
        _publication("bundle", RequestKind.BUNDLE_DEPLOY),
        _publication("failed", status=RequestStatus.FAILED),
        _publication("succeeded", status=RequestStatus.SUCCEEDED),
        _publication("linked-live", record_id="published"),
        _publication("linked-rejected", record_id="rejected"),
        _publication("linked-deleted", record_id="deleted"),
        _publication("redeploy", job_id="redeploy"),
        _publication("redeploy-deleted", job_id="redeploy-deleted"),
        _publication("log-lag", job_id="registered"),
        _publication("job-failed", job_id="failed"),
    ]))
    deployments = _Deployments([
        _job("mcp"),
        _job("agent", asset_type="agent"),
        _job("redeploy", redeploy_record_id="published"),
        _job("redeploy-deleted", redeploy_record_id="deleted"),
        _job("registered", record_id="published"),
        _job("failed", phase=DeployPhase.FAILED),
    ])
    monkeypatch.setattr(deps, "_deploy_service", deployments)
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 200, response.text
    assert response.json()["asset_status"] == [
        {"asset_type": "MCP", "requested": 2, "published": 1},
        {"asset_type": "Skill", "requested": 1, "published": 0},
        {"asset_type": "Agent", "requested": 3, "published": 0},
    ]
    assert response.json()["pending_review"] == 0
    assert deployments.reads.count("mcp") == 1


class _Pages:
    def __init__(self, pages):
        self.pages = iter(pages)
        self.calls = []

    def scan(self, **kwargs):
        self.calls.append(kwargs)
        page = next(self.pages)
        if isinstance(page, Exception):
            raise page
        return page


def _request_item(request_id, **kwargs):
    return {"PK": f"REQ#{request_id}", **_publication(request_id, **kwargs).to_dict()}


def test_publication_snapshot_reads_final_page_after_empty_filtered_page():
    table = _Pages([
        {"Items": [_request_item("first")], "LastEvaluatedKey": {"PK": "REQ#first"}},
        {"Items": [], "LastEvaluatedKey": {"PK": "JOB#middle"}},
        {"Items": [_request_item("last", kind=RequestKind.AGENT_DOMAIN)]},
    ])
    store = DynamoRequestLog(table_name="jobs", region="ap-northeast-2", client=table)
    assert [row.request_id for row in store.list_publications()] == ["first", "last"]
    assert table.calls[1]["ExclusiveStartKey"] == {"PK": "REQ#first"}
    assert table.calls[2]["ExclusiveStartKey"] == {"PK": "JOB#middle"}
    assert all(call["ConsistentRead"] is True for call in table.calls)


@pytest.mark.parametrize("bad_page", [
    {}, {"Items": None}, {"Items": {}}, {"Items": [None]},
    {"Items": [{"PK": "REQ#invalid"}]},
    {"Items": [], "LastEvaluatedKey": "invalid"},
])
def test_publication_snapshot_rejects_malformed_pages(bad_page):
    store = DynamoRequestLog(
        table_name="jobs", region="ap-northeast-2", client=_Pages([bad_page]),
    )
    with pytest.raises((ValueError, RuntimeError)):
        store.list_publications()


@pytest.mark.parametrize("url", [CATALOG_URL, AUTHORIZATION_URL])
def test_summaries_require_admin_before_reading_data(monkeypatch, url):
    monkeypatch.setattr(deps, "_adapter", object())
    monkeypatch.setattr(deps, "_request_log", object())
    monkeypatch.setattr(deps, "_identity_store", object())
    response = TestClient(app).get(
        url, headers={"x-agora-principal": "member", "x-agora-roles": "user"},
    )
    assert response.status_code == 403


@pytest.mark.parametrize("url", [CATALOG_URL, AUTHORIZATION_URL])
def test_summaries_reject_unauthenticated_requests(monkeypatch, url):
    protected = FastAPI()
    protected.include_router(summary_router)
    protected.include_router(access_router.router)
    protected.add_middleware(IdentityMiddleware, service=IdentityService(SimpleNamespace(
        auth_mode="cognito", stage="test", auth_cognito_issuer="https://issuer.example",
        auth_cognito_client_id="test-client"), verifier=object()))
    assert TestClient(protected).get(url).status_code == 401


def _unavailable(*args, **kwargs):
    raise RuntimeError("private arn credentials endpoint table coordinates")


@pytest.mark.parametrize("source", ["registry", "requests", "deployment"])
def test_catalog_read_failure_is_sanitized_503(monkeypatch, source):
    monkeypatch.setattr(deps, "_adapter", _Registry([]))
    monkeypatch.setattr(deps, "_request_log", _Requests())
    if source == "registry":
        monkeypatch.setattr(deps, "_adapter", SimpleNamespace(list_records=_unavailable))
    elif source == "requests":
        monkeypatch.setattr(deps, "_request_log", SimpleNamespace(list_publications=_unavailable))
    else:
        monkeypatch.setattr(deps, "_request_log", _Requests([_publication("new", job_id="job")]))
        monkeypatch.setattr(
            deps, "_deploy_service", SimpleNamespace(get_deployment=_unavailable),
        )
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 503
    assert response.json() == {"detail": "Catalog summary unavailable"}


@pytest.mark.parametrize("job", [
    _job("job", phase=DeployPhase.READY),
    _job("different"),
    _job("job", asset_type="agent"),
])
def test_catalog_does_not_invent_count_for_unobservable_deployment(monkeypatch, job):
    monkeypatch.setattr(deps, "_adapter", _Registry([]))
    monkeypatch.setattr(deps, "_request_log", _Requests([_publication("new", job_id="job")]))
    monkeypatch.setattr(
        deps, "_deploy_service", SimpleNamespace(get_deployment=lambda _job_id: job),
    )
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 503


def test_missing_job_preserves_known_assets_and_reports_unresolved_request(monkeypatch):
    monkeypatch.setattr(deps, "_adapter", _Registry([
        _record("published-mcp", DescriptorType.MCP, RecordStatus.APPROVED),
        _record("review-skill", DescriptorType.SKILL, RecordStatus.PENDING_APPROVAL),
    ]))
    orphan = _publication("orphan", job_id="removed-job")
    monkeypatch.setattr(deps, "_request_log", _Requests([orphan, orphan]))
    monkeypatch.setattr(
        deps, "_deploy_service", SimpleNamespace(get_deployment=lambda _job_id: None),
    )
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 200
    assert response.json()["pending_review"] == 1
    assert response.json()["unresolved_requests"] == 1
    assert response.json()["asset_status"] == [
        {"asset_type": "MCP", "requested": 0, "published": 1},
        {"asset_type": "Skill", "requested": 1, "published": 0},
        {"asset_type": "Agent", "requested": 0, "published": 0},
    ]


def test_catalog_deduplicates_request_ids_and_linked_job_history(monkeypatch):
    request = _publication("skill", RequestKind.SKILL)
    monkeypatch.setattr(deps, "_adapter", _Registry([]))
    monkeypatch.setattr(deps, "_request_log", _Requests([
        request, request,
        _publication("old", job_id="deleted"),
        _publication("linked", job_id="deleted", record_id="deleted-record"),
        _publication("old-failure", job_id="failed"),
        _publication("failure", job_id="failed", status=RequestStatus.FAILED),
    ]))
    monkeypatch.setattr(deps, "_deploy_service", object())
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 200
    assert response.json()["asset_status"] == [
        {"asset_type": "MCP", "requested": 0, "published": 0},
        {"asset_type": "Skill", "requested": 1, "published": 0},
        {"asset_type": "Agent", "requested": 0, "published": 0},
    ]


def _wire_registry_pages(monkeypatch, pages):
    class Provider:
        def __init__(self):
            self.pages = iter(pages)
            self.calls = []

        def list_registry_records(self, **kwargs):
            self.calls.append(kwargs)
            if kwargs["filters"] == [{"name": "status", "values": ["DRAFT"]}]:
                return next(self.pages)
            return {"registryRecords": []}

    provider = Provider()
    monkeypatch.setattr(deps, "_adapter", AwsRegistryAdapter(
        namespace="agent-registry", control_client=provider, data_client=provider,
    ))
    monkeypatch.setattr(deps, "_request_log", _Requests())
    return provider


def _registry_item(record_id, **kwargs):
    return {
        "recordId": record_id, "name": record_id, "recordType": "MCP",
        "status": "DRAFT", "recordVersion": "1.0.0", **kwargs,
    }


def test_catalog_consumes_registry_pages_past_1000_and_final_empty_page(monkeypatch):
    pages = [
        {"registryRecords": [
            _registry_item(f"mcp-{index}") for index in range(start, start + 100)
        ], "nextToken": str(start + 100)}
        for start in range(0, 1000, 100)
    ]
    provider = _wire_registry_pages(monkeypatch, [*pages,
        {"registryRecords": [_registry_item("last-skill", recordType="SKILL")],
         "nextToken": "last"},
        {"registryRecords": []},
    ])
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 200, response.text
    assert response.json()["pending_review"] == 1001
    assert response.json()["asset_status"] == [
        {"asset_type": "MCP", "requested": 1000, "published": 0},
        {"asset_type": "Skill", "requested": 1, "published": 0},
        {"asset_type": "Agent", "requested": 0, "published": 0},
    ]
    assert any(call.get("nextToken") == "last" for call in provider.calls)
    assert {call["filters"][0]["values"][0] for call in provider.calls} == {
        "CREATING", "DRAFT", "PENDING_APPROVAL", "UPDATING", "APPROVED", "REJECTED", "DEPRECATED",
    }


@pytest.mark.parametrize("page", [
    {}, {"registryRecords": None}, {"registryRecords": {}},
    {"registryRecords": [_registry_item("missing-type", recordType=None)]},
    {"registryRecords": [_registry_item("unknown-type", recordType="UNKNOWN")]},
    {"registryRecords": [], "nextToken": 0},
])
def test_catalog_rejects_malformed_registry_page_instead_of_partial_count(monkeypatch, page):
    _wire_registry_pages(monkeypatch, [
        {"registryRecords": [_registry_item("positive-control")], "nextToken": "second"},
        page,
    ])
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 503
    assert response.json() == {"detail": "Catalog summary unavailable"}


def test_catalog_rejects_repeated_registry_cursor(monkeypatch):
    page = {"registryRecords": [_registry_item("repeated")], "nextToken": "repeat"}
    _wire_registry_pages(monkeypatch, [page, page, {"registryRecords": []}])
    assert TestClient(app).get(CATALOG_URL, headers=ADMIN).status_code == 503


def _binding_item(operation, **kwargs):
    kwargs.setdefault("approval_state", ApprovalState.REQUESTED)
    row = binding(operation, sensitivity="UPDATE", **kwargs)
    return {
        "PK": f"AGENT#{row.agent_record_id}",
        "SK": f"TOOL#{row.asset_id}#{row.asset_version}#{operation}",
        "data": asdict(row),
    }


def _wire_identity_pages(monkeypatch, pages):
    table = _Pages(pages)
    monkeypatch.setattr(deps, "_identity_store", DynamoIdentityStore(
        table_name="identity-summary", region="ap-northeast-2", table=table,
    ))
    return table


def test_authorization_summary_reads_full_ledger_without_per_binding_lookups(monkeypatch):
    unexpected_lookups = []

    def extra_lookup():
        unexpected_lookups.append("lookup")
        raise AssertionError("Summary must only read the ledger")

    monkeypatch.setattr(access_router, "get_registry", extra_lookup)
    monkeypatch.setattr(access_router, "get_cognito_user_directory", extra_lookup)
    table = _wire_identity_pages(monkeypatch, [
        {"Items": [_binding_item("first"), _binding_item("approved",
                                                       approval_state=ApprovalState.APPROVED)],
         "LastEvaluatedKey": {"PK": "AGENT#a", "SK": "TOOL#first"}},
        {"Items": [], "LastEvaluatedKey": {"PK": "AGENT#b", "SK": "TOOL#middle"}},
        {"Items": [_binding_item("last"), _binding_item("revoked",
                                                      desired_state=DesiredState.REVOKED)]},
    ])
    response = TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN)
    assert response.status_code == 200, response.text
    assert response.json()["pending"] == 2
    assert unexpected_lookups == []
    assert len(table.calls) == 3
    assert all(call["ConsistentRead"] is True for call in table.calls)


@pytest.mark.parametrize("page", [
    {}, {"Items": None}, {"Items": [None]}, {"Items": [{}]},
    {"Items": [_binding_item("invalid", approval_state="unknown")]},
    {"Items": [], "LastEvaluatedKey": "malformed"},
    RuntimeError("private table coordinates"),
])
def test_authorization_summary_failed_or_malformed_page_is_503(monkeypatch, page):
    _wire_identity_pages(monkeypatch, [
        {"Items": [_binding_item("first")],
         "LastEvaluatedKey": {"PK": "AGENT#a", "SK": "TOOL#first"}},
        page,
    ])
    response = TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN)
    assert response.status_code == 503
    assert response.json() == {"detail": "Authorization summary unavailable"}


@pytest.mark.parametrize("snapshot", [
    None, AgentAuthorizationLedgerSnapshot(),
    AgentAuthorizationLedgerSnapshot(complete=True, tool_bindings=(None,)),
    AgentAuthorizationLedgerSnapshot(complete=True, tool_bindings=(
        binding("invalid", sensitivity="READ", desired_state="unknown"),
    )),
])
def test_authorization_summary_requires_complete_valid_snapshot(monkeypatch, snapshot):
    monkeypatch.setattr(deps, "_identity_store", SimpleNamespace(
        get_agent_authorization_ledger_snapshot=lambda: snapshot,
    ))
    response = TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN)
    assert response.status_code == 503


def test_empty_observed_sources_return_zero_counts(monkeypatch):
    monkeypatch.setattr(deps, "_adapter", _Registry([]))
    monkeypatch.setattr(deps, "_request_log", _Requests())
    catalog = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert catalog.status_code == 200
    assert catalog.json()["pending_review"] == 0
    assert catalog.json()["asset_status"] == [
        {"asset_type": "MCP", "requested": 0, "published": 0},
        {"asset_type": "Skill", "requested": 0, "published": 0},
        {"asset_type": "Agent", "requested": 0, "published": 0},
    ]
    authorization = TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN)
    assert authorization.status_code == 200
    assert authorization.json()["pending"] == 0


@mock_aws
def test_publication_snapshot_projection_works_with_real_store_writes():
    table = boto3.resource("dynamodb", region_name="ap-northeast-2").create_table(
        TableName="summary-requests",
        KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}],
        AttributeDefinitions=[{"AttributeName": "PK", "AttributeType": "S"}],
        BillingMode="PAY_PER_REQUEST",
    )
    store = DynamoRequestLog(
        table_name=table.name, region="ap-northeast-2", client=table,
    )
    store.put(_publication("skill", RequestKind.SKILL, record_id="skill-record"))
    store.put(_publication("mcp", RequestKind.DEPLOY_MCP, job_id="mcp-job"))
    store.put(_publication("tool", RequestKind.TOOL_REQUEST))
    store.put(_publication("bundle", RequestKind.BUNDLE_DEPLOY))
    table.put_item(Item={"PK": "JOB#unrelated", "status": "BUILDING"})
    table.put_item(Item={"PK": "REQUEST_PAGE_CURSOR#unrelated"})
    assert [(row.request_id, row.record_id, row.job_id) for row in store.list_publications()] == [
        ("mcp", None, "mcp-job"), ("skill", "skill-record", None),
    ]


@pytest.mark.parametrize("page", [
    {},
    {"Items": [], "LastEvaluatedKey": {"PK": "repeat"}},
    RuntimeError("private table"),
])
def test_catalog_publication_later_page_failure_is_503(monkeypatch, page):
    monkeypatch.setattr(deps, "_adapter", _Registry([]))
    table = _Pages([
        {"Items": [_request_item("first", kind=RequestKind.SKILL)],
         "LastEvaluatedKey": {"PK": "repeat"}},
        page,
    ])
    monkeypatch.setattr(deps, "_request_log", DynamoRequestLog(
        table_name="jobs-summary", region="ap-northeast-2", client=table,
    ))
    response = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert response.status_code == 503
    assert response.json() == {"detail": "Catalog summary unavailable"}


@pytest.mark.parametrize("rows", [
    [replace(_record("bad", DescriptorType.MCP, RecordStatus.APPROVED), status="bogus")],
    [replace(_record("bad", DescriptorType.MCP, RecordStatus.APPROVED),
             descriptor_type="unknown")],
    [_record("same", DescriptorType.MCP, RecordStatus.DRAFT),
     _record("same", DescriptorType.MCP, RecordStatus.APPROVED)],
])
def test_catalog_invalid_or_conflicting_record_state_is_503(monkeypatch, rows):
    monkeypatch.setattr(deps, "_adapter", SimpleNamespace(list_records=lambda *a, **kw: rows))
    monkeypatch.setattr(deps, "_request_log", _Requests())
    assert TestClient(app).get(CATALOG_URL, headers=ADMIN).status_code == 503


def test_authorization_summary_has_no_legacy_200_row_cap():
    store = deps.get_identity_store()
    for index in range(205):
        store.put_agent_tool_binding(binding(
            f"operation-{index}", sensitivity="READ", approval_state=ApprovalState.REQUESTED,
        ))
    response = TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN)
    assert response.status_code == 200
    assert response.json()["pending"] == 205


def test_authorization_summary_agrees_with_requested_filter():
    from agora.domains.identity.authorization_request_listing import is_requested_authorization
    store = deps.get_identity_store()
    for approval in ApprovalState:
        store.put_agent_tool_binding(binding(approval.value, sensitivity="READ", approval_state=approval))
    expected = sum(is_requested_authorization(b) for b in store.get_agent_authorization_ledger_snapshot().tool_bindings)
    assert TestClient(app).get(AUTHORIZATION_URL, headers=ADMIN).json()["pending"] == expected == 1


def test_unconfirmed_publication_is_unresolved_not_a_new_asset(monkeypatch):
    monkeypatch.setattr(deps, "_adapter", _Registry([]))
    monkeypatch.setattr(deps, "_request_log", _Requests([
        PublishRequest(request_id="ambiguous", principal="user", kind=RequestKind.SKILL,
                       status=RequestStatus.READBACK_REQUIRED, title="Unknown publication"),
    ]))
    result = TestClient(app).get(CATALOG_URL, headers=ADMIN)
    assert result.status_code == 200
    assert result.json()["unresolved_requests"] == 1
    assert all(r["requested"] == 0 for r in result.json()["asset_status"])
