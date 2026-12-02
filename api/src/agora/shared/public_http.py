"""HTTPS-only transport for user-supplied public endpoints.

Validate every resolved address and connect to that exact sockaddr. Proxies are
disabled because remote proxy DNS would bypass this address policy. TLS continues
to verify the original hostname using the standard library's default context.
"""
from __future__ import annotations

import http.client
import ipaddress
import socket
import urllib.parse
import urllib.request


class PublicEndpointError(ValueError):
    """The destination is not a permitted public HTTP endpoint."""


def read_response_body(response, *, limit: int) -> bytes:
    """Bound memory use for both successful and error responses."""
    body = response.read(limit + 1)
    if len(body) > limit:
        raise PublicEndpointError("Endpoint response exceeds the permitted size.")
    return body


def _url_parts(url: str) -> urllib.parse.SplitResult:
    if any(ord(c) <= 32 or ord(c) == 127 for c in url):
        raise PublicEndpointError("Endpoint URL contains whitespace or control characters.")
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port
        host = parts.hostname
    except ValueError as exc:
        raise PublicEndpointError("Invalid endpoint URL.") from exc
    if parts.scheme != "https" or not host:
        raise PublicEndpointError("A public HTTPS endpoint is required.")
    if parts.username is not None or parts.password is not None or "%" in host:
        raise PublicEndpointError("Endpoint userinfo and scoped addresses are not permitted.")
    if port is not None and not 1 <= port <= 65535:
        raise PublicEndpointError("Invalid endpoint port.")
    return parts


def _public_addresses(host: str, port: int) -> list[tuple]:
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM,
                                  proto=socket.IPPROTO_TCP)
    if not addresses:
        raise PublicEndpointError("Endpoint did not resolve to a public address.")
    for family, _kind, _proto, _canon, sockaddr in addresses:
        if family not in {socket.AF_INET, socket.AF_INET6}:
            raise PublicEndpointError("Unsupported endpoint address family.")
        address = ipaddress.ip_address(sockaddr[0])
        if isinstance(address, ipaddress.IPv6Address) and (
            address.sixtofour is not None
            or address.teredo is not None
            or address in ipaddress.ip_network("64:ff9b::/96")
            or address in ipaddress.ip_network("64:ff9b:1::/48")
        ):
            raise PublicEndpointError("IPv6 transition addresses are not permitted.")
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        if not address.is_global or address.is_multicast or address.is_reserved:
            raise PublicEndpointError("Endpoint must resolve only to public unicast addresses.")
    return addresses


def _connect_public(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None):
    host, port = address
    # Validate the whole answer before connecting, including mixed DNS responses.
    addresses = _public_addresses(host, port)
    last_error = None
    for family, kind, proto, _canon, sockaddr in addresses:
        sock = socket.socket(family, kind, proto)
        try:
            if timeout is not socket._GLOBAL_DEFAULT_TIMEOUT:
                sock.settimeout(timeout)
            if source_address:
                sock.bind(source_address)
            # Numeric sockaddr from the validated answer; no second hostname lookup.
            sock.connect(sockaddr)
            return sock
        except OSError as exc:
            last_error = exc
            sock.close()
    raise last_error or PublicEndpointError("No public endpoint address could be connected.")


class _PublicHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = _connect_public


class _RejectPlainHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        # Suppress urllib's default plaintext handler even if a future caller
        # bypasses the URL/redirect validation above.
        raise PublicEndpointError("Plaintext HTTP transport is disabled.")


class _PublicHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_PublicHTTPSConnection, req, context=self._context)


def _origin(parts):
    return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)


class _PublicRedirectHandler(urllib.request.HTTPRedirectHandler):
    max_redirections = 5

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # urllib otherwise drains redirect bodies without a size limit. These
        # connections are not pooled; close before its drain or any policy error.
        if fp is not None:
            fp.close()
        before = _url_parts(req.full_url)
        after = _url_parts(newurl)
        if before.scheme == "https" and after.scheme != "https":
            raise PublicEndpointError("HTTPS endpoint redirects must retain HTTPS.")
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None and _origin(before) != _origin(after):
            for header in ("Authorization", "Proxy-authorization", "Cookie", "Mcp-session-id"):
                redirected.remove_header(header)
        # Each redirect is opened through the same pinned-address connection classes.
        return redirected


class _NoCredentialRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if fp is not None:
            fp.close()
        raise PublicEndpointError("Credential-bearing requests must not follow redirects.")


def open_public_url(
    request: urllib.request.Request, *, timeout: float, credentials: bool = False,
):
    """Open a public endpoint; callers remain responsible for bounding/closing reads."""
    parts = _url_parts(request.full_url)
    if credentials and (parts.scheme != "https" or parts.fragment):
        raise PublicEndpointError("Credential-bearing requests require an HTTPS URL without a fragment.")
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        _RejectPlainHTTPHandler(),
        _PublicHTTPSHandler(),
        _NoCredentialRedirectHandler() if credentials else _PublicRedirectHandler(),
    )
    return opener.open(request, timeout=timeout)
