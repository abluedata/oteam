"""Unit tests for SSRF guard (infra/utils/ssrf_guard.py)."""

from __future__ import annotations

import pytest

from octop.infra.utils.ssrf_guard import (
    UnsafeOutboundUrl,
    host_allowed_for_issuer,
    is_private_or_local_host,
    issuer_base_domain,
    validate_https_url,
)


def test_issuer_base_domain() -> None:
    assert issuer_base_domain("https://mcp.notion.com") == "notion.com"


@pytest.mark.parametrize(
    ("host", "expected"),
    [
        ("localhost", True),
        ("127.0.0.1", True),
        ("::1", True),
        ("10.0.0.1", True),
        ("192.168.1.1", True),
        ("host.docker.internal", True),
        ("nas.local", True),
        ("mcp.example.com", False),
        ("8.8.8.8", False),
    ],
)
def test_is_private_or_local_host(host: str, expected: bool) -> None:
    assert is_private_or_local_host(host) is expected


@pytest.mark.parametrize(
    ("host", "issuer", "allowed"),
    [
        ("mcp.notion.com", "https://mcp.notion.com", True),
        ("api.notion.com", "https://mcp.notion.com", True),
        ("evil.com", "https://mcp.notion.com", False),
        ("notion.com.evil.com", "https://mcp.notion.com", False),
    ],
)
def test_host_allowed_for_issuer(host: str, issuer: str, allowed: bool) -> None:
    assert host_allowed_for_issuer(host, issuer) is allowed


@pytest.mark.parametrize(
    "url",
    [
        "http://mcp.notion.com/token",
        "https://127.0.0.1/token",
        "https://10.0.0.1/token",
        "https://localhost/token",
        "https://169.254.169.254/latest/meta-data",
    ],
)
def test_validate_https_url_rejects_unsafe_targets(url: str) -> None:
    with pytest.raises(UnsafeOutboundUrl):
        validate_https_url(url, field="token_endpoint")


def test_validate_https_url_accepts_public_host() -> None:
    assert (
        validate_https_url("https://mcp.notion.com/.well-known/oauth-authorization-server")
        == "https://mcp.notion.com/.well-known/oauth-authorization-server"
    )


@pytest.mark.parametrize("url", ["https://100.64.0.1", "https://100.127.255.254/"])
def test_safe_request_rejects_non_public_shared_addresses(url: str) -> None:
    with pytest.raises(UnsafeOutboundUrl):
        validate_https_url(url)


@pytest.mark.parametrize("mode", ["ok", "oversize", "compressed", "redirect"])
async def test_bounded_responses_are_streamed_and_never_follow_redirects(monkeypatch, mode):
    import httpx

    from octop.infra.utils import ssrf_guard

    class Body(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"abc"
            yield b"def"
            if mode == "oversize":
                yield b"g"
                pytest.fail("should have stopped consuming the response")

    seen = []

    def respond(request):
        seen.append(request)
        assert request.headers["accept-encoding"] == "identity"
        headers = {"content-encoding": "gzip"} if mode == "compressed" else {}
        if mode == "redirect":
            return httpx.Response(
                302, headers={"location": "https://example.com/new"}, stream=Body()
            )
        return httpx.Response(200, headers=headers, stream=Body())

    def transport(host, pin_ip):
        assert host == pin_ip == "93.184.216.34"
        return httpx.MockTransport(respond)

    monkeypatch.setattr(ssrf_guard, "PinnedIPTransport", transport)
    request = ssrf_guard.safe_request("GET", "https://93.184.216.34/contracts", max_bytes=6)
    if mode in ("oversize", "compressed"):
        with pytest.raises(UnsafeOutboundUrl):
            await request
    else:
        response = await request
        assert response.content == b"abcdef"
        assert response.status_code == (302 if mode == "redirect" else 200)
    assert len(seen) == 1
