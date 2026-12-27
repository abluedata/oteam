"""Explicit, isolated phone trial. See docs/phone-trial.md before running."""

import asyncio
import os
import re
import secrets
import ssl
from contextlib import suppress
from datetime import UTC, datetime
from ipaddress import ip_address
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from tests.integration.test_control_browser import desktop_site
from tests.integration.test_remote_control_sync import LocalModel, wait_for_status
from tests.integration.test_remote_relay_site import ROOT, build
from tests.support.app import octop_client
from tests.support.auth import auth_header, bootstrap_admin

from octop.infra.db.pool import SqlitePool
from octop.infra.remote_access.devices import DeviceAccess
from octop.infra.remote_access.relay import desktop_link, loopback_relay, phone_address
from octop.infra.remote_access.relay_tls import relay_contexts
from octop.infra.utils.paths import PathLayout


def settings():
    if not all(os.getenv(k) for k in ("PHONE_IP", "PHONE_CERT", "PHONE_KEY")):
        pytest.fail("请显式设置 PHONE_IP、PHONE_CERT 和 PHONE_KEY。", pytrace=False)
    address = phone_address(os.environ["PHONE_IP"])
    smoke = os.getenv("PHONE_TRIAL_HEADLESS") == "1"
    if smoke and address != "127.0.0.1":
        pytest.fail("无界面自检仅允许 127.0.0.1。", pytrace=False)
    cert, key = Path(os.environ["PHONE_CERT"]), Path(os.environ["PHONE_KEY"])
    try:
        leaf = x509.load_pem_x509_certificate(cert.read_bytes())
        san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        if ip_address(address) not in san.get_values_for_type(x509.IPAddress):
            pytest.fail("证书的 IP SAN 必须包含 PHONE_IP。", pytrace=False)
        if not leaf.not_valid_before_utc <= datetime.now(UTC) <= leaf.not_valid_after_utc:
            pytest.fail("证书不在有效期内。", pytrace=False)
        # Reject encrypted keys before SSL can prompt for a passphrase.
        load_pem_private_key(key.read_bytes(), password=None)
        return address, cert, smoke, relay_contexts(cert, key)
    except (OSError, TypeError, ValueError, x509.ExtensionNotFound):
        pytest.fail("请检查证书链及配套的未加密 PEM 私钥。", pytrace=False)


async def prepare(client, home):
    password = "A1" + secrets.token_urlsafe(24)
    await bootstrap_admin(client, home, password=password)
    auth = await auth_header(client, password=password)
    client._octop_app.state.remote_runs.org.executor = LocalModel()
    preferences = await client.patch(
        "/api/preferences", headers=auth, json={"locale": "zh", "onboarding_completed": True}
    )
    preferences.raise_for_status()
    created = await client.post(
        "/api/organization/goals",
        headers=auth,
        json={
            "command_id": "phone-trial",
            "intent": {"goal": "采购计划撤回", "prototype_first": True},
        },
    )
    created.raise_for_status()
    run = created.json()
    waiting = await wait_for_status(client, auth, run, "waiting")
    assert waiting["pending"][0]["kind"] == "prototype"
    return run["target_id"], auth["Authorization"].removeprefix("Bearer ")


async def test_phone_trial(tmp_octop_home, tmp_path, monkeypatch, capfd):
    address, cert, smoke, (registration, outbound, gateway) = settings()
    from playwright.async_api import async_playwright, expect

    assert (ROOT / "src/octop/dashboard/index.html").is_file(), "请先构建 dashboard"
    # Startup can migrate the configured database before any account is created.
    # Isolate first, including any settings inherited by the bundle builder and Chrome.
    for name in tuple(os.environ):
        if name.startswith("OCTOP_"):
            monkeypatch.delenv(name)
    db_path = PathLayout(tmp_octop_home).db
    monkeypatch.setenv("OCTOP_HOME", str(tmp_octop_home))
    monkeypatch.setenv("OCTOP_DATABASE_DRIVER", "sqlite")
    monkeypatch.setenv("OCTOP_DATABASE_SQLITE_PATH", str(db_path))
    monkeypatch.setenv("OCTOP_PORTAL_ORIGIN", "")
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    assets = tmp_path / "mobile"
    assets.mkdir()
    await build(assets)
    async with octop_client(tmp_octop_home) as (client, server), async_playwright() as pw:
        assert isinstance(server.services.db, SqlitePool)
        assert server.services.db.path.resolve() == db_path.resolve()
        target, token = await prepare(client, tmp_octop_home)
        browser = await pw.chromium.launch(
            channel="chrome",
            headless=smoke,
            args=[
                "--disable-background-networking",
                "--no-proxy-server",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            ],
        )
        closed = asyncio.Event()
        browser.on("disconnected", lambda *_: closed.set())
        app = client._octop_app
        async with (
            browser,
            desktop_site(app) as origin,
            loopback_relay(registration, phone_bind=address) as route,
        ):
            deadline = asyncio.get_running_loop().time() + 900
            mobile = f"https://{address}:{route.phone_port}"
            monkeypatch.setenv("OCTOP_REMOTE_ORIGIN", mobile)
            async with desktop_link(
                route.registration_port,
                outbound,
                gateway,
                DeviceAccess(server.services.db),
                app.state.remote_runs,
                assets=assets,
            ):
                tls = ssl.create_default_context(cafile=str(cert))
                tls.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
                async with httpx.AsyncClient(base_url=mobile, verify=tls, trust_env=False) as phone:
                    assert (await phone.get("/phone")).status_code == 200
                    assert (await phone.get("/api/remote/devices")).status_code == 404
                storage = {
                    "origin": origin,
                    "localStorage": [{"name": "auth_token", "value": token}],
                }
                page = await browser.new_page(
                    locale="zh-CN",
                    viewport={"width": 1360, "height": 900},
                    storage_state={"cookies": [], "origins": [storage]},
                )
                page.on("close", lambda *_: closed.set())
                page.set_default_timeout(12000)
                await page.goto(origin + "/remote?target_id=" + target)
                await expect(page.get_by_role("button", name="确认原型")).to_be_enabled()
                await page.get_by_role("button", name="手机管理").click()
                await page.get_by_role("checkbox", name="仅共享指定项目").check()
                await expect(
                    page.get_by_role("checkbox", name=re.compile("采购计划撤回"))
                ).to_be_checked()
                with capfd.disabled():
                    status = "无界面自检完成" if smoke else "关闭体验页或 15 分钟后结束"
                    print(f"手机站点 {mobile}/phone ｜{status}。", flush=True)
                with suppress(TimeoutError):
                    await asyncio.wait_for(
                        closed.wait(), 1 if smoke else deadline - asyncio.get_running_loop().time()
                    )
