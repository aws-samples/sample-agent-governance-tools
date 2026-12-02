from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from starlette.requests import Request

from agora.domains.identity import directory_router
from agora.domains.identity.models import Principal
from agora.domains.identity.users_service import UserManagementService
from agora.domains.identity.user_directory import DirectoryUser, DirectoryUserPage
from agora.domains.catalog import router as catalog
from agora.domains.catalog.registry.models import DescriptorType, RecordStatus, RegistryRecord
from agora.domains.playground.scaffold import MODEL_ID_MAP, ScaffoldSpec, build_scaffold
from agora.domains.playground.router import ScaffoldRequest


def test_contact_search_does_not_read_groups_or_mfa(monkeypatch):
    users = tuple(DirectoryUser(str(i), str(i), f"person{i}@example.invalid", f"Person {i}",
                                "", "CONFIRMED", True) for i in range(11))
    directory = SimpleNamespace(
        list_users=Mock(return_value=DirectoryUserPage(users, None)),
        get_user=Mock(side_effect=AssertionError("Contact search must not hydrate MFA")),
        list_groups=Mock(side_effect=AssertionError("Contact search must not load groups")),
    )
    service = UserManagementService(directory, None)
    monkeypatch.setattr(directory_router, "get_user_management_service", lambda: service)
    request = Request({"type": "http", "headers": []})
    request.state.principal = Principal(principal_id="self", roles=("user",), source="test",
                                        email="PERSON0@example.invalid")
    result = directory_router.search_members(request, q="person")
    assert directory.list_users.call_count == 2
    directory.get_user.assert_not_called()
    directory.list_groups.assert_not_called()
    assert len(result.items) == 10 and result.truncated
    assert any(item.email == "person0@example.invalid" for item in result.items)
    assert all(set(item.model_dump()) == {"email", "name"} for item in result.items)


def test_tool_projection_skips_unrelated_enrichment(monkeypatch):
    tools = {"inlineContent": '{"tools":[{"name":"read","sensitivity":"READ"}]}'}
    record = RegistryRecord("mcp", "reg", "MCP", DescriptorType.MCP, "1", RecordStatus.APPROVED,
                            descriptors={"mcp": {"tools": tools, "sourcePrefix": "private/path"}})
    registry = SimpleNamespace(get_record=Mock(return_value=record))
    monkeypatch.setattr(catalog, "get_registry", lambda: registry)
    monkeypatch.setattr(catalog, "get_registry_id", lambda: "reg")
    for name in ("get_aux", "get_stats_store", "get_trust_summary_port"):
        monkeypatch.setattr(catalog, name, Mock(side_effect=AssertionError("Unrelated enrichment")))
    result = catalog.get_asset_tool_descriptors("mcp")
    assert result == {"record_id": "mcp", "version": "1", "descriptors": {"mcp": {"tools": tools}}}
    registry.get_record.assert_called_once_with("reg", "mcp")


@pytest.mark.parametrize("memory", [{"mode": "DISABLED"},
                                  {"mode": "MANAGED", "strategies": ["SEMANTIC"]}])
def test_readme_locale_does_not_change_generated_code(memory):
    kwargs = dict(name="sample", model=next(iter(MODEL_ID_MAP)), description="한국어 입력",
                  system_prompt="사용자 프롬프트 IA-61 보존", memory=memory)
    en = build_scaffold(ScaffoldSpec(**kwargs, language="en"))
    ko = build_scaffold(ScaffoldSpec(**kwargs, language="ko"))
    assert "## Local development" in en["README.md"].decode()
    assert "## 로컬 실행" in ko["README.md"].decode()
    assert ("## Managed memory" in en["README.md"].decode()) == (memory["mode"] == "MANAGED")
    assert ("## 관리형 메모리" in ko["README.md"].decode()) == (memory["mode"] == "MANAGED")
    assert {k: v for k, v in en.items() if k != "README.md"} == {
        k: v for k, v in ko.items() if k != "README.md"}


def test_scaffold_language_contract():
    assert ScaffoldRequest(name="sample").language == "en"
    assert ScaffoldRequest(name="sample", language="ko").language == "ko"
    with pytest.raises(ValueError):
        ScaffoldRequest(name="sample", language="fr")


@pytest.mark.parametrize("builtin", ["browser", "code_interpreter"])
def test_disabled_builtin_creation_is_rejected_before_scaffolding(builtin):
    with pytest.raises(ValueError):
        ScaffoldRequest(name="sample", builtin_tools=[builtin])
    with pytest.raises(ValueError):
        build_scaffold(ScaffoldSpec(
            name="sample", model=next(iter(MODEL_ID_MAP)), description="Synthetic fixture",
            system_prompt="Reply concisely.", builtin_tools=[builtin],
        ))


@pytest.mark.parametrize("language,heading", [("en", "## Local development"), ("ko", "## 로컬 실행")])
def test_preview_and_zip_use_request_language(language, heading, monkeypatch):
    import io
    import zipfile
    from agora.domains.playground import router

    monkeypatch.setattr(router, "_with_catalog_mcp_bindings", lambda tools: tools)
    monkeypatch.setattr(router, "_with_skill_bodies", lambda tools: tools)
    req = ScaffoldRequest(name="sample", language=language)
    request = Request({"type": "http", "headers": []})
    preview = router.playground_scaffold(req, request)
    readme = next(node["content"] for node in preview["files"] if node["name"] == "README.md")
    response = router.playground_scaffold(req, request, format="zip")
    with zipfile.ZipFile(io.BytesIO(response.body)) as archive:
        assert archive.read("README.md").decode() == readme
    assert heading in readme


def test_tool_projection_keeps_authentication_boundary():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from agora.domains.identity.middleware import IdentityMiddleware
    from agora.domains.identity.service import IdentityService

    app = FastAPI()
    app.include_router(catalog.router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(SimpleNamespace(
        stage="test", auth_mode="cognito", auth_cognito_issuer="https://issuer.example.invalid",
        auth_cognito_client_id="fixture",
    )))
    response = TestClient(app).get("/api/assets/mcp/tool-descriptors")
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
