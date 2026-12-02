"""Offline boundaries for scanner findings; no live endpoint or AWS IAM claims."""
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

from agora.domains.identity.credential_broker import AwsStsBroker, DisabledCredentialBroker
from agora.domains.runtime.deploy.aws_adapter import AwsDeployAdapter
from agora.domains.runtime.deploy.models import BuildArtifact
from agora.shared import deps
from agora.shared.config import load_config


@pytest.fixture(autouse=True)
def no_aws_clients(monkeypatch):
    """Unexpected SDK client creation fails instead of reaching credentials/network."""
    monkeypatch.setattr("boto3.client", Mock(side_effect=AssertionError("Unexpected AWS client")))
    monkeypatch.setattr("boto3.resource", Mock(side_effect=AssertionError("Unexpected AWS resource")))


@pytest.mark.parametrize("stage,expected", [("prod", AwsStsBroker), ("dev", DisabledCredentialBroker)])
@pytest.mark.parametrize("backend", ["aws", "mock"])
def test_stage_selects_broker_independently_of_backend_mode(monkeypatch, stage, expected, backend):
    sts = Mock()
    factory = Mock(return_value=sts)
    monkeypatch.setattr("boto3.client", factory)
    monkeypatch.setattr(deps, "_credential_broker", None)
    monkeypatch.setattr(deps, "load_config",
                        lambda: SimpleNamespace(stage=stage, identity_region="us-east-1"))
    monkeypatch.setattr(deps, "backend_mode", lambda: backend)

    broker = deps.get_credential_broker()
    assert isinstance(broker, expected)
    assert deps.get_credential_broker() is broker
    if stage == "prod":
        assert not isinstance(broker, DisabledCredentialBroker)
        factory.assert_called_once_with("sts", region_name="us-east-1")
        assert broker._sts is sts
    else:
        factory.assert_not_called()
    sts.assume_role.assert_not_called()


def test_prod_client_failure_does_not_fall_back_to_fake_broker(monkeypatch):
    monkeypatch.setattr(deps, "_credential_broker", None)
    monkeypatch.setattr(deps, "load_config",
                        lambda: SimpleNamespace(stage="prod", identity_region="us-east-1"))
    monkeypatch.setattr("boto3.client", Mock(side_effect=RuntimeError("Client unavailable")))
    with pytest.raises(RuntimeError, match="Client unavailable"):
        deps.get_credential_broker()
    assert deps._credential_broker is None


@pytest.mark.parametrize("artifact", [
    BuildArtifact("codezip", "releases/example/code.zip", version_id="immutable-version", sha256="a" * 64),
    BuildArtifact("container", "example.invalid/runtime@sha256:" + "b" * 64),
])
@pytest.mark.parametrize("clients,expected", [
    (None, ["machine-client"]),
    (["machine-client", "human-client"], ["machine-client", "human-client"]),
    (" human-client ", ["human-client"]),
])
def test_managed_runtime_retains_deployed_marker_and_jwt(artifact, clients, expected):
    adapter = AwsDeployAdapter(region="us-east-1", artifact_bucket="fixture-artifacts")
    discovery = "https://issuer.example.test/.well-known/openid-configuration"
    cognito = {"client_id": "machine-client", "discoveryUrl": discovery}
    if clients is not None:
        cognito["allowed_clients"] = clients
    identity_env = {"AGORA_RUNTIME_ENV": "local"}
    result = adapter._agent_runtime_payload(
        "fixture-runtime", artifact, "fixture-role", cognito, identity_env=identity_env)

    assert result["environmentVariables"]["AGORA_RUNTIME_ENV"] == "deployed"
    assert result["authorizerConfiguration"] == {
        "customJWTAuthorizer": {"discoveryUrl": discovery, "allowedClients": expected}}
    assert result["protocolConfiguration"]["serverProtocol"] == "A2A"
    assert result["requestHeaderConfiguration"]["requestHeaderAllowlist"] == ["X-Agora-User-Token"]
    assert identity_env == {"AGORA_RUNTIME_ENV": "local"}


@pytest.mark.parametrize("clients", [[], [""], ["   "], ["human-client", ""]])
def test_managed_runtime_rejects_empty_jwt_client_allowlist(clients):
    adapter = AwsDeployAdapter(region="us-east-1", artifact_bucket="fixture-artifacts")
    artifact = BuildArtifact("container", "example.invalid/runtime@sha256:" + "b" * 64)
    with pytest.raises(ValueError, match="non-empty client IDs"):
        adapter._agent_runtime_payload("fixture", artifact, "fixture-role", {
            "client_id": "machine-client", "discoveryUrl": "https://issuer.example.test/.well-known/openid-configuration",
            "allowed_clients": clients,
        })


def portal_environment(origin):
    return {
        "AGORA_ROLE": "portal", "AGORA_STAGE": "prod", "AGORA_REGION": "us-east-1",
        "AGORA_AUTH_MODE": "cognito", "AGORA_WEB_BASE_URL": origin,
        "AGORA_TABLE_NAME": "fixture-catalog", "AGORA_BUCKET_NAME": "fixture-artifacts",
        "AGORA_RUNTIME_PER_AGENT_ROLES_ENABLED": "0",
        "AGORA_M2_OAUTH_COGNITO_USER_POOL_ID": "fixture-pool",
        "AGORA_M2_OAUTH_SCOPE": "https://fixture/invoke",
        "AGORA_M2_OAUTH_DISCOVERY_URL": "https://issuer.example.test/.well-known/openid-configuration",
        "AGORA_M2_OAUTH_GATEWAY_ID": "fixture-gateway",
        "AGORA_M2_OAUTH_GATEWAY_URL": "https://gateway.example.test/mcp",
        "AGORA_M2_OAUTH_GATEWAY_ARN": "fixture-gateway-arn",
        "AGORA_M2_OAUTH_POLICY_ENGINE_ARN": "fixture-policy-engine-arn",
    }


@pytest.mark.parametrize("origin", [
    "http://0.0.0.0:3000", "https://0.0.0.0",
    "http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000",
    "https://127.0.0.2", "https://localhost.", "https://[::]",
    "https://[0:0:0:0:0:0:0:1]", "https://[::ffff:127.0.0.1]",
    "https://127.1", "https://2130706433", "https://0177.0.0.1",
    "http://portal.example.test",
])
def test_portal_origin_rejects_unspecified_ipv4_and_loopback_hosts(origin):
    with patch.dict("os.environ", portal_environment(origin), clear=True):
        with pytest.raises(ValueError, match="requires a public AGORA_WEB_BASE_URL"):
            load_config()


@pytest.mark.parametrize("origin", [
    "https://user:password@portal.example.test",
    "https://portal.example.test?redirect=other",
    "https://portal.example.test#fragment",
    "https://portal.example.test:invalid",
    "https://portal.example.test\n",
])
def test_web_origin_rejects_credentials_and_non_origin_components(origin):
    with patch.dict("os.environ", portal_environment(origin), clear=True):
        with pytest.raises(ValueError):
            load_config()


def test_public_portal_origin_is_accepted_with_same_other_configuration():
    with patch.dict("os.environ", portal_environment("https://portal.example.test"), clear=True):
        config = load_config()
    assert config.web_base_url == "https://portal.example.test"
    assert config.stage == "prod"
