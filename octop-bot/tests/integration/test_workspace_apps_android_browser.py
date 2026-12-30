"""Exercise the Android account transport with the built mobile shell and a local server."""

import asyncio
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from tests.integration.test_control_browser import desktop_site
from tests.integration.test_workspace_app_workflows_browser import (
    button,
    panel,
    publish,
    screenshot,
)
from tests.support.auth import resolve_user_id

pytestmark = [
    pytest.mark.skipif(
        not os.environ.get("OTEAM_ANDROID_BROWSER"),
        reason="build android web assets and set OTEAM_ANDROID_BROWSER",
    ),
    pytest.mark.usefixtures("isolated_app_sessions"),
]


@asynccontextmanager
async def android_board(client, admin, title="合同履约看板"):
    from playwright.async_api import async_playwright

    dist = Path(__file__).resolve().parents[2] / "android" / "dist"
    assets = {"/": dist / "index.html"}
    assets.update({"/assets/" + f.name: f for f in (dist / "assets").iterdir() if f.is_file()})
    uid = await resolve_user_id(client, admin, "admin")
    async with desktop_site(client._octop_app) as origin, async_playwright() as pw:
        browser = await pw.chromium.launch(
            channel=os.environ["OTEAM_ANDROID_BROWSER"],
            args=[
                "--disable-background-networking",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            ],
        )
        account = {
            "serverUrl": origin,
            "token": admin["Authorization"].removeprefix("Bearer "),
            "user": {"id": uid, "username": "admin", "role": "admin"},
        }
        storage = [{"name": "oteam.android.accountSession", "value": json.dumps(account)}]
        page = await browser.new_page(
            base_url=origin,
            locale="zh-CN",
            is_mobile=True,
            has_touch=True,
            viewport={"width": 390, "height": 844},
            storage_state={"cookies": [], "origins": [{"origin": origin, "localStorage": storage}]},
        )

        async def local_assets(route):
            url = urlsplit(route.request.url)
            if url.netloc == urlsplit(origin).netloc:
                if url.path.startswith("/api/"):
                    return await route.continue_()
                if url.path in assets:
                    return await route.fulfill(path=assets[url.path])
            await route.abort()

        try:
            await page.route("**/*", local_assets)
            page.set_default_timeout(7000)
            await page.goto("/")
            await page.get_by_test_id("mobile-nav-sessions").tap()
            await button(page.get_by_test_id("mobile-sessions-tab"), "应用").tap()
            await page.get_by_title(title, exact=True).first.tap()
            yield page
        finally:
            await browser.close()


async def test_android_recovers_the_record_after_a_lost_acknowledgement(env):
    from playwright.async_api import expect

    client, _, admin = env
    _, path = await publish(env)
    async with android_board(client, admin) as page:
        attempts = []

        async def uncertain(route):
            action = route.request.post_data_json["action"]
            if action["op"] == "insert":
                attempts.append(action["request_id"])
                if len(attempts) == 1:
                    response = await route.fetch()
                    assert response.status == 200
                    return await route.abort("failed")
            await route.fallback()

        await page.route("**" + path + "/runtime", uncertain)
        p = panel(page)
        await button(p, "新增记录").tap()
        dialog = p.get_by_role("dialog")
        await dialog.get_by_label("合同名称").fill("年度服务合同")
        await dialog.get_by_label("到期日").fill("2031-03-04")
        await button(dialog, "保存记录").tap()
        await expect(dialog.get_by_role("alert")).to_contain_text("重试保存")
        await dialog.get_by_label("合同名称").fill("年度服务合同（二期）")
        await button(dialog, "保存记录").tap()
        try:
            await expect(dialog.get_by_text("已找到上次保存的记录")).to_be_visible()
        finally:
            await screenshot(p, "android-retry")
        await button(dialog, "保存我的修改").tap()
        await expect(p.locator("article")).to_have_count(1)
        await expect(p.locator("article")).to_contain_text("年度服务合同（二期）")
        assert len(attempts) == 2 and attempts[0] == attempts[1]
        result = await client.post(
            path + "/runtime",
            headers=admin,
            json={"version": 1, "action": {"op": "list", "table": "contracts"}},
        )
        assert [row["data"]["title"] for row in result.json()["rows"]] == ["年度服务合同（二期）"]
        await screenshot(p, "android-saved")


