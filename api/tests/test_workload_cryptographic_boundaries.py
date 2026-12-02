"""Real local JWT and Ed25519 verification; no AWS/JWKS network calls."""
import base64
import copy
import time
from unittest.mock import Mock

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
from starlette.datastructures import Headers

from agora.domains.identity.token_verifier import AuthenticationError
from agora.domains.identity.models import CognitoTokenUse
from agora.domains.identity.workload import (
    WorkloadAssertionVerifier, WorkloadTokenVerifier, workload_assertion_message,
)


def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


@pytest.mark.parametrize("change", [
    "body", "nonce", "key", "signature", "workload", "past", "future",
])
def test_changed_request_identity_or_signature_is_rejected_before_nonce_claim(change):
    key = Ed25519PrivateKey.generate()
    public_key = encode(key.public_key().public_bytes_raw())
    body = {"agent_id": "agent", "asset_id": "asset", "operation_id": "lookup"}
    signature = key.sign(workload_assertion_message(
        workload_id="workload", timestamp=1000, nonce="fixture-nonce-00000001", request_body=body,
    ))
    headers = {
        "x-agora-workload-id": "workload", "x-agora-workload-timestamp": "1000",
        "x-agora-workload-nonce": "fixture-nonce-00000001",
        "x-agora-workload-signature": encode(signature),
    }
    altered = copy.deepcopy(body)
    if change == "body":
        altered["operation_id"] = "delete"
    elif change == "key":
        public_key = encode(Ed25519PrivateKey.generate().public_key().public_bytes_raw())
    elif change == "signature":
        headers["x-agora-workload-signature"] = encode(bytes([signature[0] ^ 1]) + signature[1:])
    elif change == "nonce":
        headers["x-agora-workload-nonce"] = "fixture-nonce-00000002"
    elif change == "workload":
        headers["x-agora-workload-id"] = "other"
    else:
        headers["x-agora-workload-timestamp"] = "939" if change == "past" else "1061"
    claim = Mock(return_value=True)
    verifier = WorkloadAssertionVerifier(now=lambda: 1000, claim_nonce=claim)
    with pytest.raises(AuthenticationError):
        verifier.authenticate(Headers(headers), workload_id="workload", public_key=public_key,
                              request_body=altered)
    claim.assert_not_called()


@pytest.mark.parametrize("change", ["valid", "signature", "issuer", "client", "scope", "token_use", "expired"])
def test_workload_access_token_is_cryptographically_bound_to_configured_issuer_client_scope(change):
    key = generate_private_key(public_exponent=65537, key_size=2048)
    now = int(time.time())
    claims = {
        "iss": "https://identity.example.test", "sub": "machine", "client_id": "machine",
        "token_use": CognitoTokenUse.ACCESS.value, "scope": "agora/invoke", "iat": now - 1, "exp": now + 300,
    }
    if change == "issuer":
        claims["iss"] = "https://other.example.test"
    elif change == "client":
        claims["client_id"] = "other"
    elif change == "scope":
        claims["scope"] = "other/invoke"
    elif change == "token_use":
        claims["token_use"] = CognitoTokenUse.ID.value
    elif change == "expired":
        claims["exp"] = now - 10
    signing_key = generate_private_key(public_exponent=65537, key_size=2048) if change == "signature" else key
    token = jwt.encode(claims, signing_key, algorithm="RS256")
    verifier = WorkloadTokenVerifier(
        issuer="https://identity.example.test", client_id="machine", required_scope="agora/invoke",
        signing_key_resolver=lambda _: key.public_key(),
    )
    headers = Headers({"x-agora-workload-token": token})
    if change == "valid":
        assert verifier.authenticate(headers).client_id == "machine"
    else:
        with pytest.raises(AuthenticationError):
            verifier.authenticate(headers)
