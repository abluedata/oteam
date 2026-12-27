"""Admin-managed outbound network settings. Draft checks never change live routes."""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import ssl
import tempfile
import threading
import time
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

import certifi
import httpx
from cryptography import x509
from pydantic import BaseModel, ConfigDict, Field

from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils import network_policy as net
from octop.infra.utils.paths import PathLayout

_KEY = "network.outbound"
_LOCK = threading.Lock()
_original_ca: str | None = None
# A server keeps its PathLayout instance across database rebinds and config updates.
_owner: PathLayout | None = None
_HOST = "api.github.com"
_CERT = re.compile(r"-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----")


class NetworkDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: net.Mode
    proxy: str = Field(default="", max_length=512)
    # Omitted keeps the existing bundle. An empty string explicitly removes it.
    ca_pem: str | None = Field(default=None, max_length=131072)


class NetworkView(BaseModel):
    mode: net.Mode
    proxy: str
    effective_proxy: str
    has_ca: bool
    ca_fingerprint: str


class NetworkTest(BaseModel):
    ok: bool
    error: Literal["", "proxy", "tls", "timeout", "dns", "unavailable"]
    elapsed_ms: int
    effective_proxy: str


def _invalid(field: str) -> OctopError:
    return OctopError(ErrorCode.APP_CONFIG_INVALID, field, details={"detail": field})


def _proxy(value: str) -> str:
    try:
        parts = urlsplit(value)
        if (
            not value.isascii()
            or any(c.isspace() or not c.isprintable() for c in value)
            or parts.scheme not in {"http", "socks5"}
            or not parts.hostname
            or not parts.port
            or parts.path not in ("", "/")
            or any(c in value for c in ("@", "?", "#", "\\", "%"))
            or not re.fullmatch(r"[a-zA-Z0-9.:-]+", parts.hostname)
        ):
            raise ValueError
        httpx.Proxy(value)
    except (ValueError, httpx.InvalidURL) as exc:
        raise _invalid("proxy") from exc
    return net.display_proxy(value)


def _certificates(pem: str) -> str:
    if not pem:
        return ""
    try:
        if not pem.isascii() or _CERT.sub("", pem).strip():
            raise ValueError
        for cert in x509.load_pem_x509_certificates(pem.encode("ascii")):
            if not cert.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
                raise ValueError
        ssl.create_default_context(cadata=pem)
    except (ValueError, x509.ExtensionNotFound, ssl.SSLError) as exc:
        raise _invalid("ca_pem") from exc
    return pem.strip() + "\n"


def _settings(services: SharedServices, draft: NetworkDraft | None = None) -> NetworkDraft:
    row = services.settings_repo.get(_KEY)
    old = NetworkDraft.model_validate_json(row) if row else NetworkDraft(mode="system")
    chosen = draft or old
    pem = chosen.ca_pem if chosen.ca_pem is not None else old.ca_pem
    return NetworkDraft(
        mode=chosen.mode,
        proxy=_proxy(chosen.proxy) if chosen.mode == "manual" else "",
        ca_pem=_certificates(pem or ""),
    )


def _bundle(services: SharedServices, pem: str) -> str:
    if not pem:
        return ""
    # Add the CA to the default trust roots without changing OS trust or the source bundle.
    base = _original_ca or certifi.where()
    data = Path(base).read_bytes() + b"\n" + pem.encode("ascii")
    folder = services.paths.root / "network"
    folder.mkdir(mode=0o700, exist_ok=True)
    path = folder / (hashlib.sha256(data).hexdigest() + ".pem")
    if not path.is_file() or path.read_bytes() != data:
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
            tmp.write(data)
        os.replace(tmp.name, path)
    return str(path)


def _restore_ca() -> None:
    if net.active and net.active.ca_bundle:
        if _original_ca is None:
            os.environ.pop("SSL_CERT_FILE", None)
        else:
            os.environ["SSL_CERT_FILE"] = _original_ca


def configure(services: SharedServices, draft: NetworkDraft | None = None) -> None:
    """Install on boot or save. Environment changes are confined to this server process."""
    global _owner, _original_ca
    with _LOCK:
        settings = _settings(services, draft)
        if not net.active or not net.active.ca_bundle:
            _original_ca = os.environ.get("SSL_CERT_FILE")
        bundle = _bundle(services, settings.ca_pem or "")
        if draft is not None:
            services.settings_repo.set(_KEY, settings.model_dump_json())
        _restore_ca()
        if bundle:
            os.environ["SSL_CERT_FILE"] = bundle
        net.active = net.NetworkPolicy(settings.mode, settings.proxy, bundle)
        _owner = services.paths


def release(services: SharedServices) -> None:
    global _owner
    with _LOCK:
        if services.paths is _owner:
            _restore_ca()
            net.active = None
            _owner = None


def view(services: SharedServices) -> NetworkView:
    s = _settings(services)
    proxy = net.https_proxy(net.NetworkPolicy(s.mode, s.proxy), _HOST)
    return NetworkView(
        mode=s.mode,
        proxy=s.proxy,
        effective_proxy=net.display_proxy(proxy),
        has_ca=bool(s.ca_pem),
        ca_fingerprint=hashlib.sha256(s.ca_pem.encode()).hexdigest()[:12] if s.ca_pem else "",
    )


def _draft(services: SharedServices, draft: NetworkDraft) -> tuple[str, ssl.SSLContext]:
    settings = _settings(services, draft)
    proxy = net.https_proxy(net.NetworkPolicy(settings.mode, settings.proxy), _HOST)
    ctx = ssl.create_default_context(cafile=_original_ca or certifi.where())
    if settings.ca_pem:
        ctx.load_verify_locations(cadata=settings.ca_pem)
    return proxy, ctx


async def probe(services: SharedServices, draft: NetworkDraft) -> NetworkTest:
    proxy, ctx = await asyncio.to_thread(_draft, services, draft)
    started = time.monotonic()
    error: Literal["", "proxy", "tls", "timeout", "dns", "unavailable"] = ""
    try:
        async with asyncio.timeout(10):
            from octop.infra.organization.public_research import research_transport

            transport = await research_transport(
                httpx.URL("https://api.github.com/"), proxy=proxy, github=True, verify=ctx
            )
            async with (
                httpx.AsyncClient(
                    transport=transport, trust_env=False, timeout=7, follow_redirects=False
                ) as client,
                client.stream(
                    "GET",
                    "https://api.github.com/",
                    headers={"Accept": "application/vnd.github+json"},
                ) as response,
            ):
                if response.status_code != 200 or not response.headers.get(
                    "content-type", ""
                ).startswith("application/json"):
                    error = "unavailable"
    except (TimeoutError, httpx.TimeoutException):
        error = "timeout"
    except httpx.ProxyError:
        error = "proxy"
    except (httpx.HTTPError, OSError, ValueError) as exc:
        if (
            isinstance(exc, ssl.SSLError)
            or isinstance(exc.__cause__, ssl.SSLError)
            or "CERTIFICATE_VERIFY_FAILED" in str(exc)
        ):
            error = "tls"
        elif str(exc) == "github_dns_not_public":
            error = "dns"
        else:
            error = "proxy" if proxy else "unavailable"
    return NetworkTest(
        ok=not error,
        error=error,
        elapsed_ms=int((time.monotonic() - started) * 1000),
        effective_proxy=net.display_proxy(proxy),
    )
