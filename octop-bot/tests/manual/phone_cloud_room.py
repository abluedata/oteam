"""Opt-in single Mac sample with eight separate mobile profiles and one synthetic task."""

import asyncio
import json
import os
import re
import time

import pytest
from tests.manual.phone_trial import prepare
from tests.support.app import octop_client

from octop.infra.db.pool import SqlitePool
from octop.infra.remote_access import cloud
from octop.infra.utils.paths import PathLayout


async def _join(client, auth, link, scope, browser, number, stats):
    from playwright.async_api import expect

    invited = await client.post("/api/remote/pairings", headers=auth, json={"targets": [scope]})
    invited.raise_for_status()
    invite = invited.json()
    assert invite["phone_origin"] == cloud.ORIGIN
    assert invite["phone_route"] == link.route
    page = await browser.new_page(
        locale="zh-CN", viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True
    )
    page.set_default_timeout(25000)

    def count(frame):
        stats["bytes"] += len(frame)
        stats["frames"] += 1

    def opened(ws):
        stats["sockets"] += 1
        ws.on("framesent", count)
        ws.on("framereceived", count)

    page.on("websocket", opened)
    page.on("pageerror", lambda exc: stats["errors"].append(type(exc).__name__))
    await page.goto(cloud.ORIGIN + "/phone#" + invite["code"] + "." + link.route)
    await page.get_by_label("设备名称").fill(f"临时设备 {number}")
    await page.get_by_role("button", name="请求配对").click()
    digits = await page.get_by_text(re.compile(r"^\d{6}$")).inner_text()
    devices = (await client.get("/api/remote/devices", headers=auth)).json()["devices"]
    device = next(d for d in devices if d["device_id"] == invite["device_id"])
    assert device["targets"] == [scope] and device["verification_code"] == digits
    path = "/api/remote/devices/" + device["device_id"]
    approved = await client.post(
        path + "/approve", headers=auth, json={"verification_code": digits}
    )
    approved.raise_for_status()
    await expect(page.get_by_text("采购撤回方案", exact=True)).to_be_visible(timeout=25000)
    return page, path


async def _exercise(client, auth, devices, run, stats, say):
    from playwright.async_api import expect
    from tests.integration.test_remote_control_sync import wait_for_status

    def button(index, name):
        return devices[index][0].get_by_role("button", name=name, exact=True)

    async def visible(text, count=1):
        await asyncio.gather(
            *(
                expect(page.get_by_text(text, exact=True)).to_have_count(count, timeout=20000)
                for page, _ in devices
            )
        )

    async def enabled(name):
        await asyncio.gather(
            *(expect(button(i, name)).to_be_enabled(timeout=20000) for i in range(len(devices)))
        )

    await enabled("暂停")
    opened = stats["sockets"]
    started = time.monotonic()
    initial_bytes = stats["bytes"]
    timings = {}
    for i in range(3):
        await asyncio.sleep(8)
        tick = time.monotonic()
        await button(i * 2, "暂停").click()
        await enabled("恢复")
        await visible("已暂停")
        timings[f"pause-{i + 1}"] = round(time.monotonic() - tick, 3)
        await button(i * 2 + 1, "恢复").click()
        tick = time.monotonic()
        await button(i * 2 + 1, "确认提交").click()
        await enabled("暂停")
        timings[f"resume-{i + 1}"] = round(time.monotonic() - tick, 3)
    await (
        devices[6][0]
        .get_by_role("textbox", name="追加要求，下一步前采用")
        .fill("先核对未审批的记录")
    )
    tick = time.monotonic()
    await button(6, "追加").click()
    await visible("采购撤回方案", count=2)
    # The transcript and the append receipt can both show the same text.
    await asyncio.gather(
        *(
            expect(page.get_by_text("先核对未审批的记录", exact=True).first).to_be_visible(
                timeout=20000
            )
            for page, _ in devices
        )
    )
    timings["append"] = round(time.monotonic() - tick, 3)
    snapshot = await wait_for_status(client, auth, run, "waiting")
    assert [item["text"] for item in snapshot["appends"]] == ["先核对未审批的记录"]
    await asyncio.sleep(10)
    await enabled("叫停")
    tick = time.monotonic()
    await button(7, "叫停").click()
    await visible("已停止")
    timings["stop"] = round(time.monotonic() - tick, 3)
    stopped = await wait_for_status(client, auth, run, "stopped")
    assert len(stopped["appends"]) == 1
    await visible("通过中继连接")
    assert stats["sockets"] == opened and not stats["errors"]
    say(
        json.dumps(
            {
                "profiles": len(devices),
                "frames_including_pairing": stats["frames"],
                "append_records": len(stopped["appends"]),
                "seconds": round(time.monotonic() - started, 2),
                "phone_payload_bytes_after_join": stats["bytes"] - initial_bytes,
                "all_received_seconds": timings,
                "reconnects_after_join": stats["sockets"] - opened,
            }
        )
    )
    for index, (page, path) in enumerate(devices):
        assert (await client.delete(path, headers=auth)).status_code == 200
        await expect(page.get_by_text("设备授权已失效。请重新配对。")).to_be_visible(timeout=12000)
        if index == 0:
            await expect(devices[-1][0].get_by_text("已停止", exact=True)).to_be_visible()
    assert not stats["errors"]
    say("revoked each profile independently")


@pytest.mark.skipif(os.getenv("OTEAM_ROOM_8") != "1", reason="explicit public sample only")
async def test_eight_profiles_one_mac(tmp_octop_home, monkeypatch, capfd):
    from playwright.async_api import async_playwright

    for key in tuple(os.environ):
        if key.startswith("OCTOP_"):
            monkeypatch.delenv(key)
    db = PathLayout(tmp_octop_home).db
    monkeypatch.setenv("OCTOP_HOME", str(tmp_octop_home))
    monkeypatch.setenv("OCTOP_DATABASE_DRIVER", "sqlite")
    monkeypatch.setenv("OCTOP_DATABASE_SQLITE_PATH", str(db))
    monkeypatch.setenv("OCTOP_PORTAL_ORIGIN", "")
    stats = {"bytes": 0, "frames": 0, "sockets": 0, "errors": []}

    def say(line):
        with capfd.disabled():
            print(line, flush=True)

    async with octop_client(tmp_octop_home) as (client, server), async_playwright() as pw:
        assert isinstance(server.services.db, SqlitePool)
        assert server.services.db.path.resolve() == db.resolve()
        tid, token = await prepare(client, tmp_octop_home)
        auth = {"Authorization": "Bearer " + token}
        scope = {"target_type": "team_task", "target_id": tid}
        link = client._octop_app.state.phone_host
        monkeypatch.setenv("OCTOP_DESKTOP_SHELL", "1")
        browser = await pw.chromium.launch(channel="chrome", headless=True)
        try:
            async with asyncio.timeout(240):
                await link.enable()
                await asyncio.wait_for(link.online.wait(), 25)
                rows = (await client.get("/api/remote/targets", headers=auth)).json()["items"]
                run = next(t for t in rows if t["target_id"] == tid)
                devices = []
                for n in range(1, 9):
                    devices.append(await _join(client, auth, link, scope, browser, n, stats))
                    say(f"connected profiles {n}/8")
                await _exercise(client, auth, devices, run, stats, say)
        finally:
            await link.stop(disable=True)
            await browser.close()
