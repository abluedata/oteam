"""The public phone service only accepts encrypted Oteam messages."""

import base64
import os

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec


def test_phone_keys_restricted_and_stable(tmp_path):
    from octop.infra.remote_access import cloud

    folder = tmp_path / "credentials"
    cloud.initialize(folder)
    first = cloud.load(folder)
    assert len(first.digest) == 64
    assert len(base64.b64decode(first.pin)) == 65
    with pytest.raises(FileExistsError):
        cloud.initialize(folder)
    assert cloud.load(folder).pin == first.pin
    if os.name != "nt":
        assert (folder / "host.json").stat().st_mode & 0o077 == 0
        (folder / "host.json").chmod(0o644)
        with pytest.raises(PermissionError):
            cloud.load(folder)


def test_envelopes_reject_replay_wrong_direction_and_wrong_connection(tmp_path):
    from octop.infra.remote_access import cloud

    cloud.initialize(tmp_path)
    host = cloud.load(tmp_path)
    phone = ec.generate_private_key(ec.SECP256R1())
    key = phone.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    salt = os.urandom(32)
    server = cloud.Cipher(host.private, key, salt)
    client = cloud.Cipher(phone, base64.b64decode(host.pin), salt, client=True)
    envelope = server.seal("会话信息")
    assert "会话" not in envelope
    assert client.open(envelope) == "会话信息"
    with pytest.raises(InvalidTag):
        client.open(envelope)
    with pytest.raises(InvalidTag):
        server.open(envelope)
    with pytest.raises(InvalidTag):
        cloud.Cipher(phone, base64.b64decode(host.pin), os.urandom(32), client=True).open(envelope)
    assert server.open(client.seal("ok")) == "ok"


async def test_desktop_opt_in_separates_installations_and_persists(env, monkeypatch):
    import asyncio

    from octop.infra.remote_access import cloud

    client, server, auth = env
    path = "/api/remote/cloud"
    assert (await client.get(path, headers=auth)).json() == {
        "available": False,
        "enabled": False,
        "online": False,
    }
    monkeypatch.setenv("OCTOP_DESKTOP_SHELL", "1")
    monkeypatch.delenv("OCTOP_REMOTE_ACCESS", raising=False)
    monkeypatch.delenv("OCTOP_REMOTE_ORIGIN", raising=False)

    async def fake_run(host, origin, devices, runs, online):
        online.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(cloud, "run", fake_run)
    assert (await client.post(path, json={"enabled": True})).status_code in (401, 403)
    for _ in range(2):
        r = await client.post(path, headers=auth, json={"enabled": True})
        assert r.status_code == 200
        await asyncio.sleep(0)
        assert (await client.get(path, headers=auth)).json()["online"]
        host = cloud.load(server.paths.root / "phone-host")
        if _ == 0:
            first = host.pin
        else:
            assert first == host.pin
        r = await client.post(path, headers=auth, json={"enabled": False})
        assert r.json() == {"available": True, "enabled": False, "online": False}
        assert not cloud.enabled()


async def test_desktop_link_needs_admin_and_stays_off_after_disable(env_admin_alice, monkeypatch):
    import asyncio

    from octop.infra.remote_access import cloud

    client, server, admin, member = env_admin_alice
    monkeypatch.setenv("OCTOP_DESKTOP_SHELL", "1")
    monkeypatch.delenv("OCTOP_REMOTE_ACCESS", raising=False)
    monkeypatch.delenv("OCTOP_REMOTE_ORIGIN", raising=False)
    path = "/api/remote/cloud"
    link = client._octop_app.state.phone_host

    async def fake_run(host, origin, devices, runs, online):
        online.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(cloud, "run", fake_run)
    await link.enable(restore=True)
    assert link.job is None
    assert not (await client.get(path, headers=member)).json()["available"]
    assert (await client.post(path, headers=member, json={"enabled": True})).status_code == 403
    assert not (server.paths.root / "phone-host").exists()
    try:
        response = await client.post(path, headers=admin, json={"enabled": True})
        assert response.status_code == 200
        await asyncio.wait_for(link.online.wait(), 2)
        assert (await client.post(path, headers=member, json={"enabled": False})).status_code == 403
        route = link.route
        assert route and link.online.is_set()
        await link.stop()
        await link.enable(restore=True)
        await asyncio.wait_for(link.online.wait(), 2)
        assert link.route == route
        assert (await client.post(path, headers=admin, json={"enabled": False})).status_code == 200
        await link.enable(restore=True)
        assert link.job is None and link.route is None and not link.online.is_set()
    finally:
        await link.stop(disable=True)


async def _observe_session_renewal(page, link, sockets, traffic):
    """Opt-in real clock sample. Never shorten the deployed session lifetime."""
    import asyncio
    import time

    from playwright.async_api import expect

    from octop.infra.remote_access.transport import SESSION_SECONDS

    started = time.monotonic()
    before = len(sockets)
    start_frame = len(traffic)
    # Include the quiet period and automatic reconnect, excluding initial pairing.
    async with asyncio.timeout(SESSION_SECONDS + 45):
        while len(sockets) == before:
            await asyncio.sleep(0.25)
            assert link.online.is_set(), "desktop disconnected before renewal"
        closed = await sockets[before - 1]
        elapsed = closed - started
        assert elapsed >= SESSION_SECONDS - 10, "unexpected reconnect before session expiry"
        await expect(page.get_by_text("通过中继连接", exact=True)).to_be_visible(timeout=20000)
        await expect(page.get_by_text("采购撤回方案", exact=True)).to_be_visible(timeout=20000)
        await expect(page.get_by_role("button", name="暂停", exact=True)).to_be_enabled(
            timeout=20000
        )
        assert len(sockets) == before + 1
        print(
            f"renewal after {elapsed:.2f}s, controls back in {time.monotonic() - closed:.2f}s, "
            f"{sum(map(len, traffic[start_frame:]))} phone WebSocket payload bytes"
        )