async def test_android_personal_sheet_compares_the_newer_copy_and_retries_a_lost_receipt(
    env, monkeypatch
):
    from playwright.async_api import expect

    from tests.integration import test_chat_switch_browser

    client, _, admin = env
    title = "营收大盘"
    monkeypatch.setattr(test_chat_switch_browser, "BROWSER", os.environ["OTEAM_ANDROID_BROWSER"])
    async with test_chat_switch_browser.dashboard(client, admin, sandboxed_frames=True) as (
        page,
        _,
        sent,
    ):
        await page.goto("/apps", wait_until="domcontentloaded")
        await page.get_by_text(title, exact=True).first.click()
        await button(page, "创建并试用").click()
        for action in ["提交上架", "提交上架", "审核 v1", "通过并上架"]:
            await button(panel(page), action).click()
        await expect(button(panel(page), "暂停访问")).to_be_visible()
        assert not sent
    key = (await client.get("/api/workspace-apps", headers=admin)).json()["apps"][0]["id"]
    path = f"/api/workspace-apps/{key}/document"
    async with android_board(client, admin, title) as page:
        frame = panel(page).frame_locator("iframe")
        await expect(frame.locator("#apply")).to_be_enabled(timeout=15000)
        await frame.get_by_text("导入我的数据").tap()
        previous = [["2031-03-01", "2100", "10"]]
        (
            await client.put(path, headers=admin, json={"content": json.dumps(previous)})
        ).raise_for_status()
        local = "2031-03-01\t5200\t30"
        await frame.locator("#source").fill(local)
        await button(frame, "保存并更新").tap()
        await expect(frame.locator("#latest")).to_have_value("\t".join(previous[0]))
        await expect(frame.locator("#source")).to_have_value(local)
        await expect(frame.locator("#apply")).to_be_disabled()
        await screenshot(panel(page), "android-personal")
        await frame.get_by_role("checkbox").tap()
        attempts = []

        async def lose_first_receipt(route):
            if route.request.method == "PUT":
                attempts.append(route.request.post_data_json)
                if len(attempts) == 1:
                    assert (await route.fetch()).status == 200
                    return await route.abort("failed")
            await route.fallback()

        await page.route("**" + path, lose_first_receipt)
        await button(frame, "确认替换").tap()
        await expect(frame.locator("#status")).to_contain_text("暂时无法确认")
        await expect(frame.locator("#source")).to_have_value(local)
        await button(frame, "确认替换").tap()
        await expect(frame.locator("#status")).to_contain_text("已保存")
        await expect(frame.locator("#trend")).to_contain_text("仅有 1 天")
        assert len(attempts) == 2 and attempts[0] == attempts[1]
        saved = (await client.get(path, headers=admin)).raise_for_status().json()
        assert json.loads(saved["content"]) == [local.split("\t")]


@pytest.mark.parametrize("scenario", ["delayed", "lost", "stop"])
async def test_android_sends_once_even_if_the_reply_is_delayed_or_lost(
    env_with_agent, monkeypatch, scenario
):
    from playwright.async_api import expect

    client, server, admin, agent = env_with_agent
    _, path = await publish(env_with_agent)
    (
        await client.put(path + "/access", headers=admin, json={"revision": 0, "agent": True})
    ).raise_for_status()
    action = {"op": "insert", "table": "contracts", "data": {"title": "采购合同"}}
    (
        await client.post(path + "/runtime", headers=admin, json={"version": 1, "action": action})
    ).raise_for_status()
    seen = []
    release = asyncio.Event()

    async def answer(request):
        seen.append(request)
        if scenario == "delayed":
            await asyncio.sleep(16)  # Beyond the mobile shell's default 15 s timeout.
        if scenario == "stop":
            await asyncio.wait_for(release.wait(), timeout=10)
        yield {"type": "token", "node": "agent", "content": "请核对合同交期"}

    monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(agent), "stream", answer)
    async with android_board(client, admin) as page:
        if scenario == "lost":

            async def drop_reply(route):
                response = await route.fetch()
                assert response.status == 200
                await route.abort("failed")

            await page.route("**" + path + "/ask", drop_reply)
        p = panel(page)
        await button(p, "请专家分析").tap()
        modal = page.get_by_role("dialog", name="请专家分析")
        await modal.get_by_role("combobox").select_option(agent)
        await button(modal, "确认发送").tap()
        if scenario == "lost":
            await expect(modal.get_by_role("alert")).to_contain_text("可能已经送达")
            await expect(button(modal, "确认发送")).to_have_count(0)
            await screenshot(p, "android-lost")
            await button(modal, "重新核对问题").tap()
            await expect(button(modal, "确认发送")).to_be_enabled()
            await button(modal, "取消").tap()
        elif scenario == "stop":
            try:
                await expect(modal.get_by_role("status")).to_contain_text("不会撤回")
                await screenshot(p, "android-wait")
                await button(modal, "停止等待").tap()
                await expect(modal).to_have_count(0)
                await button(p, "请专家分析").tap()
            finally:
                release.set()
            await expect(button(modal, "确认发送")).to_be_disabled()
            await button(modal, "取消").tap()
        else:
            await expect(p.get_by_text("请核对合同交期")).to_be_visible(timeout=21000)
            await screenshot(p, "android-expert")
        assert len(seen) == 1
