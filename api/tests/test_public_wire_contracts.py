"""Independent wire and network invariants for shared public configuration."""
import ipaddress
import json

import pytest

from agora.domains.identity.models import SecurityFailureType
from agora.domains.playground import invoke_service
from agora.shared.runtime_network import LOCAL_RUNTIME_HOST, MANAGED_RUNTIME_HOST


def test_listener_addresses_keep_distinct_local_and_managed_semantics():
    local = ipaddress.IPv4Address(LOCAL_RUNTIME_HOST)
    managed = ipaddress.IPv4Address(MANAGED_RUNTIME_HOST)
    assert str(local) == "127.0.0.1"
    assert local.is_loopback and not local.is_unspecified
    assert managed.is_unspecified and not managed.is_loopback
    assert not managed.is_global


def test_security_failure_codes_keep_the_existing_json_values():
    expected = [
        "WORKLOAD_TOKEN_MISSING",
        "WORKLOAD_TOKEN_INVALID",
        "WORKLOAD_IDENTITY_NOT_ENROLLED",
        "WORKLOAD_ASSERTION_INVALID",
        "WORKLOAD_ASSERTION_EXPIRED",
        "WORKLOAD_ASSERTION_REPLAYED",
        "DELEGATION_INVALID",
        "DELEGATION_ASSET_NOT_ALLOWED",
    ]
    assert json.loads(json.dumps(list(SecurityFailureType))) == expected
    for value in expected:
        assert SecurityFailureType(value).value == value
    with pytest.raises(ValueError):
        SecurityFailureType("unsupported")


@pytest.mark.parametrize("expires_at,reason,message", [
    (None, "user_token_expiry_unknown", "로그인 토큰의 만료 시각을 확인할 수 없어요."),
    (True, "user_token_expiry_unknown", "로그인 토큰의 만료 시각을 확인할 수 없어요."),
    (1299, "user_token_expiring", "로그인 토큰의 남은 시간이 에이전트 최대 실행시간보다 짧아요."),
])
def test_session_errors_preserve_status_message_and_response_detail(
    monkeypatch, expires_at, reason, message,
):
    monkeypatch.setattr(invoke_service, "_now_epoch_seconds", lambda: 1000)
    with pytest.raises(invoke_service.InvokeError) as caught:
        invoke_service.require_user_token_lifetime(expires_at)
    assert str(caught.value) == message
    assert caught.value.status == 409
    assert caught.value.detail == {
        "code": f"playground.{reason}",
        "message": message,
        "reason": reason,
        "remediation": (
            "세션을 갱신한 뒤 다시 시도해 주세요. 계속되면 로그아웃 후 다시 로그인하세요."
        ),
    }


def test_session_with_sufficient_remaining_lifetime_is_still_accepted(monkeypatch):
    monkeypatch.setattr(invoke_service, "_now_epoch_seconds", lambda: 1000)
    invoke_service.require_user_token_lifetime(1300)
    invoke_service.require_user_token_lifetime(5000)
