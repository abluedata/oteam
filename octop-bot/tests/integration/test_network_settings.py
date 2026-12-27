"""Server-scoped outbound policy. Every test uses local helpers only."""

import asyncio
import os
from pathlib import Path

import httpx
import pytest

from octop.infra.bot_groups.ai_team_domain.external_stage_policy import build_safe_stage_env
from tests.support.auth import create_user

URL = "/api/settings/network"
PROXY = "http://127.0.0.1:7890"


async def test_network_admin_and_local_bypass(env, monkeypatch):
    client, server, admin = env
    user = await create_user(client, admin, username="guest-network")
    for method, path in (("GET", URL), ("PUT", URL), ("POST", URL + "/test")):
        r = await client.request(method, path, headers=user, json={"mode": "direct"})
        assert r.status_code == 403, r.text
    monkeypatch.setattr(
        "octop.infra.utils.network_policy.system_proxies",
        lambda: {"https": PROXY, "no": "internal.test"},
    )
    current = await client.get(URL, headers=admin)
    assert current.status_code == 200, current.text
    assert current.json()["mode"] == "system" and current.json()["effective_proxy"] == PROXY
    child = build_safe_stage_env({})
    assert child["https_proxy"] == child["HTTPS_PROXY"] == PROXY
    assert {"127.0.0.1", "localhost", "::1", "internal.test"} <= set(child["NO_PROXY"].split(","))
    for mode, proxy in [("manual", "socks5://127.0.0.1:7654"), ("manual", PROXY), ("direct", "")]:
        r = await client.put(URL, headers=admin, json={"mode": mode, "proxy": proxy})
        assert r.status_code == 200, r.text
        assert (await client.get(URL, headers=admin)).json()["effective_proxy"] == proxy
        child = build_safe_stage_env(
            {"HTTP_PROXY": "http://stale:111", "https_proxy": "http://stale:222"}
        )
        assert child.get("https_proxy", "") == child.get("HTTP_PROXY", "") == proxy
        async with httpx.AsyncClient() as model:
            for host in ["localhost", "127.0.0.1", "[::1]"]:
                assert model._transport_for_url(httpx.URL(f"http://{host}/mcp")) is model._transport
            remote = model._transport_for_url(httpx.URL("https://models.example.org/v1"))
            assert (remote is model._transport) == (mode == "direct")
    assert server.services.settings_repo.get("network.outbound")


async def test_network_rejects_credentials_and_bad_ca(env):
    client, _, admin = env
    for proxy in [
        "",
        "file:///etc",
        "http://user:secret@localhost:1234",
        "http://localhost:80/abc",
        "http://localhost:80?token=secret",
        "http://localhost:65536",
        "socks4://host:1080",
    ]:
        r = await client.put(URL, headers=admin, json={"mode": "manual", "proxy": proxy})
        assert r.status_code in (400, 422), r.text
        assert "secret" not in r.text
    r = await client.put(
        URL, headers=admin, json={"mode": "system", "ca_pem": "-----BEGIN PRIVATE KEY-----\nsecret"}
    )
    assert r.status_code in (400, 422) and "secret" not in r.text
    assert (await client.get(URL, headers=admin)).json()["mode"] == "system"


async def test_network_draft_connect_without_saving_or_contacting_outside(env, monkeypatch):
    import socket

    real = asyncio.get_running_loop().getaddrinfo

    async def resolve(host, port, **kwargs):
        if host == "api.github.com":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("198.18.0.10", 443))]
        return await real(host, port, **kwargs)

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)
    client, _, admin = env
    hits = []

    async def tunnel(reader, writer):
        hits.append(await reader.readuntil(b"\r\n\r\n"))
        writer.write(b"HTTP/1.1 502 Test only\r\nContent-Length: 0\r\n\r\n")
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    async with await asyncio.start_server(tunnel, "127.0.0.1", 0) as local:
        addr = f"http://127.0.0.1:{local.sockets[0].getsockname()[1]}"
        draft = {"mode": "manual", "proxy": addr}
        r = await client.post(
            URL + "/test", headers=admin, json={**draft, "url": "https://other.invalid"}
        )
        assert r.status_code in (400, 422) and hits == []
        r = await client.post(URL + "/test", headers=admin, json=draft)
        assert r.status_code == 200 and r.json()["error"] == "proxy", r.text
        assert len(hits) == 1 and hits[0].startswith(b"CONNECT api.github.com:443 ")
        assert b"Authorization" not in hits[0] and b"Cookie" not in hits[0]
    assert (await client.get(URL, headers=admin)).json()["mode"] == "system"


