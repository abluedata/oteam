"""Build android/dist and set OTEAM_MOBILE_BROWSER=chrome for this isolated UI test."""

import asyncio
import os
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage
from playwright.async_api import async_playwright
from starlette.staticfiles import StaticFiles

from tests.integration.test_control_browser import desktop_site
from tests.integration.test_remote_access import approve, invite
from tests.support.auth import create_agent

BROWSER = os.getenv("OTEAM_MOBILE_BROWSER")


@pytest.mark.skipif(not BROWSER, reason="requires built Android assets and a browser")
async def test_paired_mobile_assistant_and_session_tabs(env_with_provider, monkeypatch):
    client, server, auth = env_with_provider
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    aid = await create_agent(client, auth, name="写作助手")
    seen = []

    async def stream(request):
        seen.append(request["thread_id"])
        yield {"type": "token", "node": "agent", "content": "模拟回答"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="模拟回答")]}}

    monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(aid), "stream", stream)
    static = StaticFiles(directory=Path(__file__).resolve().parents[2] / "android/dist", html=True)

    async def trial(scope, receive, send):
        handler = (
            client._octop_app
            if scope["type"] != "http" or scope["path"].startswith("/api/")
            else static
        )
        await handler(scope, receive, send)

    issued = await invite(client, auth, [{"target_type": "account", "target_id": "self"}])
    async with desktop_site(trial) as origin, async_playwright() as pw:
        browser = await pw.chromium.launch(channel=BROWSER, args=["--no-proxy-server"])
        page = await browser.new_page(viewport={"width": 390, "height": 844}, locale="zh-CN")
        page.set_default_timeout(7000)
        try:
            await page.goto(origin)
            field = page.get_by_placeholder("ABCD2345EFGH")
            fragment = "ABCDEFGH2345." + "a" * 64 + "." + "b" * 87
            await field.fill("https://example.invalid/phone#" + fragment)
            assert not await field.input_value()
            await field.fill("https://oteam.ablue.top/phone#" + fragment)
            await page.get_by_text("已识别公网邀请", exact=False).wait_for()
            assert await field.input_value() == "ABCDEFGH2345"
            await field.fill(issued["code"])
            await page.get_by_text("发起安全配对").click()
            for _ in range(45):
                devices = (await client.get("/api/remote/devices", headers=auth)).json()["devices"]
                if devices and devices[0]["status"] == "pending":
                    break
                await asyncio.sleep(0.1)
            assert devices and devices[0]["status"] == "pending"
            await approve(client, auth, devices[0])
            await page.get_by_text("助手", exact=True).click()
            await page.get_by_text("写作助手", exact=True).click()
            await page.locator("textarea").fill("周末计划")
            await page.locator("button[type=submit]").click()
            await page.get_by_text("模拟回答", exact=True).first.wait_for()
            await page.locator("textarea").fill("继续")
            await page.locator("button[type=submit]").click()
            async with asyncio.timeout(6):
                while len(seen) < 2:
                    await asyncio.sleep(0.1)
            assert seen[0] == seen[1]
            await page.get_by_label("返回列表").click()
            await page.get_by_test_id("mobile-nav-sessions").click()
            await page.get_by_text("周末计划", exact=True).wait_for()
            await page.get_by_test_id("mobile-nav-workspaces").click()
            await page.get_by_text("账号登录后可浏览", exact=False).wait_for()
            await page.get_by_test_id("mobile-nav-board").click()
            await page.get_by_test_id("mobile-nav-more").click()
            await page.get_by_text("选择助手", exact=True).wait_for()
        finally:
            await browser.close()
