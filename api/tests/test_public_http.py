"""Offline transport regression tests: no DNS, listening sockets, or AWS calls."""
import io
import socket
import ssl
import unittest
import urllib.request
from unittest.mock import Mock, patch
from agora.shared.runtime_network import MANAGED_RUNTIME_HOST

from agora.shared.public_http import (
    PublicEndpointError,
    _PublicHTTPSConnection,
    _PublicRedirectHandler,
    _connect_public,
    open_public_url,
)


def address(ip, port=80):
    family = socket.AF_INET6 if ":" in ip else socket.AF_INET
    sockaddr = (ip, port, 0, 0) if family == socket.AF_INET6 else (ip, port)
    return (family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", sockaddr)


class FakeSocket:
    def __init__(self, response=b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"):
        self.response = response
        self.connected = None
        self.sent = b""
        self.closed = False

    def settimeout(self, timeout):
        self.timeout = timeout

    def setsockopt(self, *args):
        pass

    def connect(self, sockaddr):
        self.connected = sockaddr

    def sendall(self, data):
        self.sent += data

    def makefile(self, *args):
        return io.BytesIO(self.response)

    def close(self):
        self.closed = True


class PublicHTTPTests(unittest.TestCase):
    def setUp(self):
        # Keep network I/O offline while exercising the HTTPS handler. Certificate
        # verification and original-hostname SNI are checked separately below.
        tls = patch("ssl.SSLContext.wrap_socket", side_effect=lambda sock, **kwargs: sock)
        tls.start()
        self.addCleanup(tls.stop)

    def test_public_https_and_proxy_bypass(self):
        sock = FakeSocket()
        with patch.dict("os.environ", {"http_proxy": "http://127.0.0.1:3128"}), \
             patch("socket.getaddrinfo", return_value=[address("93.184.216.34", 443)]) as dns, \
             patch("socket.socket", return_value=sock):
            with open_public_url(urllib.request.Request("https://public.example/path"),
                                 timeout=4) as response:
                self.assertEqual(response.read(), b"ok")
        self.assertEqual(dns.call_args.args[:2], ("public.example", 443))
        self.assertEqual(dns.call_count, 1)
        self.assertEqual(sock.connected, ("93.184.216.34", 443))
        self.assertIn(b"Host: public.example", sock.sent)

    def test_nonpublic_and_transition_addresses_never_connect(self):
        for ip in ("127.0.0.1", "10.0.0.1", "169.254.169.254", "169.254.170.2",
                   MANAGED_RUNTIME_HOST, "224.0.0.1", "100.64.0.1", "::1", "fc00::1",
                   "fe80::1", "::ffff:127.0.0.1", "64:ff9b::a9fe:a9fe",
                   "2002:7f00:1::", "2001:db8::1"):
            with self.subTest(ip=ip), \
                 patch("socket.getaddrinfo", return_value=[address(ip)]), \
                 patch("socket.socket") as factory:
                with self.assertRaises(PublicEndpointError):
                    _connect_public(("input.example", 80), 4)
                factory.assert_not_called()

    def test_mixed_dns_answer_is_rejected_before_any_connect(self):
        with patch("socket.getaddrinfo", return_value=[
            address("93.184.216.34"), address("10.0.0.1")
        ]), patch("socket.socket") as factory:
            with self.assertRaises(PublicEndpointError):
                _connect_public(("mixed.example", 80), 4)
            factory.assert_not_called()

    def test_dns_is_not_repeated_after_validation(self):
        sock = FakeSocket()
        with patch("socket.getaddrinfo", side_effect=[
            [address("93.184.216.34")], [address("127.0.0.1")]
        ]) as dns, patch("socket.socket", return_value=sock):
            _connect_public(("rebinding.example", 80), 3)
        self.assertEqual(dns.call_count, 1)
        self.assertEqual(sock.connected, ("93.184.216.34", 80))

    def test_tls_verifies_original_hostname(self):
        sock = FakeSocket()
        connection = _PublicHTTPSConnection("public.example", timeout=3)
        self.assertEqual(connection._context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(connection._context.check_hostname)
        with patch("socket.getaddrinfo", return_value=[address("93.184.216.34", 443)]), \
             patch("socket.socket", return_value=sock), \
             patch.object(connection._context, "wrap_socket", return_value=sock) as tls:
            connection.connect()
        tls.assert_called_once_with(sock, server_hostname="public.example")
        self.assertEqual(sock.connected, ("93.184.216.34", 443))

    def test_untrusted_certificate_fails_without_plaintext_fallback(self):
        sock = FakeSocket()
        with patch("socket.getaddrinfo", return_value=[address("93.184.216.34", 443)]) as dns, \
             patch("socket.socket", return_value=sock), \
             patch("ssl.SSLContext.wrap_socket",
                   side_effect=ssl.SSLCertVerificationError("untrusted certificate")):
            with self.assertRaises(urllib.error.URLError) as error:
                open_public_url(urllib.request.Request("https://public.example/"), timeout=3)
        self.assertIsInstance(error.exception.reason, ssl.SSLCertVerificationError)
        self.assertEqual(dns.call_count, 1)
        self.assertEqual(sock.connected, ("93.184.216.34", 443))
        self.assertTrue(sock.closed)

    def test_private_redirect_never_opens_destination_socket(self):
        sock = FakeSocket(b"HTTP/1.1 302 Found\r\nLocation: https://internal.example/\r\n"
                          b"Content-Length: 0\r\n\r\n")
        with patch("socket.getaddrinfo", side_effect=[
            [address("93.184.216.34", 443)], [address("169.254.169.254")]
        ]), patch("socket.socket", return_value=sock) as factory:
            with self.assertRaises(PublicEndpointError):
                open_public_url(urllib.request.Request("https://public.example/"), timeout=3)
            self.assertEqual(factory.call_count, 1)

    def test_public_redirect_still_works(self):
        first = FakeSocket(b"HTTP/1.1 302 Found\r\nLocation: https://other.example/card\r\n"
                           b"Content-Length: 0\r\n\r\n")
        second = FakeSocket()
        with patch("socket.getaddrinfo", return_value=[address("93.184.216.34", 443)]) as dns, \
             patch("socket.socket", side_effect=[first, second]):
            with open_public_url(urllib.request.Request("https://public.example/"),
                                 timeout=3) as response:
                self.assertEqual(response.read(), b"ok")
                self.assertEqual(response.geturl(), "https://other.example/card")
        self.assertEqual([call.args[0] for call in dns.call_args_list],
                         ["public.example", "other.example"])

    def test_redirect_body_is_not_drained(self):
        class NoBodyRead(io.BytesIO):
            def read(self, *args):
                raise AssertionError("Unbounded redirect body read")

        first = FakeSocket()
        first.makefile = lambda *args: NoBodyRead(
            b"HTTP/1.1 302 Found\r\nLocation: https://other.example/\r\n"
            b"Content-Length: 999999999\r\n\r\n"
        )
        with patch("socket.getaddrinfo", return_value=[address("93.184.216.34", 443)]), \
             patch("socket.socket", side_effect=[first, FakeSocket()]):
            with open_public_url(urllib.request.Request("https://public.example/"),
                                 timeout=3) as response:
                self.assertEqual(response.read(), b"ok")

    def test_redirect_downgrade_rejected_and_cross_origin_credentials_removed(self):
        handler = _PublicRedirectHandler()
        req = urllib.request.Request("https://public.example/", headers={
            "Authorization": "synthetic", "Cookie": "synthetic", "Mcp-session-id": "synthetic",
        })
        with self.assertRaises(PublicEndpointError):
            handler.redirect_request(req, None, 302, "", {}, "http://public.example/")
        redirected = handler.redirect_request(req, None, 302, "", {}, "https://other.example/")
        for header in ("Authorization", "Cookie", "Mcp-session-id"):
            self.assertFalse(redirected.has_header(header))
        same_origin = handler.redirect_request(req, None, 302, "", {}, "https://public.example/a")
        self.assertTrue(same_origin.has_header("Mcp-session-id"))

    def test_invalid_urls_rejected_before_dns(self):
        for url in ("http://public.example/", "file:///etc/passwd", "https://user:pass@public.example/",
                    "https://public.example:0/", "https://public.example:65536/",
                    "https://[fe80::1%25en0]/"):
            with self.subTest(url=url), patch("socket.getaddrinfo") as dns:
                with self.assertRaises(PublicEndpointError):
                    open_public_url(urllib.request.Request(url), timeout=3)
                dns.assert_not_called()

    def test_protocol_default_transports_use_guarded_opener(self):
        from agora.domains.catalog.a2a import protocol as a2a
        from agora.domains.catalog.mcp import registry
        from agora.domains.catalog.mcp import protocol as mcp
        for module, call in (
            (a2a, lambda: a2a._default_get("http://public.example/", 3)),
            (registry, lambda: registry._default_head("https://public.example/", 3)),
            (registry, lambda: registry._default_get("https://public.example/", 3)),
            (mcp, lambda: mcp._default_post("https://public.example/", b"{}", {}, 3)),
        ):
            with self.subTest(module=module.__name__), \
                 patch.object(module, "open_public_url", side_effect=PublicEndpointError("blocked")):
                with self.assertRaises(PublicEndpointError):
                    call()

    def test_failed_socket_is_closed_before_next_public_address(self):
        first, second = Mock(), FakeSocket()
        first.connect.side_effect = OSError("unreachable")
        with patch("socket.getaddrinfo", return_value=[
            address("93.184.216.34"), address("1.1.1.1")
        ]), patch("socket.socket", side_effect=[first, second]):
            self.assertIs(_connect_public(("public.example", 80), 3), second)
        first.close.assert_called_once()
        self.assertEqual(second.connected, ("1.1.1.1", 80))


if __name__ == "__main__":
    unittest.main()

class CredentialHTTPTests(unittest.TestCase):
    def test_credentials_reject_plaintext_and_non_http_before_network(self):
        for url in ('http://public.example/token', 'file:///tmp/token',
                    'https://public.example/token#fragment'):
            with self.subTest(url=url), patch('socket.getaddrinfo') as dns:
                with self.assertRaises(PublicEndpointError):
                    open_public_url(urllib.request.Request(url), timeout=2, credentials=True)
                dns.assert_not_called()

    def test_credentials_never_follow_redirects(self):
        from agora.shared.public_http import _NoCredentialRedirectHandler
        request = urllib.request.Request('https://issuer.example/token', data=b'grant=client_credentials',
                                         headers={'Authorization': 'Basic synthetic'})
        for code in (301, 302, 303, 307, 308):
            for target in ('https://issuer.example/other', 'https://attacker.example/token',
                           'http://issuer.example/token'):
                with self.subTest(code=code, target=target):
                    stream = io.BytesIO(b'')
                    with self.assertRaises(PublicEndpointError):
                        _NoCredentialRedirectHandler().redirect_request(request, stream, code, '', {}, target)
                    self.assertTrue(stream.closed)

    def test_both_credential_transports_use_hardened_connection(self):
        from agora.domains.identity.dev_identity_cognito import _post
        from agora.domains.playground.invoke_service import _default_http_post
        response = Mock()
        response.status = 200
        response.read.return_value = b'{}'
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        for caller, target in ((_post, 'agora.domains.identity.dev_identity_cognito.open_public_url'),
                               (_default_http_post, 'agora.shared.public_http.open_public_url')):
            with self.subTest(caller=caller.__name__), patch(target, return_value=response) as transport:
                self.assertEqual(caller('https://issuer.example/token', headers={}, data=b''), (200, b'{}'))
                self.assertTrue(transport.call_args.kwargs['credentials'])

    def test_credential_response_read_has_a_hard_size_limit(self):
        from agora.shared.public_http import read_response_body
        stream = io.BytesIO(b'12345')
        self.assertEqual(read_response_body(stream, limit=5), b'12345')
        stream = io.BytesIO(b'123456')
        with self.assertRaises(PublicEndpointError):
            read_response_body(stream, limit=5)