async def test_network_extra_ca_is_scoped_and_preserved(env):
    import certifi

    client, _, admin = env
    pem = Path(certifi.where()).read_text()
    pem = (
        "-----BEGIN CERTIFICATE-----"
        + pem.split("-----BEGIN CERTIFICATE-----", 1)[1].split("-----END CERTIFICATE-----", 1)[0]
        + "-----END CERTIFICATE-----\n"
    )
    previous = os.environ.get("SSL_CERT_FILE")
    r = await client.put(URL, headers=admin, json={"mode": "system", "ca_pem": pem})
    assert r.status_code == 200 and r.json()["has_ca"], r.text
    assert "BEGIN CERTIFICATE" not in r.text
    child = build_safe_stage_env({})
    assert pem in Path(child["NODE_EXTRA_CA_CERTS"]).read_text()
    assert os.environ["SSL_CERT_FILE"] == child["SSL_CERT_FILE"]
    assert (await client.put(URL, headers=admin, json={"mode": "direct"})).json()["has_ca"]
    assert not (await client.put(URL, headers=admin, json={"mode": "system", "ca_pem": ""})).json()[
        "has_ca"
    ]
    assert os.environ.get("SSL_CERT_FILE") == previous


async def _proxy_target(reader, writer, scheme):
    if scheme == "http":
        header = await reader.readuntil(b"\r\n\r\n")
        assert header.startswith(b"CONNECT ")
        return header.split(b" ")[1].decode()

    from ipaddress import ip_address

    greeting = await reader.readexactly(2)
    await reader.readexactly(greeting[1])
    writer.write(b"\x05\x00")
    await writer.drain()
    header = await reader.readexactly(4)
    assert header[:3] == b"\x05\x01\x00"
    if header[3] == 3:
        size = (await reader.readexactly(1))[0]
        host = (await reader.readexactly(size)).decode()
    else:
        assert header[3] == 1
        host = str(ip_address(await reader.readexactly(4)))
    port = int.from_bytes(await reader.readexactly(2), "big")
    return f"{host}:{port}"


@pytest.mark.parametrize("scheme", ["http", "socks5"])
async def test_github_public_lookup_uses_proxy_domain_only_for_trusted_api(
    env, monkeypatch, scheme
):
    from octop.infra.organization import public_research as research

    client, _, admin = env
    import socket

    calls = []
    dns = ["198.18.0.122"]
    real = asyncio.get_running_loop().getaddrinfo

    async def resolve(host, port, **kwargs):
        if host in ("api.github.com", "www.example.org"):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in dns]
        return await real(host, port, **kwargs)

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)

    async def tunnel(reader, writer):
        calls.append(await _proxy_target(reader, writer, scheme))
        if scheme == "http":
            writer.write(b"HTTP/1.1 502 Test only\r\nContent-Length: 0\r\n\r\n")
        else:
            writer.write(b"\x05\x01\x00\x01\x00\x00\x00\x00\x00\x00")
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    async with await asyncio.start_server(tunnel, "127.0.0.1", 0) as local:
        proxy = f"{scheme}://127.0.0.1:{local.sockets[0].getsockname()[1]}"
        r = await client.put(URL, headers=admin, json={"mode": "manual", "proxy": proxy})
        assert r.status_code == 200
        result = await research.public_research(repository="TencentCloud/Octop")
        assert calls == ["api.github.com:443"] and result.get("error") == "proxy_unavailable"
        assert await research.public_research(url="https://www.example.org") == {
            "error": "unsafe_target"
        }
        dns[:] = ["10.1.2.3", "198.18.0.122"]
        assert await research.public_research(repository="TencentCloud/Octop") == {
            "error": "github_dns_not_public"
        }
        assert calls == ["api.github.com:443"]


def _test_cert(tmp_path):
    import ssl
    from datetime import UTC, datetime, timedelta

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "OTeam fixture")])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.DNSName("api.github.com"), x509.DNSName("www.example.org")]
            ),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    pem = cert.public_bytes(serialization.Encoding.PEM)
    (tmp_path / "cert.pem").write_bytes(pem)
    (tmp_path / "key.pem").write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp_path / "cert.pem", tmp_path / "key.pem")
    return pem.decode(), context


