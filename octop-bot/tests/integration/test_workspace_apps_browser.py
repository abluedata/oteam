"""Verify the compiled Sessions rail and both sides of local app publication over HTTP."""

import os
from pathlib import Path
from urllib.parse import urljoin

import pytest

from tests.integration.test_chat_switch_browser import dashboard

pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


async def test_session_apps_review_share_pause_and_mobile_entry(env):
    from playwright.async_api import expect

    client, _, auth = env
    private = "/api/workspace-apps"
    name = "试用反馈表"
    body = {
        "title": name,
        "brief": "内部草稿说明",
        "template": "feedback",
        "audience": "external",
        "html": "<h1>欢迎反馈</h1>",
    }
    response = await client.post(private, headers=auth, json=body)
    assert response.status_code == 200
    key = response.json()["id"]
    link = f"/api/shares/apps/{key}"
    assert (await client.get(link)).status_code == 404

    async with dashboard(client, auth, sandboxed_frames=True) as (page, _, sent):
        page.set_default_timeout(15000)
        await page.set_viewport_size({"width": 1440, "height": 900})

        async def click(title):
            await page.get_by_role("button", name=title, exact=True).click()

        await page.goto("/sessions", wait_until="domcontentloaded")
        await expect(page.get_by_role("button", name="会话全景", exact=True)).to_be_visible(
            timeout=18000
        )
        await page.locator('button[aria-label="应用"]:visible').click()
        await click("对外")
        await page.get_by_title(name, exact=True).first.click()
        frame = page.frame_locator(f'iframe[title="{name}"]')
        await expect(page.locator(f'iframe[title="{name}"]')).to_have_attribute(
            "sandbox", "allow-scripts"
        )
        await expect(frame.get_by_role("heading", name="欢迎反馈")).to_be_visible()
        await click("提交上架")
        await click("提交上架")
        await expect(page.get_by_role("button", name="审核 v1", exact=True)).to_be_enabled()
        assert (await client.get(link)).status_code == 404
        await click("审核 v1")
        await click("通过并上架")
        await expect(page.get_by_role("button", name="暂停访问", exact=True)).to_be_enabled()
        assert (await client.get(link)).json()["html"] == body["html"]
        guest = await page.context.browser.new_page(
            locale="zh-CN", viewport={"width": 390, "height": 844}
        )
        errors = []
        guest.on("pageerror", lambda error: errors.append(error))
        try:
            guest_url = urljoin(page.url, f"/share/apps/{key}")
            await guest.goto(guest_url, wait_until="domcontentloaded")
            await expect(
                guest.frame_locator(f'iframe[title="{name}"]').get_by_role(
                    "heading", name="欢迎反馈"
                )
            ).to_be_visible()
            sandbox = guest.locator(f'iframe[title="{name}"]')
            await expect(sandbox).to_have_attribute("sandbox", "allow-scripts")
            assert "window.oteam" not in (await sandbox.get_attribute("srcdoc") or "")
            assert body["brief"] not in await guest.locator("body").inner_text()
            await guest.locator("textarea").fill("希望增加每周汇总")
            await guest.locator("button[type=submit]").click()
            await expect(guest.get_by_role("status")).to_be_visible()
            await click("收件箱")
            await expect(page.get_by_text("希望增加每周汇总", exact=True)).to_be_visible()
            if folder := os.environ.get("OTEAM_RECEIPT_EVIDENCE"):
                await page.screenshot(path=Path(folder) / "app-inbox.png")
                await guest.screenshot(path=Path(folder) / "app-guest.png")
            await click("返回")
            await click("暂停访问")
            await click("暂停访问")
            await expect(page.get_by_role("button", name="恢复访问", exact=True)).to_be_visible()
            assert (await client.get(link)).status_code == 404
            await guest.reload(wait_until="domcontentloaded")
            await expect(guest.get_by_role("alert")).to_be_visible()
            assert not await guest.locator("textarea").count()
        finally:
            await guest.close()
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/sessions", wait_until="domcontentloaded")
        await page.locator('button[aria-label="应用"]:visible').click()
        await expect(page.get_by_role("button", name="对外", exact=True)).to_be_visible()
        assert not sent and not errors
