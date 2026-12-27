"""All DNS and transport calls here are local fakes; never contact a public site."""

from __future__ import annotations

import asyncio
import socket

import httpx
import pytest

from octop.infra.organization import public_research as research

REPO = "TencentCloud/Octop"
API = f"https://api.github.com/repos/{REPO}"
SITE = "https://www.example.org"
SHA = "b" * 40


class Web:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.answers: list[httpx.Response | Exception] = []
        self.dns: list[list[str]] = []
        self.lookups: list[str] = []
        self.pins: list[tuple[str, str]] = []

    async def resolve(self, host, port, **kwargs):
        assert port == 443
        self.lookups.append(host)
        ips = self.dns.pop(0) if self.dns else ["8.8.8.8"]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in ips]

    def transport(self, host: str, ip: str) -> httpx.MockTransport:
        self.pins.append((host, ip))
        return httpx.MockTransport(self.send)

    def send(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert request.method == "GET"
        assert request.url.raw_host.decode() == self.pins[-1][0]
        assert request.headers["accept-encoding"] == "identity"
        assert not {"authorization", "cookie", "proxy-authorization"} & set(request.headers)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def urls(self) -> list[str]:
        return [str(request.url) for request in self.requests]


@pytest.fixture
async def web(monkeypatch):
    fake = Web()
    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", fake.resolve)
    # An earlier server may have activated a proxy, which would skip our fake.
    monkeypatch.setattr(research.net, "active", None)
    monkeypatch.setattr(research, "PinnedIPTransport", fake.transport)
    monkeypatch.setenv("HTTPS_PROXY", "http://invalid.proxy:8080")
    monkeypatch.setenv("GITHUB_TOKEN", "should-never-be-used")
    return fake


@pytest.mark.parametrize("target", [REPO, "user-1/some_repo.py", SITE, SITE + ":443/新闻#top"])
async def test_syntax_check_does_not_resolve_or_fetch(web, target):
    assert research.validate_research_target(target)
    assert web.lookups == web.requests == []


@pytest.mark.parametrize(
    "target",
    [
        "",
        "find a release",
        "octop",
        "/etc/passwd",
        "../secrets",
        "a/..",
        "a/.",
        "org/repo/path",
        "org/repo?token=x",
        "owner%2Frepo",
        "repo\\key",
        "a/a b",
        "a/.git/",
        "http://example.org",
        "file:///home/me",
        "https://root:pass@example.org",
        "https://@example.org",
        SITE + ":8443/path",
        SITE + "?token=1",
        SITE + "\\@private",
        SITE + "/\nsecret",
        "https://intranet",
        "https://host.local",
        "https://localhost.",
        "https://host.localhost",
        "https://host.internal",
        "https://test.lan",
        "https://home.arpa",
        "https://host.corp",
        "https://host.intranet",
        "https://host.private",
        "https://host.svc",
        "https://host.example",
        "https://www.example.org:",
        "https://127.1",
        "https://0x7f000001",
        "https://127.0.0.1",
        "https://10.0.0.2",
        "https://169.254.169.254",
        "https://100.64.0.1",
        "https://[::1]",
        "https://[::ffff:127.0.0.1]",
        "https://[fe80::1%25eth0]",
        "https://224.0.0.1",
    ],
)
async def test_rejects_non_public_or_ambiguous_input_without_dns(web, target):
    assert not research.validate_research_target(target)
    args = {"url": target} if "://" in target else {"repository": target}
    result = await research.public_research(**args)
    assert result["error"] in {"invalid_target", "unsafe_target"}
    assert web.lookups == web.requests == []


async def test_exactly_one_typed_target_is_required(web):
    for args in [{}, {"repository": REPO, "url": SITE}, {"url": REPO}, {"repository": SITE}]:
        assert "error" in await research.public_research(**args)
    assert web.lookups == web.requests == []


async def test_release_uses_the_requested_repository_and_its_public_source(web):
    web.answers = [
        httpx.Response(
            200,
            json={
                "tag_name": "v1.2.3",
                "name": "Version 1.2.3",
                "published_at": "2026-01-02T03:04:05Z",
                "body": "Faster reports.\nFixed exports.",
                "html_url": "file:///not-a-source",
            },
        )
    ]
    result = await research.public_research(repository=REPO)
    assert result["kind"] == "release"
    assert result["version"] == "v1.2.3"
    assert result["title"] == "Version 1.2.3"
    assert result["summary"] == "Faster reports.\nFixed exports."
    assert result["published_at"] == "2026-01-02T03:04:05Z"
    assert result["url"] == f"https://github.com/{REPO}/releases/tag/v1.2.3"
    assert web.urls == [API + "/releases/latest"]


@pytest.mark.parametrize("tagged", [True, False])
async def test_fallback_has_commit_evidence_without_inventing_release_date(web, tagged):
    commit = {
        "sha": SHA,
        "commit": {"message": "Add reports", "committer": {"date": "2026-01-01T00:00:00Z"}},
    }
    tags = [{"name": "v2", "commit": {"sha": SHA, "url": "https://localhost/"}}] if tagged else []
    web.answers = [
        httpx.Response(404),
        httpx.Response(200, json=tags),
        httpx.Response(200, json=commit if tagged else [commit]),
    ]
    result = await research.public_research(repository=REPO)
    assert result["kind"] == ("tag" if tagged else "commit")
    assert result["version"] == ("v2" if tagged else SHA)
    assert result["published_at"] == ""
    assert result["committed_at"] == "2026-01-01T00:00:00Z"
    assert result["summary"] == "Add reports"
    assert result["url"] == f"https://github.com/{REPO}/" + (
        "tree/v2" if tagged else f"commit/{SHA}"
    )
    assert web.urls == [
        API + "/releases/latest",
        API + "/tags?per_page=1",
        API + (f"/commits/{SHA}" if tagged else "/commits?per_page=1"),
    ]


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (httpx.Response(403, headers={"x-ratelimit-remaining": "0"}), "rate_limited"),
        (httpx.Response(429), "rate_limited"),
        (httpx.Response(500), "unavailable"),
        (httpx.Response(200, text="<html>not json</html>"), "unsupported_content"),
        (httpx.Response(200, json=[]), "unsupported_content"),
        (httpx.Response(301, headers={"location": SITE}), "unsafe_target"),
        (httpx.ReadTimeout("sensitive"), "timeout"),
        (httpx.ConnectError("sensitive"), "unavailable"),
    ],
)
async def test_no_fallback_on_unrelated_errors_or_redirects(web, response, code):
    web.answers = [response]
    assert await research.public_research(repository=REPO) == {"error": code}
    assert web.urls == [API + "/releases/latest"]