@pytest.mark.skipif(not os.getenv("OTEAM_PHONE_E2E"), reason="requires the dedicated Worker")
async def test_worker_pair_reload_stop_revoke(env, monkeypatch):
    """Use disposable credentials and a simulated procurement task only."""
    import asyncio
    import re

    from playwright.async_api import async_playwright, expect
    from websockets.asyncio.client import connect

    from octop.infra.remote_access import cloud
    from tests.integration.test_remote_control_sync import LocalModel, wait_for_status

    client, server, auth = env
    origin = os.environ["OTEAM_PHONE_E2E"]
    assert origin in ("http://127.0.0.1:8798", cloud.ORIGIN)
    monkeypatch.setenv("OCTOP_DESKTOP_SHELL", "1")
    monkeypatch.delenv("OCTOP_REMOTE_ACCESS", raising=False)
    link = client._octop_app.state.phone_host

    async def local_run(host, origin, devices, runs, online):
        async with connect(
            "ws://127.0.0.1:8798/api/remote/host",
            additional_headers={"Authorization": "Bearer " + host.token},
        ) as ws:
            online.set()
            await cloud.exchange(ws, host, devices, runs)

    if origin.startswith("http:"):
        monkeypatch.setattr(cloud, "run", local_run)
    model = LocalModel()
    client._octop_app.state.remote_runs.org.executor = model
    url = "/api/remote"
    try:
        await link.enable()
        await asyncio.wait_for(link.online.wait(), 25)
        result = await client.post(
            "/api/organization/goals",
            headers=auth,
            json={
                "command_id": "cloud-test",
                "intent": {"goal": "采购计划撤回", "prototype_first": True},
            },
        )
        run = result.json()
        initial = await wait_for_status(client, auth, run, "waiting")
        scope = {k: run[k] for k in ("target_type", "target_id")}
        invite = (
            await client.post(url + "/pairings", headers=auth, json={"targets": [scope]})
        ).json()
        assert invite["phone_route"] == link.route
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(channel="chrome", headless=True)
            try:
                page = await browser.new_page(
                    locale="zh-CN",
                    viewport={"width": 390, "height": 844},
                    is_mobile=True,
                    has_touch=True,
                )
                page.set_default_timeout(15000)
                errors = []
                page.on("pageerror", lambda exc: errors.append(type(exc).__name__))
                traffic = []
                sockets = []

                def observe(ws):
                    import time

                    closed = asyncio.get_running_loop().create_future()
                    sockets.append(closed)
                    ws.once("close", lambda *_: closed.set_result(time.monotonic()))
                    ws.on("framesent", lambda s: traffic.append(s))
                    ws.on("framereceived", lambda s: traffic.append(s))

                page.on("websocket", observe)
                await page.goto(origin + "/phone#" + invite["code"] + "." + link.route)
                await page.get_by_label("设备名称").fill("独立试用")
                await page.get_by_role("button", name="请求配对").click()
                code = await page.get_by_text(re.compile(r"^\d{6}$")).inner_text()
                device = (await client.get(url + "/devices", headers=auth)).json()["devices"][0]
                assert code == device["verification_code"]
                path = url + "/devices/" + device["device_id"]
                approved = await client.post(
                    path + "/approve", headers=auth, json={"verification_code": code}
                )
                assert approved.status_code == 200
                await expect(page.get_by_text("通过中继连接")).to_be_visible(timeout=20000)
                await page.reload()
                await expect(page.get_by_text("采购撤回方案", exact=True)).to_be_visible(
                    timeout=20000
                )
                if os.getenv("OTEAM_PHONE_OBSERVE_RENEWAL") == "1":
                    await _observe_session_renewal(page, link, sockets, traffic)
                await page.get_by_role("button", name="暂停", exact=True).click()
                await expect(page.get_by_text("已暂停", exact=True)).to_be_visible(timeout=15000)
                await wait_for_status(client, auth, run, "paused")
                await page.get_by_role("button", name="恢复", exact=True).click()
                await page.get_by_role("button", name="确认提交", exact=True).click()
                await expect(page.get_by_role("button", name="暂停", exact=True)).to_be_enabled(
                    timeout=15000
                )
                await wait_for_status(client, auth, run, "waiting")
                await page.get_by_role("textbox", name="追加要求，下一步前采用").fill(
                    "仅梳理未审批的计划"
                )
                await page.get_by_role("button", name="追加", exact=True).click()
                await expect(page.get_by_text("采购撤回方案", exact=True)).to_have_count(
                    2, timeout=15000
                )
                revised = await wait_for_status(client, auth, run, "waiting")
                assert revised["requirements_version"] == initial["requirements_version"] + 1
                assert revised["appends"][-1]["text"] == "仅梳理未审批的计划"
                assert "仅梳理未审批的计划" in model.calls[-1][1]
                await page.get_by_role("button", name="叫停").click()
                await expect(page.get_by_text("已停止", exact=True)).to_be_visible(timeout=15000)
                await wait_for_status(client, auth, run, "stopped")
                assert (await client.delete(path, headers=auth)).status_code == 200
                await expect(page.get_by_text("设备授权已失效。请重新配对。")).to_be_visible(
                    timeout=10000
                )
                assert not errors
                assert traffic and all(
                    invite["code"] not in s and "采购" not in s and "独立试用" not in s
                    for s in traffic
                )
                print("verified frames", len(traffic), "bytes", sum(map(len, traffic)))
            finally:
                await browser.close()
    finally:
        await link.stop(disable=True)
