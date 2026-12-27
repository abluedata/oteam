"""Opt-in dashboard smoke. Build the SPA, then set OTEAM_CHAT_BROWSER=chrome.

Use real HTTP and WebSocket transport with an isolated database and fake models.
Request barriers exercise the order of events without a machine-specific latency budget.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

import pytest

from tests.integration.test_control_browser import desktop_site
from tests.support.auth import create_agent

BROWSER = os.environ.get("OTEAM_CHAT_BROWSER")
pytestmark = pytest.mark.skipif(not BROWSER, reason="build dashboard and set OTEAM_CHAT_BROWSER")


@asynccontextmanager
async def dashboard(client, auth, *, sandboxed_frames=False):
    from playwright.async_api import async_playwright

    prefs = {"locale": "zh", "onboarding_completed": True}
    (await client.patch("/api/preferences", headers=auth, json=prefs)).raise_for_status()
    async with desktop_site(client._octop_app) as origin, async_playwright() as pw:
        browser = await pw.chromium.launch(
            channel=BROWSER,
            args=[
                "--disable-background-networking",
                "--no-proxy-server",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            ],
        )
        try:
            token = auth["Authorization"].removeprefix("Bearer ")
            page = await browser.new_page(
                base_url=origin,
                locale="zh-CN",
                # Playwright's "block" script reads navigator.serviceWorker in every
                # frame. Opaque-origin app frames correctly reject that access.
                service_workers="allow" if sandboxed_frames else "block",
                storage_state={
                    "cookies": [],
                    "origins": [
                        {"origin": origin, "localStorage": [{"name": "auth_token", "value": token}]}
                    ],
                },
            )
            page.set_default_timeout(7500)
            errors = []
            sent = []
            page.on("pageerror", lambda error: errors.append(error))

            def watch(ws):
                def frame(payload):
                    if json.loads(payload).get("type") == "user_turn":
                        sent.append(urlsplit(ws.url).path)

                if urlsplit(ws.url).path.endswith("/chat/ws"):
                    ws.on("framesent", frame)

            page.on("websocket", watch)
            yield page, page.locator("textarea:visible").first, sent
            assert not errors
        finally:
            await browser.close()


async def test_first_message_waits_for_the_new_personal_chat(env_admin_alice, monkeypatch):
    from playwright.async_api import expect

    client, server, _, auth = env_admin_alice
    listed = asyncio.Event()
    probed = asyncio.Event()
    async with dashboard(client, auth) as (page, box, sent):

        async def agents(route):
            response = await route.fetch()
            rows = await response.json()
            if not listed.is_set():
                assert not rows
                listed.set()
            if not probed.is_set():
                for row in rows:
                    row["state"] = "starting"
            await route.fulfill(response=response, json=rows)

        async def workspace(route):
            await asyncio.wait_for(listed.wait(), timeout=5)
            await route.continue_()

        async def state(route):
            probed.set()
            await route.continue_()

        await page.route("**/api/agents", agents)
        await page.route("**/api/octop-bot/workspace", workspace)
        await page.route(re.compile(r"/api/agents/[^/?]+$"), state)
        await page.goto("/chat", wait_until="domcontentloaded")
        await expect(box).to_be_enabled()
        assert probed.is_set()
        _, _, aid, thread = urlsplit(page.url).path.split("/")
        assert thread and server.services.agent_repo.get(aid).name == "小o"

        async def answer(request):
            yield {"type": "token", "node": "agent", "content": "已收到首条消息"}

        monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(aid), "stream", answer)
        await box.fill("第一条")
        await box.press("Enter")
        await expect(page.get_by_text("已收到首条消息").first).to_be_visible()
        assert sent == [f"/api/agents/{aid}/chat/ws"]


async def test_switch_keeps_each_draft_and_does_not_wait_for_optional_reads(
    env_with_provider, monkeypatch
):
    from playwright.async_api import expect

    client, server, auth = env_with_provider
    first = await create_agent(client, auth, name="星海甲")
    second = await create_agent(client, auth, name="远山乙")
    (await client.get("/api/octop-bot/workspace", headers=auth)).raise_for_status()
    finish = asyncio.Event()
    hints = asyncio.Event()
    connected = asyncio.Event()
    idle = asyncio.Event()
    sockets = []
    frames = []

    def observe_target(ws):
        if urlsplit(ws.url).path != f"/api/agents/{second}/chat/ws":
            return
        sockets.append(ws)
        connected.set()
        ws.on("framesent", lambda frame: frames.append(json.loads(frame)["type"]))

        def confirm_empty(frame):
            data = json.loads(frame)
            if data.get("type") == "steer.queue_snapshot" and data.get("turn_id") is None:
                idle.set()

        ws.on("framereceived", confirm_empty)

    async def resolve_personal(route):
        # Opening a route may start a handshake, never a subscription or send.
        await asyncio.wait_for(connected.wait(), timeout=5)
        assert not frames
        await route.continue_()

    async def stream(request):
        yield {"type": "token", "node": "agent", "content": "甲正在回复"}
        await finish.wait()
        yield {"type": "token", "node": "agent", "content": "甲完成回复"}

    async def answer(request):
        yield {"type": "token", "node": "agent", "content": "乙独立回复"}

    async def delay_optional(route):
        await hints.wait()
        await route.continue_()

    registry = server.app_runtime.agent_registry
    monkeypatch.setattr(registry.get_agent(first), "stream", stream)
    monkeypatch.setattr(registry.get_agent(second), "stream", answer)
    async with dashboard(client, auth) as (page, box, sent):
        page.on("websocket", observe_target)
        await page.route(f"**/api/agents/{second}/personal-thread", resolve_personal, times=1)
        await page.route("**/api/bridge/connections", delay_optional)
        await page.route("**/api/providers/active-model", delay_optional)
        try:
            await page.goto(f"/chat/{first}", wait_until="domcontentloaded")
            await expect(box).to_be_enabled()
            original = page.url
            await box.fill("开始")
            await box.press("Enter")
            await expect(page.get_by_text("甲正在回复").first).to_be_visible()
            await box.fill("甲草稿")
            await page.get_by_text("远山乙", exact=True).first.click()
            await page.wait_for_url(re.compile(f"/chat/{second}/[^/]+$"))
            await expect(box).to_be_enabled()
            await expect(box).to_have_value("")
            await asyncio.wait_for(idle.wait(), timeout=5)
            await box.fill("接着说")
            await box.press("Enter")
            await expect(page.get_by_text("乙独立回复").first).to_be_visible()
            assert len(sockets) == 1
            assert frames == ["subscribe", "user_turn"]
            await box.fill("乙草稿")
            hints.set()
            await page.get_by_text("星海甲", exact=True).first.click()
            await page.wait_for_url(original)
            await expect(box).to_have_value("甲草稿")
            finish.set()
            await expect(page.get_by_text("甲完成回复", exact=False).first).to_be_visible()
            await page.get_by_text("远山乙", exact=True).first.click()
            await expect(box).to_have_value("乙草稿")
            assert sent == [f"/api/agents/{aid}/chat/ws" for aid in (first, second)]
        finally:
            finish.set()
            hints.set()


async def test_mac_caption_has_draggable_space_between_chat_title_and_actions(env_with_provider):
    """Check actual hit targets. A full-width no-drag child can mask a draggable title bar."""
    from playwright.async_api import expect

    client, _, auth = env_with_provider
    expert = await create_agent(client, auth, name="项目专家")
    chief = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    failures = []
    async with dashboard(client, auth) as (page, box, _):
        for role, aid in (("chief", chief), ("expert", expert)):
            await page.goto(f"/chat/{aid}", wait_until="domcontentloaded")
            await expect(box).to_be_enabled(timeout=20000)
            await page.evaluate('document.documentElement.dataset.octopDesktopChrome = "mac"')
            bar = page.locator('[class*="chatTitleBar_"]:visible').first
            await expect(bar).to_be_visible()
            for width in (1024, 1280, 1512):
                await page.set_viewport_size({"width": width, "height": 865})
                result = await bar.evaluate("""async bar => {
                  await document.fonts.ready;
                  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                  const region = e => getComputedStyle(e).getPropertyValue('app-region')
                    || getComputedStyle(e).getPropertyValue('-webkit-app-region');
                  const heading = bar.querySelector('[class*="chatTitleHeading_"]');
                  const actions = bar.querySelector('[class*="chatTitleActions_"]');
                  const start = heading.getBoundingClientRect().right;
                  const gap = actions.getBoundingClientRect().left - start;
                  const {top, height} = bar.getBoundingClientRect();
                  const zones = [.25, .5, .75].map(fraction => {
                    let node = document.elementFromPoint(start + gap * fraction, top + height / 2);
                    while (node && (!region(node) || region(node) === 'none')) {
                      node = node.parentElement;
                    }
                    return node && region(node);
                  });
                  const controls = [heading, actions, ...bar.querySelectorAll(
                    'button, a, input, select, [role=button]')].filter(e => e.offsetWidth);
                  return {gap, zones, controls: controls.map(region)};
                }""")
                if (
                    result["gap"] <= 30
                    or result["zones"] != ["drag"] * 3
                    or len(result["controls"]) < 2
                    or set(result["controls"]) != {"no-drag"}
                ):
                    failures.append((role, width, result))
        assert not failures