async def test_missing_repo_returns_not_found(web):
    web.answers = [httpx.Response(404), httpx.Response(404)]
    assert await research.public_research(repository=REPO) == {"error": "not_found"}


async def test_tag_metadata_cannot_supply_a_different_request_target(web):
    web.answers = [
        httpx.Response(404),
        httpx.Response(200, json=[{"name": "tag", "commit": {"sha": "../../other"}}]),
    ]
    assert await research.public_research(repository=REPO) == {"error": "unsupported_content"}
    assert len(web.requests) == 2


async def test_redirects_are_bounded(web):
    web.answers = [httpx.Response(302, headers={"location": "/again"}) for _ in range(4)]
    assert await research.public_research(url=SITE) == {"error": "unsafe_target"}
    assert len(web.requests) == 4


async def test_timeout_includes_dns(web, monkeypatch):
    async def stalled_dns(*args, **kwargs):
        await asyncio.sleep(1)
        pytest.fail("DNS was not bounded")

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", stalled_dns)
    monkeypatch.setattr(research, "_TOTAL_TIMEOUT", 0.01)
    assert await research.public_research(url=SITE) == {"error": "timeout"}
    assert not web.requests


async def test_page_extracts_text_and_revalidates_redirects_without_cookies(web):
    web.answers = [
        httpx.Response(302, headers={"location": "/guide", "set-cookie": "never=forward"}),
        httpx.Response(301, headers={"location": "https://docs.example.org/guide"}),
        httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8"},
            text="""
          <html><head><title>Our &amp; their guide</title><style>hidden</style></head>
          <body><nav>menu</nav><p>读取 <b>文章</b>。</p><script>never()</script>
          <template>secret</template><p>More&nbsp;details</p></body></html>""",
        ),
    ]
    web.dns = [["8.8.8.8"], ["1.1.1.1"], ["8.8.4.4"]]
    result = await research.public_research(url=SITE + "/start#heading")
    assert result["kind"] == "page"
    assert result["url"] == "https://docs.example.org/guide"
    assert result["title"] == "Our & their guide"
    assert "文章" in result["summary"] and "More details" in result["summary"]
    assert all(word not in result["summary"] for word in ("hidden", "never", "secret", "menu"))
    assert web.urls == [SITE + "/start", SITE + "/guide", "https://docs.example.org/guide"]
    assert web.pins == [
        ("www.example.org", "8.8.8.8"),
        ("www.example.org", "1.1.1.1"),
        ("docs.example.org", "8.8.4.4"),
    ]


