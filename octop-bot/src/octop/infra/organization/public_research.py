"""Bounded, anonymous GETs for approved public research targets.

Returned text is untrusted source material. This module does not authorize a turn,
run a browser, follow page links, or use the owner's GitHub account.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import socket
import ssl
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlsplit

import httpx

from octop.infra.utils import network_policy as net
from octop.infra.utils.ssrf_guard import (
    PinnedIPTransport,
    is_private_or_local_host,
    validate_https_url,
)

_MAX_BYTES = 1024 * 1024
_MAX_TEXT = 10000
_MAX_REDIRECTS = 3
_TOTAL_TIMEOUT = 18.0
_PAGE_TYPES = {"text/html", "application/xhtml+xml", "text/plain", "text/markdown"}
_PRIVATE_SUFFIXES = (
    ".lan",
    ".corp",
    ".home",
    ".intranet",
    ".private",
    ".svc",
    ".example",
    ".arpa",
    ".onion",
    ".test",
    ".invalid",
    ".localdomain",
)


class _Error(ValueError):
    """Only stable codes are exposed to the expert."""


def _repository(value: str) -> bool:
    owner, _, repo = value.partition("/")
    return (
        value.isascii()
        and 0 < len(owner) <= 39
        and not owner.startswith("-")
        and not owner.endswith("-")
        and "--" not in owner
        and all(c.isalnum() or c == "-" for c in owner)
        and 0 < len(repo) <= 100
        and repo not in {".", ".."}
        and all(c.isalnum() or c in "._-" for c in repo)
    )


def _public_ip(value: str) -> bool:
    address = ipaddress.ip_address(value)
    if not address.is_global or address.is_multicast or address.is_reserved:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        return not (
            address.is_site_local or address.sixtofour or address.teredo or address.ipv4_mapped
        )
    return True


def _url(value: str, *, github: bool = False) -> httpx.URL:
    """Check the actual HTTP client authority before resolving it. No DNS here."""
    try:
        if not value.startswith("https://") or len(value) > 2048 or "\\" in value:
            raise _Error("unsafe_target")
        if any(c.isspace() or not c.isprintable() for c in value):
            raise _Error("unsafe_target")
        parts = urlsplit(value)
        if (
            "@" in parts.netloc
            or "%" in parts.netloc
            or parts.netloc.endswith(":")
            or parts.port not in (None, 443)
        ):
            raise _Error("unsafe_target")
        # Query parameters can carry bearer credentials. Only send our own pagination.
        if parts.query and not (github and parts.query == "per_page=1"):
            raise _Error("unsafe_target")
        target = httpx.URL(value).copy_with(fragment=None)
        host = target.raw_host.decode("ascii")
        validate_https_url(str(target))
        if target.userinfo or target.port not in (None, 443) or is_private_or_local_host(host):
            raise _Error("unsafe_target")
        try:
            public = _public_ip(host)
        except ValueError:
            labels = host.split(".")
            public = (
                len(labels) > 1
                and len(host) <= 253
                and labels[-1].isalpha()
                and not host.endswith(_PRIVATE_SUFFIXES)
                and all(
                    0 < len(label) <= 63
                    and label[0].isalnum()
                    and label[-1].isalnum()
                    and all(char.isalnum() or char == "-" for char in label)
                    for label in labels
                )
            )
        if not public:
            raise _Error("unsafe_target")
        return target
    except (ValueError, httpx.InvalidURL) as exc:
        raise _Error("unsafe_target") from exc


def validate_research_target(target: str) -> bool:
    """Accept a bare GitHub owner/repo or public HTTPS URL, without network I/O."""
    if not isinstance(target, str):
        return False
    if _repository(target):
        return True
    try:
        _url(target)
    except _Error:
        return False
    return True


async def research_transport(
    target: httpx.URL, *, proxy: str, github: bool, verify: ssl.SSLContext | bool = True
) -> httpx.AsyncBaseTransport:
    # safe_request buffers the whole body. Use the guard's pinning transport directly
    # so the size limit also applies to chunked responses with no declared length.
    host = target.raw_host.decode("ascii")
    addresses = await asyncio.get_running_loop().getaddrinfo(
        host, 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP
    )
    if not addresses:
        raise _Error("unavailable")
    ips = [entry[4][0] for entry in addresses]
    # Only server-built requests to the fixed, non-redirecting GitHub API may
    # delegate DNS to the configured proxy. Never dial a synthetic address.
    api = (
        github
        and host == "api.github.com"
        and target.scheme == "https"
        and target.port in (None, 443)
    )
    synthetic = ipaddress.ip_network("198.18.0.0/15")
    if not all(_public_ip(ip) for ip in ips) and not (
        api and proxy and all(ipaddress.ip_address(ip) in synthetic for ip in ips)
    ):
        raise _Error("github_dns_not_public" if host == "api.github.com" else "unsafe_target")
    if api and proxy:
        return await asyncio.to_thread(httpx.AsyncHTTPTransport, proxy=proxy, verify=verify)
    if proxy or verify is not True:
        return await asyncio.to_thread(PinnedIPTransport, host, ips[0], proxy=proxy, verify=verify)
    return await asyncio.to_thread(PinnedIPTransport, host, ips[0])


async def _read(response: httpx.Response, github: bool) -> tuple[str, bytes]:
    if response.status_code == 404:
        raise _Error("not_found")
    if response.status_code == 429 or (
        response.status_code == 403 and response.headers.get("x-ratelimit-remaining") == "0"
    ):
        raise _Error("rate_limited")
    if response.status_code != 200:
        raise _Error("unavailable")
    mime = response.headers.get("content-type", "").partition(";")[0].strip().lower()
    allowed = {"application/json", "application/vnd.github+json"} if github else _PAGE_TYPES
    if (
        mime not in allowed
        or response.headers.get("content-encoding", "identity").lower() != "identity"
    ):
        raise _Error("unsupported_content")
    if int(response.headers.get("content-length", "0")) > _MAX_BYTES:
        raise _Error("response_too_large")
    data = bytearray()
    async for chunk in response.aiter_bytes():
        if len(data) + len(chunk) > _MAX_BYTES:
            raise _Error("response_too_large")
        data.extend(chunk)
    return mime, bytes(data)


async def _fetch(value: str, *, github: bool = False) -> tuple[str, str, bytes]:
    headers = {
        "accept-encoding": "identity",
        "accept": "application/vnd.github+json"
        if github
        else "text/html, text/plain, text/markdown",
    }
    for hop in range(_MAX_REDIRECTS + 1):
        target = _url(value, github=github)
        # Recompute exclusions and validate each redirect without forwarding cookies.
        policy = net.active
        proxy = await asyncio.to_thread(net.https_proxy, policy, target.host) if policy else ""
        async with (
            httpx.AsyncClient(
                transport=await research_transport(target, proxy=proxy, github=github),
                trust_env=False,
                timeout=7,
                follow_redirects=False,
            ) as client,
            client.stream("GET", target, headers=headers) as response,
        ):
            if response.is_redirect:
                location = response.headers.get("location")
                if github or not location or hop == _MAX_REDIRECTS:
                    raise _Error("unsafe_target")
                value = urljoin(str(target), location)
                continue
            mime, body = await _read(response, github)
            return str(target), mime, body
    raise _Error("unsafe_target")


class _PageText(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.title: list[str] = []
        self.body: list[str] = []
        self.in_title = False
        self.hidden = 0

    _HIDDEN = {"script", "style", "noscript", "template", "svg", "iframe", "nav"}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self._HIDDEN:
            self.hidden += 1
        elif tag == "title" and not self.hidden:
            self.in_title = True
        elif tag in {"h1", "h2", "h3", "p", "div", "br", "li", "tr", "pre"} and not self.hidden:
            self.body.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in self._HIDDEN and self.hidden:
            self.hidden -= 1
        elif tag == "title" and not self.hidden:
            self.in_title = False

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            (self.title if self.in_title else self.body).append(data)


def _page(source: str, mime: str, body: bytes) -> dict[str, str]:
    text = body.decode("utf-8-sig", errors="replace")
    title = ""
    if mime in {"text/html", "application/xhtml+xml"}:
        parser = _PageText()
        try:
            parser.feed(text)
            parser.close()
        except AssertionError as exc:  # HTMLParser rejects malformed declarations this way.
            raise _Error("unsupported_content") from exc
        title = " ".join("".join(parser.title).split())
        lines = (" ".join(line.split()) for line in "".join(parser.body).splitlines())
        text = "\n".join(line for line in lines if line)
    if not text.strip():
        raise _Error("unsupported_content")
    return {
        "kind": "page",
        "url": source,
        "title": title[:240] or source,
        "summary": text.strip()[:_MAX_TEXT],
        "version": "",
        "published_at": "",
    }


async def _github_json(url: str, *, first: bool = False) -> dict[str, object]:
    _, _, raw = await _fetch(url, github=True)
    data = json.loads(raw)
    if first and isinstance(data, list) and not data:
        return {}
    if first:
        if not isinstance(data, list):
            raise _Error("unsupported_content")
        data = data[0]
    if not isinstance(data, dict) or not data:
        raise _Error("unsupported_content")
    return data


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _tag(value: object) -> str:
    name = _text(value)
    if not name or name in {".", ".."} or len(name) > 200:
        raise _Error("unsupported_content")
    return name


def _sha(value: object) -> str:
    sha = _text(value)
    if len(sha) != 40 or any(c not in "0123456789abcdef" for c in sha):
        raise _Error("unsupported_content")
    return sha


async def _github(repo: str) -> dict[str, str]:
    api = f"https://api.github.com/repos/{repo}"
    source = f"https://github.com/{repo}"
    try:
        release = await _github_json(f"{api}/releases/latest")
    except _Error as exc:
        if str(exc) != "not_found":
            raise
    else:
        version = _tag(release.get("tag_name"))
        title = _text(release.get("name"))[:240] or version
        return {
            "kind": "release",
            "version": version,
            "title": title,
            "url": f"{source}/releases/tag/{quote(version, safe='')}",
            "published_at": _text(release.get("published_at"))[:64],
            "summary": _text(release.get("body"))[:_MAX_TEXT] or title,
        }

    tag = await _github_json(f"{api}/tags?per_page=1", first=True)
    if tag:
        version = _tag(tag.get("name"))
        ref = tag.get("commit")
        sha = _sha(ref.get("sha") if isinstance(ref, dict) else None)
        item = await _github_json(f"{api}/commits/{sha}")
        if item.get("sha") != sha:
            raise _Error("unsupported_content")
        link = f"{source}/tree/{quote(version, safe='')}"
    else:
        item = await _github_json(f"{api}/commits?per_page=1", first=True)
        if not item:
            raise _Error("not_found")
        version = _sha(item.get("sha"))
        link = f"{source}/commit/{version}"
    commit = item.get("commit")
    if not isinstance(commit, dict):
        raise _Error("unsupported_content")
    committer = commit.get("committer")
    date = _text(committer.get("date")) if isinstance(committer, dict) else ""
    summary = _text(commit.get("message"))[:_MAX_TEXT]
    return {
        "kind": "tag" if tag else "commit",
        "url": link,
        "version": version,
        "title": version if tag or not summary else summary.splitlines()[0][:240],
        "summary": summary,
        "published_at": "",
        "committed_at": date[:64],
    }


async def public_research(*, repository: str = "", url: str = "") -> dict[str, str]:
    """Read one public page or the latest release, tag, or default-branch commit."""
    if not isinstance(repository, str) or not isinstance(url, str) or bool(repository) == bool(url):
        return {"error": "invalid_target"}
    try:
        async with asyncio.timeout(_TOTAL_TIMEOUT):
            if repository:
                if not _repository(repository):
                    return {"error": "invalid_target"}
                return await _github(repository)
            return await asyncio.to_thread(_page, *await _fetch(url))
    except _Error as exc:
        return {"error": str(exc)}
    except (TimeoutError, httpx.TimeoutException):
        return {"error": "timeout"}
    except httpx.ProxyError:
        return {"error": "proxy_unavailable"}
    except httpx.InvalidURL:
        return {"error": "unsafe_target"}
    except (OSError, httpx.HTTPError):
        return {"error": "unavailable"}
    except (ValueError, RecursionError):
        return {"error": "unsupported_content"}
