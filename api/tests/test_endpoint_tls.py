"""TLS must be required before any external endpoint lookup or injected fetch."""
import urllib.request
from unittest.mock import Mock, patch

import pytest

from agora.domains.catalog.a2a.protocol import fetch_agent_card
from agora.domains.catalog.mcp.registry import McpEndpointError
from agora.shared.public_http import (
    PublicEndpointError,
    _RejectPlainHTTPHandler,
    open_public_url,
)


@pytest.mark.parametrize("credentials", [False, True])
@pytest.mark.parametrize("url", ["http://public.example/card", "HTTP://public.example/card"])
def test_plaintext_endpoints_are_rejected_before_dns(credentials, url):
    with patch("socket.getaddrinfo") as resolve:
        with pytest.raises(PublicEndpointError):
            open_public_url(urllib.request.Request(url), timeout=1, credentials=credentials)
    resolve.assert_not_called()


def test_a2a_plaintext_is_rejected_even_when_the_transport_is_injected():
    fetch = Mock()
    with pytest.raises(McpEndpointError):
        fetch_agent_card("http://agent.example/card", http_get=fetch)
    fetch.assert_not_called()


@pytest.mark.parametrize("url", ["http://public.example/", "HTTP://public.example/"])
def test_default_urllib_plaintext_handler_cannot_be_used_as_a_fallback(url):
    with patch("socket.getaddrinfo") as resolve:
        with pytest.raises(PublicEndpointError):
            _RejectPlainHTTPHandler().http_open(
                urllib.request.Request(url),
            )
    resolve.assert_not_called()