@pytest.mark.parametrize(
    "bad_ip", ["10.0.0.1", "100.64.0.1", "169.254.169.254", "::1", "ff02::1", "fd00::1"]
)
async def test_rejects_any_non_public_address_in_dns_even_after_same_host_redirect(web, bad_ip):
    web.dns = [["8.8.8.8"], ["8.8.8.8", bad_ip]]
    web.answers = [httpx.Response(302, headers={"location": "/other"})]
    assert await research.public_research(url=SITE) == {"error": "unsafe_target"}
    assert len(web.requests) == 1


@pytest.mark.parametrize(
    "location",
    [
        "//127.0.0.1",
        "http://example.org",
        "https://example.org:8080",
        "https://user:pass@example.org",
        "//host.internal",
        "/page?access_token=key",
    ],
)
async def test_unsafe_redirect_stops_before_second_request(web, location):
    web.answers = [httpx.Response(302, headers={"location": location})]
    assert await research.public_research(url=SITE) == {"error": "unsafe_target"}
    assert len(web.requests) == 1


async def test_limits_bytes_even_without_content_length(web):
    class Chunks(httpx.AsyncByteStream):
        async def __aiter__(self):
            for _ in range(40):
                yield b"x" * 65536
            pytest.fail("should have stopped reading")

    web.answers = [httpx.Response(200, headers={"content-type": "text/plain"}, stream=Chunks())]
    assert await research.public_research(url=SITE) == {"error": "response_too_large"}


@pytest.mark.parametrize(
    ("headers", "code"),
    [
        ({"content-type": "text/html", "content-length": "100000000"}, "response_too_large"),
        ({"content-type": "application/octet-stream"}, "unsupported_content"),
        ({"content-type": "text/plain", "content-encoding": "gzip"}, "unsupported_content"),
    ],
)
async def test_rejects_large_or_unsupported_responses_before_reading(web, headers, code):
    web.answers = [httpx.Response(200, headers=headers)]
    assert await research.public_research(url=SITE) == {"error": code}


async def test_plain_text_has_a_bounded_preview(web):
    web.answers = [httpx.Response(200, text="x" * 20000)]
    result = await research.public_research(url=SITE)
    assert result["summary"].startswith("xxxx")
    assert len(result["summary"]) <= 12000


@pytest.mark.parametrize("addresses", [["198.18.0.122"], ["8.8.8.8", "10.0.0.1"], ["::1"]])
async def test_github_non_public_dns_has_specific_error_and_never_connects(web, addresses):
    web.dns = [addresses]
    assert await research.public_research(repository=REPO) == {"error": "github_dns_not_public"}
    assert web.lookups == ["api.github.com"]
    assert web.requests == web.pins == []
