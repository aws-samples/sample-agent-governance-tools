from unittest.mock import Mock
import secrets

import pytest
from botocore.exceptions import ClientError

from agora.domains.runtime.deploy.aws_adapter import AwsDeployAdapter


def provision(code):
    control = Mock()
    control.get_oauth2_credential_provider.side_effect = ClientError(
        {"Error": {"Code": code, "Message": "Synthetic observation failure"}},
        "GetOauth2CredentialProvider",
    )
    adapter = AwsDeployAdapter(region="us-east-1")
    adapter._control = Mock(return_value=control)
    arguments = dict(
        name="synthetic-provider",
        discovery_url="https://cognito-idp.us-east-1.amazonaws.com/us-east-1_fixture/.well-known/openid-configuration",
        user_pool_id="us-east-1_fixture",
        client_id="synthetic-client",
        client_secret=secrets.token_urlsafe(32),
    )
    return adapter, control, arguments


@pytest.mark.parametrize("code", ["AccessDeniedException", "ThrottlingException", "InternalServerException"])
def test_unobserved_provider_never_triggers_creation(code):
    adapter, control, arguments = provision(code)
    with pytest.raises(RuntimeError, match="creation was not attempted"):
        adapter.ensure_oauth2_credential_provider(**arguments)
    control.create_oauth2_credential_provider.assert_not_called()


def test_confirmed_absence_can_create_provider():
    adapter, control, arguments = provision("ResourceNotFoundException")
    assert adapter.ensure_oauth2_credential_provider(**arguments) is True
    control.create_oauth2_credential_provider.assert_called_once()
    sent = control.create_oauth2_credential_provider.call_args.kwargs
    assert sent["oauth2ProviderConfigInput"]["customOauth2ProviderConfig"]["clientSecret"] == arguments["client_secret"]