@pytest.mark.parametrize("scheme", ["http", "socks5"])
async def test_proxy_tls_probe_and_research_roundtrip(env, tmp_path, monkeypatch, scheme):
    import socket
    import ssl

    from octop.infra import network
    from octop.infra.organization import public_research as research

    client, server, admin = env
    pem, context = _test_cert(tmp_path)
    calls, requests = [], []
    ips = {"api.github.com": "198.18.0.3", "www.example.org": "8.8.8.8"}
    real = asyncio.get_running_loop().getaddrinfo

    async def resolve(host, port, **kwargs):
        if host in ips:
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ips[host], 443))]
        return await real(host, port, **kwargs)

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)

    async def tunnel(reader, writer):
        try:
            calls.append(await _proxy_target(reader, writer, scheme))
            if scheme == "http":
                writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            else:
                writer.write(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
            await writer.drain()
            await writer.start_tls(context, ssl_handshake_timeout=3)
            req = await reader.readuntil(b"\r\n\r\n")
            requests.append(req)
            if b"Host: api.github.com" in req:
                mime, body = b"application/json", b'{"tag_name":"v9","body":"verified"}'
            else:
                mime, body = b"text/html", b"<p>public page</p>"
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: "
                + mime
                + b"\r\nContent-Length: "
                + str(len(body)).encode()
                + b"\r\n\r\n"
                + body
            )
            await writer.drain()
        except (ConnectionError, ssl.SSLError, asyncio.IncompleteReadError):
            pass  # The final draft intentionally rejects the fixture certificate.
        finally:
            writer.close()

    async with await asyncio.start_server(tunnel, "127.0.0.1", 0) as local:
        proxy = f"{scheme}://127.0.0.1:{local.sockets[0].getsockname()[1]}"
        draft = {"mode": "manual", "proxy": proxy, "ca_pem": pem}
        r = await client.post(URL + "/test", headers=admin, json=draft)
        assert r.json()["ok"], r.text
        assert not (await client.get(URL, headers=admin)).json()["has_ca"]
        assert (await client.put(URL, headers=admin, json=draft)).json()["has_ca"]
        network.release(server.services)
        network.configure(server.services)
        assert build_safe_stage_env({})["HTTPS_PROXY"] == proxy
        release = await research.public_research(repository="TencentCloud/Octop")
        assert release.get("version") == "v9" and release["summary"] == "verified", release
        page = await research.public_research(url="https://www.example.org/news")
        assert page.get("summary") == "public page", page
        r = await client.post(URL + "/test", headers=admin, json={**draft, "ca_pem": ""})
        assert r.json()["error"] == "tls", r.text
        assert (await client.get(URL, headers=admin)).json()["has_ca"]
        assert calls == ["api.github.com:443"] * 2 + ["8.8.8.8:443", "api.github.com:443"]
        assert requests[1].startswith(b"GET /repos/TencentCloud/Octop/releases/latest ")
        assert b"Host: www.example.org" in requests[2]
        assert all(b"Authorization:" not in req and b"Cookie:" not in req for req in requests)


def test_system_switch_refreshes_native_route_preserves_exclusions(monkeypatch):
    import urllib.request

    from octop.infra.utils import network_policy as net

    current = {"socks": "http://127.0.0.1:1080"}
    monkeypatch.setattr(urllib.request, "getproxies_macosx_sysconf", lambda: current, raising=False)
    monkeypatch.setattr(
        urllib.request,
        "_get_proxy_settings",
        lambda: {"exceptions": ("*.lan", "10.*", "192.168.*")},
        raising=False,
    )
    monkeypatch.setattr(
        urllib.request,
        "getproxies_environment",
        lambda: {"https": "http://stale:123", "no": "internal.test"},
    )
    system = net.NetworkPolicy()
    monkeypatch.setattr(net, "active", system)
    assert net.https_proxy(system, "api.github.com") == "socks5://127.0.0.1:1080"
    assert net.https_proxy(system, "office.lan") == ""
    child = net.child_network({})
    assert child["ALL_PROXY"] == "socks5://127.0.0.1:1080"
    assert "10.0.0.0/8" in child["no_proxy"]
    current.update(https=PROXY, http=PROXY)
    assert net.https_proxy(system, "api.github.com") == PROXY
    assert not net.https_proxy(system, "internal.test")
    with httpx.Client() as model:
        for host in ["10.0.0.8", "192.168.1.4", "file.lan", "internal.test"]:
            assert model._transport_for_url(httpx.URL(f"https://{host}/")) is model._transport
    assert net.display_proxy("http://alice:secret@server.test:8080") == "http://server.test:8080"


def test_proxy_exclusions_and_local_model_environment(monkeypatch, tmp_path):
    from octop.infra.agents.settings.laya_runtime import child_env
    from octop.infra.utils import network_policy as net

    monkeypatch.setenv("HTTPS_PROXY", "http://stale:123")
    monkeypatch.setattr(net, "system_proxies", lambda: {"https": PROXY, "no": "*,.internal"})
    assert not net.https_proxy(net.NetworkPolicy(), "api.github.com")
    monkeypatch.setattr(net, "active", net.NetworkPolicy("manual", PROXY))
    assert child_env(tmp_path)["HTTPS_PROXY"] == PROXY
    monkeypatch.setattr(net, "active", net.NetworkPolicy("direct"))
    assert "HTTPS_PROXY" not in child_env(tmp_path)
    assert child_env(tmp_path)["NO_PROXY"] == "*"


async def test_history_failure_releases_network_policy(tmp_octop_home, monkeypatch):
    from octop.infra.utils import network_policy
    from tests.support.app import octop_client

    def fail_migration(*args):
        assert network_policy.active is not None
        raise ValueError("test migration failed")

    monkeypatch.setattr("octop.infra.history.retire_v2.migrate_history_v2", fail_migration)
    with pytest.raises(ValueError, match="test migration failed"):
        async with octop_client(tmp_octop_home):
            pytest.fail("boot must stop after the failed migration")
    assert network_policy.active is None


async def test_service_replacement_keeps_network_cleanup(tmp_octop_home):
    from dataclasses import replace

    from octop.infra.utils import network_policy
    from tests.support.app import octop_client

    async with octop_client(tmp_octop_home) as (_, server):
        assert network_policy.active is not None
        server.services = replace(server.services)
    assert network_policy.active is None
