"""Security regressions from source review; all upstream calls are mocked."""
import json
import logging
import uuid
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agora.domains.identity.credential_broker import CredentialBrokerError
from agora.domains.identity.models import CognitoTokenUse
from agora.domains.catalog.install.models import InstallInstruction, Shell
from agora.domains.catalog.install.recipes import ConfigEntryRecipe, DirectoryInstallRecipe
from agora.domains.catalog.install.models import OS
from agora.domains.playground.invoke_service import (
    AgentCoreInvoker,
    CognitoTokenProvider,
    InvokeError,
    _classify_invoke_error,
)
from agora.shared import deps


def test_cognito_discriminators_keep_the_external_wire_values():
    assert CognitoTokenUse.ACCESS.value == "access"
    assert CognitoTokenUse.ID.value == "id"


def test_installation_shell_is_typed_metadata_with_stable_api_values():
    for system in OS:
        instruction = ConfigEntryRecipe().build(
            "sample", "https://tools.example.test/mcp", system,
        )
        expected = Shell.POWERSHELL if system is OS.WINDOWS else Shell.BASH
        assert instruction.command_shell is expected
        assert instruction.shell == expected.value
        skill = DirectoryInstallRecipe({system: "~/.claude/skills"}).build(
            "sample", "https://source.example.test/archive", system,
        )
        assert skill.command_shell is expected
        assert skill.shell == expected.value
    with pytest.raises(TypeError, match="Shell"):
        InstallInstruction(
            tool_id="test", asset_type="mcp", os="linux",
            command_shell=True, kind="config", target_path="test", note="test",
        )


def provider(
    response, status=200, now=lambda: 1000,
    endpoint_url="https://issuer.example.test/oauth2/token",
):
    secret = uuid.uuid4().hex
    cognito = Mock()
    cognito.describe_user_pool_client.return_value = {
        "UserPoolClient": {"ClientSecret": secret},
    }
    post = Mock(return_value=(status, json.dumps(response).encode()))
    result = CognitoTokenProvider(
        pool_id="test-pool", client_id="test-client",
        token_url=endpoint_url,
        scope="test/invoke", region="us-east-1", cognito_client=cognito,
        http_post=post, now=now,
    )
    return result, post


def test_nonproduction_broker_does_not_return_placeholder_credentials(monkeypatch):
    monkeypatch.setattr(deps, "_credential_broker", None)
    monkeypatch.setattr(
        deps, "load_config", lambda: SimpleNamespace(stage="dev", identity_region="us-east-1"),
    )
    client = Mock(side_effect=AssertionError("No real AWS client permitted"))
    monkeypatch.setattr("boto3.client", client)
    with pytest.raises(CredentialBrokerError, match="disabled"):
        deps.get_credential_broker().assume(
            role_arn="arn:aws:iam::123456789012:role/test", external_id=None,
            source_identity="test-user", session_policy={}, duration_seconds=900,
        )
    client.assert_not_called()


def test_oauth_error_does_not_disclose_upstream_payload():
    marker = uuid.uuid4().hex
    instance, _ = provider({"error_description": marker}, status=400)
    with pytest.raises(InvokeError) as error:
        instance.token()
    assert error.value.status == 502
    assert marker not in str(error.value)


@pytest.mark.parametrize("value", [None, "", 123, {}, "contains space", "line\nbreak"])
def test_invalid_access_token_is_not_cached(value):
    instance, _ = provider({"access_token": value, "expires_in": 3600})
    with pytest.raises(InvokeError):
        instance.token()
    assert instance._token is None


@pytest.mark.parametrize("expiry", [None, True, 0, -1, "3600", float("inf"), float("nan")])
def test_invalid_lifetime_cannot_create_a_cache_entry(expiry):
    value = uuid.uuid4().hex
    instance, _ = provider({"access_token": value, "expires_in": expiry})
    with pytest.raises(InvokeError):
        instance.token()
    assert instance._token is None


def test_valid_token_is_reused_then_refreshed():
    value = uuid.uuid4().hex
    clock = [1000]
    endpoint = "https://configured-issuer.example.test/oauth2/token"
    instance, post = provider(
        {"access_token": value, "expires_in": 120}, now=lambda: clock[0],
        endpoint_url=endpoint,
    )
    assert instance.token() == value
    assert instance.token() == value
    assert post.call_count == 1
    clock[0] += 61
    assert instance.token() == value
    assert post.call_count == 2
    assert post.call_args.args[0] == endpoint


@pytest.mark.parametrize("response", [None, [], {}, {"error": "invalid_request"}])
def test_malformed_token_response_fails_closed(response):
    instance, _ = provider(response)
    with pytest.raises(InvokeError):
        instance.token()
    assert instance._token is None


@pytest.mark.parametrize("kind", ["MAC", "", None, 123])
def test_non_bearer_response_is_rejected(kind):
    instance, _ = provider({
        "access_token": uuid.uuid4().hex, "expires_in": 3600, "token_type": kind,
    })
    with pytest.raises(InvokeError):
        instance.token()


def test_cache_lifetime_is_capped_when_issuer_reports_excessive_ttl():
    instance, _ = provider({"access_token": uuid.uuid4().hex, "expires_in": 10**9})
    instance.token()
    assert instance._exp == 4600


@pytest.mark.parametrize("http_status", [None, 413])
def test_size_errors_preserve_safe_diagnostics_without_raw_log_data(caplog, http_status):
    marker = uuid.uuid4().hex
    raw = marker if http_status else (
        "An error occurred (413) when calling the CreateEvent operation: " + marker
    )
    with caplog.at_level(logging.WARNING):
        result = _classify_invoke_error(
            raw, fallback_message="failed", fallback_status=502, http_status=http_status,
        )
    assert result.status == 413
    assert caplog.records
    assert marker not in str(result)
    for record in caplog.records:
        assert marker not in repr(record.__dict__)


@pytest.mark.parametrize("http_status", [400, 403, 500])
def test_runtime_http_error_does_not_echo_provider_body(http_status):
    marker = uuid.uuid4().hex
    invoker = AgentCoreInvoker(
        region="us-east-1", token_provider=Mock(),
        http_post=Mock(return_value=(http_status, marker.encode())),
    )
    with pytest.raises(InvokeError) as error:
        invoker.call(
            runtime_arn="arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/test",
            method="message/send", params={}, session_id="test-session",
        )
    assert error.value.status == http_status
    assert marker not in str(error.value)


def test_runtime_protocol_error_does_not_echo_application_details():
    marker = uuid.uuid4().hex
    invoker = AgentCoreInvoker(
        region="us-east-1", token_provider=Mock(),
        http_post=Mock(return_value=(200, json.dumps({
            "error": {"code": -32603, "message": marker},
        }).encode())),
    )
    with pytest.raises(InvokeError) as error:
        invoker.invoke(runtime_arn="test-runtime", prompt="test", session_id="test-session")
    assert marker not in str(error.value)


@pytest.mark.parametrize("payload", [b"not-json", b"[]", b"null", b'"plain text"'])
def test_runtime_call_rejects_non_object_protocol_responses(payload):
    invoker = AgentCoreInvoker(
        region="us-east-1", token_provider=Mock(),
        http_post=Mock(return_value=(200, payload)),
    )
    with pytest.raises(InvokeError) as error:
        invoker.call(
            runtime_arn="test-runtime", method="message/send",
            params={}, session_id="test-session",
        )
    assert error.value.status == 502
    assert payload.decode() not in str(error.value)
