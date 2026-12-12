"""Set OTEAM_PHONE_BROWSER=chrome to check the real phone bundle over loopback TLS.

The run fixture holds the original receipt so the browser can close in flight.
Storage, authentication, encrypted transport and rendering are real.
"""

import asyncio

import pytest

from tests.integration.test_control_browser import certificate_pin
from tests.integration.test_remote_access import URL, A, B, Runs, approve, invite
from tests.integration.test_remote_relay_site import BROWSER, build, site

TEXT = ("汉字🙂" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ " * 120) * 360
UPDATE = "未决内容 12345"


class HoldingRuns(Runs):
    def __init__(self):
        super().__init__()
        self.visible = [B, A]
        self.sent = asyncio.Event()
        self.release = asyncio.Event()
        self.lookups = []

    async def targets(self, uid):
        result = await super().targets(uid)
        result["items"][1]["capabilities"].append("append")
        return result

    async def snapshot(self, uid, typ, tid, rid):
        result = await super().snapshot(uid, typ, tid, rid)
        if tid == B["target_id"]:
            return {**result, **B, "run_id": rid}
        return {
            **result,
            "messages": [{"message_id": "m", "speaker_id": "Writer", "text": TEXT}],
        }

    async def command(self, uid, did, typ, tid, rid, command):
        self.commands.append(command)
        self.sent.set()
        await self.release.wait()
        return {
            **command,
            "generation": 7,
            "requirements_version": 2,
            "status": "waiting",
            "received_at": 456,
        }

    async def lookup(self, uid, did, typ, tid, rid, command_id):
        self.lookups.append((tid, rid, command_id))
        return None


@pytest.mark.skipif(not BROWSER, reason="set OTEAM_PHONE_BROWSER=chrome for phone storage smoke")
async def test_close_in_flight_then_lookup_same_command_in_remembered_target(
    env, monkeypatch, tmp_path
):
    from playwright.async_api import async_playwright, expect

    assets = tmp_path / "mobile"
    assets.mkdir()
    await build(assets)
    runs = HoldingRuns()
    env[0]._octop_app.state.remote_runs = runs
    async with (
        site(env, monkeypatch, tmp_path, assets, use_app=True) as (client, auth, origin, _, _),
        async_playwright() as pw,
    ):
        browser = await pw.chromium.launch(
            channel=BROWSER,
            headless=True,
            args=[
                "--ignore-certificate-errors-spki-list="
                + certificate_pin(tmp_path / "phone-site.crt"),
                "--disable-background-networking",
                "--no-proxy-server",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            ],
        )
        try:
            context = await browser.new_context(
                locale="zh-CN", viewport={"width": 390, "height": 844}
            )
            page = await context.new_page()
            pairing = await invite(client, auth, [A, B])
            await page.goto(origin + "/phone#" + pairing["code"])
            await page.get_by_label("设备名称").fill("Browser")
            await page.get_by_role("button", name="请求配对").click()
            await expect(page.get_by_text("请在电脑上核对以下校验码并允许连接。")).to_be_visible()
            grant = (await client.get(URL + "/devices", headers=auth)).json()["devices"][0]
            await approve(client, auth, grant)
            await page.get_by_role("button", name="切换").click()
            await page.get_by_role("button", name="T1").click()
            await page.locator("article p").wait_for(state="attached")
            assert await page.locator("article p").text_content() == TEXT
            await page.get_by_role("textbox").fill(UPDATE)
            await page.get_by_role("button", name="追加").click()
            await asyncio.wait_for(runs.sent.wait(), 5)
            assert not await page.evaluate(
                "s => JSON.stringify([localStorage,sessionStorage]).includes(s)", UPDATE
            )
            await page.close()
            runs.release.set()

            page = await context.new_page()
            await page.goto(origin + "/phone")
            await expect(page.get_by_text(UPDATE, exact=True)).to_be_visible()
            await expect(page.get_by_role("button", name="重发原请求")).to_be_enabled(timeout=15000)
            assert len(runs.commands) == 1
            assert runs.lookups == [("T1", "R3", runs.commands[0]["command_id"])]
            await client.delete(URL + "/devices/" + grant["device_id"], headers=auth)
            await expect(page.get_by_label("邀请码")).to_be_visible()
            assert not await page.evaluate(
                "Object.keys(localStorage).some(k=>k.startsWith('oteam:remote:'))"
            )
        finally:
            runs.release.set()
            await browser.close()
