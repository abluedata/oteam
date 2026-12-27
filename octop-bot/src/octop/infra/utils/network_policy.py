"""One host policy for newly created HTTP clients and managed subprocesses."""

from __future__ import annotations

import os
import urllib.request
from dataclasses import dataclass
from ipaddress import IPv4Network
from typing import Literal
from urllib.parse import urlsplit

type Mode = Literal["system", "manual", "direct"]
_LOCAL = ("localhost", "127.0.0.1", "::1")
_PROXY_KEYS = ("http", "https", "all")


@dataclass(frozen=True)
class NetworkPolicy:
    mode: Mode = "system"
    proxy: str = ""
    ca_bundle: str = ""


# Like the server's HTTP client factory, this setting belongs to the host process.
# A standalone library call has no trusted server setting for public research.
active: NetworkPolicy | None = None


def _exception(value: str) -> str:
    # macOS proxy tools often write 10.* or 192.168.* rather than CIDRs.
    if value.endswith(".*"):
        octets = value[:-2].split(".")
        if 1 <= len(octets) <= 3 and all(part.isdecimal() for part in octets):
            address = ".".join(octets + ["0"] * (4 - len(octets)))
            try:
                return str(IPv4Network((address, 8 * len(octets))))
            except ValueError:
                return ""
    if value == "*":
        return value
    host = value.removeprefix("*")
    return host if "*" not in host else ""


def system_proxies() -> dict[str, str]:
    # urllib.getproxies() prefers inherited environment variables, even NO_PROXY
    # alone. A GUI app may have inherited a previous proxy at startup.
    native = getattr(urllib.request, "getproxies_macosx_sysconf", None) or getattr(
        urllib.request, "getproxies_registry", None
    )
    if native is None:
        return urllib.request.getproxies()
    env = urllib.request.getproxies_environment()
    current = dict(native())
    if not any(current.get(k) for k in (*_PROXY_KEYS, "socks")):
        return env
    mac_settings = getattr(urllib.request, "_get_proxy_settings", None)
    exceptions = (mac_settings().get("exceptions") or ()) if mac_settings else ()
    bypass = [env.get("no", ""), current.get("no", ""), *map(_exception, exceptions)]
    current["no"] = ",".join(filter(None, bypass))
    return current


def proxy_map(policy: NetworkPolicy) -> dict[str, str]:
    if policy.mode == "direct":
        return {"no": "*"}
    if policy.mode == "manual":
        return {"http": policy.proxy, "https": policy.proxy, "all": policy.proxy}
    system = system_proxies()
    out = {key: system[key] for key in (*_PROXY_KEYS, "no") if system.get(key)}
    if system.get("socks") and not out.get("all") and not (out.get("http") and out.get("https")):
        # SystemConfiguration labels even a SOCKS-only proxy as http://.
        out["all"] = "socks5://" + system["socks"].split("://", 1)[-1]
    for name in _PROXY_KEYS:
        if name in out and "://" not in out[name]:
            out[name] = "http://" + out[name]
    return out


def https_proxy(policy: NetworkPolicy, host: str) -> str:
    proxies = proxy_map(policy)
    # Use the same bypass rules for a probe and the actual lookup, including exact
    # host, domain, and port-specific exclusions. Never let a draft read saved policy.
    bypass = proxies.get("no", "").replace(";", ",")
    if host in _LOCAL or any(item.strip() == "*" for item in bypass.split(",")):
        return ""
    if urllib.request.proxy_bypass_environment(host + ":443", {"no": bypass}):  # type: ignore[attr-defined]
        return ""
    return proxies.get("https") or proxies.get("all", "")


def display_proxy(proxy: str) -> str:
    """Do not return system credentials, paths, or query parameters to clients."""
    if not proxy:
        return ""
    try:
        parts = urlsplit(proxy)
        host = parts.hostname or ""
        if ":" in host:
            host = f"[{host}]"
        suffix = f":{parts.port}" if parts.port else ""
        return f"{parts.scheme}://{host}{suffix}"
    except ValueError:
        return "configured"


def child_network(env: dict[str, str] | None) -> dict[str, str] | None:
    policy = active
    if policy is None:
        return env
    child = dict(os.environ if env is None else env)
    routes = proxy_map(policy)
    bypass = [
        item.strip() for item in routes.get("no", "").replace(";", ",").split(",") if item.strip()
    ]
    routes["no"] = "*" if "*" in bypass else ",".join(dict.fromkeys([*bypass, *_LOCAL]))
    for name in (*_PROXY_KEYS, "no"):
        key = f"{name}_proxy"
        for k in (key, key.upper()):
            if routes.get(name) and (name == "no" or routes["no"] != "*"):
                child[k] = routes[name]
            else:
                child.pop(k, None)
    if policy.ca_bundle:
        for name in (
            "SSL_CERT_FILE",
            "NODE_EXTRA_CA_CERTS",
            "REQUESTS_CA_BUNDLE",
            "GIT_SSL_CAINFO",
        ):
            child[name] = policy.ca_bundle
    return child
