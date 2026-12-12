"""The isolated phone HTTPS site never mounts dashboard HTTP or admin WebSockets."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidHandshake

from octop.infra.remote_access.devices import DeviceAccess
from octop.infra.remote_access.relay import desktop_link, loopback_relay
from tests.integration.test_remote_access import REQUEST, URL, Runs, approve, invite, proof
from tests.integration.test_remote_relay import contexts

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "build_phone.mjs"
NODE_MODULES = ROOT / "dashboard" / "node_modules" / "vite"
BROWSER = os.environ.get("OTEAM_PHONE_BROWSER")
ASSETS = ("phone.js", "phone.css", "phone.webmanifest", "pwa-192.png", "pwa-512.png")


@asynccontextmanager
async def site(env, monkeypatch, tmp_path, assets, *, use_app=False):
    client, server, auth = env
    runs = client._octop_app.state.remote_runs if use_app else Runs()
    client._octop_app.state.remote_runs = runs
    devices = DeviceAccess(server.services.db)
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    relay_tls, outbound, gateway_tls, phone_tls = contexts(tmp_path)
    async with loopback_relay(relay_tls) as route:
        origin = f"https://127.0.0.1:{route.phone_port}"
        monkeypatch.setenv("OCTOP_REMOTE_ORIGIN", origin)
        async with desktop_link(
            route.registration_port, outbound, gateway_tls, devices, runs, assets=assets
        ):
            yield client, auth, origin, route.phone_url + URL + "/connect", phone_tls


class Browser:
    def __init__(self, ws):
        self.ws = ws

    async def receive_json(self):
        return json.loads(await asyncio.wait_for(self.ws.recv(), 5))

    async def sign(self, key, **payload):
        await self.ws.send(json.dumps({**payload, "signature": await proof(self, key)}))
        return await self.receive_json()


async def test_phone_https_static_only_and_two_devices_can_reconnect(env, monkeypatch, tmp_path):
    for name in ASSETS:
        (tmp_path / name).write_bytes(name.encode())
    (tmp_path / "data.txt").write_bytes(b"private")
    async with (
        asyncio.timeout(30),
        site(env, monkeypatch, tmp_path, tmp_path) as (desktop, auth, origin, endpoint, tls),
        httpx.AsyncClient(verify=tls, base_url=origin, trust_env=False) as client,
    ):
        response = await client.get("/phone")
        assert response.status_code == 200
        assert "/phone.js" in response.text and "/phone.css" in response.text
        assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
        for name in ASSETS:
            assert (await client.get("/" + name)).content == name.encode()
        for path in (
            "/",
            "/remote",
            "/api/auth/device/token",
            "/api/remote/devices",
            "/api/openapi.json",
            "/api/remote/targets",
            "/api/admin",
            "/data.txt",
            "/phone-site.key",
            "/%2e%2e/data.txt",
            "/sw.js",
        ):
            response = await client.get(path)
            assert response.status_code == 404 and b"private" not in response.content
        assert (await client.post("/api/remote/commands", json={})).status_code == 404
        with pytest.raises(InvalidHandshake):
            async with connect(endpoint + "?token=test", origin=origin, ssl=tls):
                pytest.fail("query credentials accepted")
        credentials = []
        for name in ("A", "B"):
            key = ec.generate_private_key(ec.SECP256R1())
            spki = key.public_key().public_bytes(
                serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
            )
            pairing = await invite(desktop, auth)
            assert pairing["phone_origin"] == origin
            async with connect(endpoint, origin=origin, ssl=tls) as ws:
                grant = await Browser(ws).sign(
                    key,
                    type="claim",
                    code=pairing["code"],
                    name=name,
                    public_key=base64.b64encode(spki).decode(),
                )
                await approve(desktop, auth, grant)
                credentials.append((key, grant["device_id"]))

        async def login(ws, slot):
            key, did = credentials[slot]
            result = await Browser(ws).sign(key, type="authenticate", device_id=did)
            assert result["type"] == "ready" and result["path"] == "relay"

        async with connect(endpoint, origin=origin, ssl=tls) as first:
            await login(first, 0)
            for _ in range(9):
                async with connect(endpoint, origin=origin, ssl=tls) as second:
                    await login(second, 1)
            await first.send(json.dumps({"type": "snapshot", **REQUEST}))
            assert (await Browser(first).receive_json())["snapshot"]["run_id"] == "R3"


@pytest.mark.skipif(not NODE_MODULES.exists(), reason="needs dashboard npm dependencies")
async def test_phone_only_bundle(tmp_path):
    await build(tmp_path)


async def build(tmp_path):
    assert SCRIPT.is_file()
    process = await asyncio.create_subprocess_exec("node", str(SCRIPT), str(tmp_path), cwd=ROOT)
    assert await process.wait() == 0
    assert {p.name for p in tmp_path.iterdir()} == set(ASSETS)
    js = (tmp_path / "phone.js").read_text()
    assert "请求配对" in js
    assert "/api/auth/device/token" not in js and "/api/remote/devices" not in js
    assert "serviceWorker.register" not in js


@pytest.mark.skipif(
    not BROWSER, reason="set OTEAM_PHONE_BROWSER=chrome for the isolated browser smoke"
)
async def test_real_browser_pair_reload_revoke(env, monkeypatch, tmp_path):
    from playwright.async_api import async_playwright, expect

    from tests.integration.test_remote_control_sync import LocalModel, wait_for_status

    assets = tmp_path / "mobile"
    assets.mkdir()
    await build(assets)
    async with (
        site(env, monkeypatch, tmp_path, assets, use_app=True) as (desktop, auth, origin, _, _),
        async_playwright() as pw,
    ):
        cert = x509.load_pem_x509_certificate((tmp_path / "phone-site.crt").read_bytes())
        spki = cert.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        pin = base64.b64encode(hashlib.sha256(spki).digest()).decode()
        browser = await pw.chromium.launch(
            channel=BROWSER,
            headless=True,
            args=[
                "--ignore-certificate-errors-spki-list=" + pin,
                "--disable-background-networking",
            ],
        )
        try:
            page = await browser.new_page(locale="zh-CN", viewport={"width": 390, "height": 844})

            async def capture(name):
                if evidence := os.environ.get("OTEAM_PHONE_EVIDENCE"):
                    await page.screenshot(path=Path(evidence) / f"{name}.png")

            urls = []
            page.on("request", lambda req: urls.append(req.url))
            model = LocalModel()
            desktop._octop_app.state.remote_runs.org.executor = model
            created = await desktop.post(
                "/api/organization/goals",
                headers=auth,
                json={
                    "command_id": "relay-goal",
                    "intent": {"goal": "采购计划撤回", "prototype_first": True},
                },
            )
            assert created.status_code == 200, created.text
            run = created.json()
            await wait_for_status(desktop, auth, run, "waiting")
            scope = {k: run[k] for k in ("target_type", "target_id")}
            pairing = await invite(desktop, auth, [scope])
            await page.goto(origin + "/phone#" + pairing["code"])
            await expect(page.get_by_label("邀请码")).to_have_value(pairing["code"])
            await page.get_by_label("设备名称").fill("Chromium")
            await page.get_by_role("button", name="请求配对").click()
            await expect(page.get_by_text("请在电脑上核对以下校验码并允许连接。")).to_be_visible()
            device = (await desktop.get(URL + "/devices", headers=auth)).json()["devices"][0]
            await expect(page.get_by_text(device["verification_code"])).to_be_visible()
            await approve(desktop, auth, device)
            await expect(page.get_by_text("通过中继连接")).to_be_visible(timeout=10000)
            await page.reload()
            await expect(page.get_by_text("通过中继连接")).to_be_visible()
            await expect(page.get_by_text("采购撤回方案", exact=True)).to_be_visible()
            await capture("01-waiting")
            await page.get_by_role("button", name="叫停").click()
            await wait_for_status(desktop, auth, run, "stopped")
            await expect(
                page.get_by_text("已停止。已完成的外部操作会保留，恢复前请核对追加要求。")
            ).to_be_visible()
            await capture("02-stopped")
            assert len(model.calls) == 1
            await desktop.delete(URL + "/devices/" + device["device_id"], headers=auth)
            await expect(page.get_by_text("设备授权已失效。请重新配对。")).to_be_visible()
            await capture("03-revoked")
            assert all(
                url.startswith(origin + "/") and "/api/" not in url and pairing["code"] not in url
                for url in urls
            )
        finally:
            await browser.close()


async def test_optional_entry_requires_explicit_home_and_enablement(tmp_path):
    import sys

    entry = ROOT / "scripts" / "run_phone_relay.py"
    assert entry.is_file()
    clean = {k: v for k, v in os.environ.items() if k not in ("OCTOP_HOME", "OCTOP_REMOTE_ACCESS")}
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        str(entry),
        "--assets",
        str(tmp_path),
        "--cert",
        str(tmp_path / "phone.crt"),
        "--key",
        str(tmp_path / "phone.key"),
        env=clean,
        cwd=ROOT,
        stderr=asyncio.subprocess.PIPE,
    )
    _, errors = await process.communicate()
    assert process.returncode == 2 and b"OCTOP_HOME" in errors


async def test_ephemeral_registration_tls_with_caller_supplied_phone_cert(tmp_path):
    import ssl

    from octop.infra.remote_access.relay_tls import relay_contexts
    from tests.integration.test_remote_relay import identity

    cert, key = identity(tmp_path, "phone")
    registration, outbound, gateway = relay_contexts(cert, key)
    assert registration.verify_mode == ssl.CERT_REQUIRED
    assert outbound.check_hostname and outbound.verify_mode == ssl.CERT_REQUIRED
    assert gateway.protocol == ssl.PROTOCOL_TLS_SERVER
    assert {p.name for p in tmp_path.iterdir()} == {cert.name, key.name}
    async with (
        loopback_relay(registration) as route,
        connect(route.registration_url, ssl=outbound) as ws,
    ):
        assert await ws.recv() == "ready"


@pytest.mark.skipif(
    not BROWSER, reason="opt in to the real local launcher smoke with OTEAM_PHONE_BROWSER"
)
async def test_launcher_separates_the_live_desktop_and_phone_ports(
    tmp_octop_home, tmp_path, unused_tcp_port_factory
):
    import ssl
    import sys

    from tests.integration.test_remote_relay import identity
    from tests.support.app import octop_client
    from tests.support.auth import bootstrap_admin

    entry = ROOT / "scripts" / "run_phone_relay.py"
    async with octop_client(tmp_octop_home) as (client, _):
        await bootstrap_admin(client, tmp_octop_home)
    desktop, phone = unused_tcp_port_factory(), unused_tcp_port_factory()
    assets = tmp_path / "site"
    assets.mkdir()
    for name in ASSETS:
        (assets / name).write_bytes(name.encode())
    cert, key = identity(tmp_path, "gateway")
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        str(entry),
        "--assets",
        str(assets),
        "--cert",
        str(cert),
        "--key",
        str(key),
        "--desktop-port",
        str(desktop),
        "--phone-port",
        str(phone),
        env=dict(
            os.environ,
            OCTOP_HOME=str(tmp_octop_home),
            OCTOP_REMOTE_ACCESS="1",
            OCTOP_PORTAL_ORIGIN="",
        ),
        cwd=ROOT,
        stderr=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL,
    )
    try:
        async with (
            asyncio.timeout(40),
            httpx.AsyncClient(
                verify=ssl.create_default_context(cafile=cert), trust_env=False
            ) as browser,
        ):
            while True:
                assert process.returncode is None
                try:
                    response = await browser.get(f"http://127.0.0.1:{desktop}/api/remote/devices")
                    break
                except httpx.ConnectError:
                    await asyncio.sleep(0.2)
            assert response.status_code == 401
            host = f"https://127.0.0.1:{phone}"
            assert (await browser.get(host + "/phone")).status_code == 200
            assert (await browser.get(host + "/api/remote/devices")).status_code == 404
            assert (await browser.get(host + "/api/auth/device/token")).status_code == 404
    finally:
        if process.returncode is None:
            process.terminate()
            try:
                await asyncio.wait_for(process.wait(), 10)
            except TimeoutError:
                process.kill()
                await process.wait()


async def test_registration_never_uses_a_configured_network_proxy(
    env, monkeypatch, tmp_path, unused_tcp_port
):
    for name in ASSETS:
        (tmp_path / name).write_text(name)
    for key in ("no_proxy", "NO_PROXY"):
        monkeypatch.setenv(key, "")
    for key in ("wss_proxy", "WSS_PROXY", "https_proxy", "HTTPS_PROXY"):
        monkeypatch.setenv(key, f"http://127.0.0.1:{unused_tcp_port}")
    async with (
        site(env, monkeypatch, tmp_path, tmp_path) as (_, _, origin, _, tls),
        httpx.AsyncClient(verify=tls, trust_env=False) as browser,
    ):
        assert (await browser.get(origin + "/phone")).status_code == 200


async def test_disconnect_during_dispatch_does_not_cancel_accepted_command(
    env, monkeypatch, tmp_path
):
    from tests.integration.test_remote_access import COMMAND, claim

    for name in ASSETS:
        (tmp_path / name).write_text(name)
    async with site(env, monkeypatch, tmp_path, tmp_path) as (desktop, auth, origin, endpoint, tls):
        key = ec.generate_private_key(ec.SECP256R1())
        grant = await claim(desktop, key, (await invite(desktop, auth))["code"])
        await approve(desktop, auth, grant)
        started, release, finished = asyncio.Event(), asyncio.Event(), asyncio.Event()
        runs = desktop._octop_app.state.remote_runs
        original = runs.command

        async def controlled(*args):
            started.set()
            try:
                await release.wait()
                return await original(*args)
            finally:
                finished.set()

        runs.command = controlled

        async def reconnect(ws):
            assert (await Browser(ws).sign(key, type="authenticate", device_id=grant["device_id"]))[
                "type"
            ] == "ready"

        async with connect(endpoint, origin=origin, ssl=tls) as ws:
            await reconnect(ws)
            await ws.send(json.dumps({**REQUEST, "type": "command", "command": COMMAND}))
            await asyncio.wait_for(started.wait(), 2)
            ws.transport.abort()
            await ws.wait_closed()
        await asyncio.sleep(0.15)
        release.set()
        await asyncio.wait_for(finished.wait(), 2)
        async with connect(endpoint, origin=origin, ssl=tls) as ws:
            await reconnect(ws)
            await ws.send(json.dumps({**REQUEST, "type": "lookup", "command_id": "C7"}))
            receipt = (await Browser(ws).receive_json())["receipt"]
            assert receipt and receipt["command_id"] == "C7"
            assert len(runs.commands) == 1
