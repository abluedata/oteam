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
        await page.locator('button[aria-label="应用"]:not([data-nav-key]):visible').click()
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
        await page.locator('button[aria-label="应用"]:not([data-nav-key]):visible').click()
        await expect(page.get_by_role("button", name="对外", exact=True)).to_be_visible()
        assert not sent and not errors


@pytest.mark.parametrize("entry", ["apps", "sessions"])
async def test_tracker_creation_preview_and_shared_edits(env, entry, monkeypatch):
    import httpx
    from playwright.async_api import expect

    from octop.infra.workspace_apps import sources

    client, _, auth = env
    url = "https://api.example.org/contracts"
    fetched = []

    async def fetch(method, endpoint, **kwargs):
        assert (method, endpoint) == ("GET", url)
        assert kwargs["headers"]["Authorization"] == "Bearer test-source-credential"
        fetched.append(endpoint)
        return httpx.Response(
            200, json=[{"id": "C7", "title": "运输外包", "due": "2025-04-01", "owner": "李林"}]
        )

    monkeypatch.setattr(sources, "safe_request", fetch)
    async with dashboard(client, auth, sandboxed_frames=True) as (page, _, sent):
        page.set_default_timeout(10000)
        await page.set_viewport_size({"width": 1440, "height": 900})
        await page.goto("/" + entry, wait_until="domcontentloaded")
        if entry == "sessions":
            await page.locator('button[aria-label="应用"][aria-haspopup="dialog"]:visible').click()
        await page.get_by_text("合同履约看板", exact=True).first.click()
        await page.get_by_role("button", name="下一步", exact=True).click()
        panel = page.get_by_role("complementary", name="应用预览")
        folder = os.environ.get("OTEAM_RECEIPT_EVIDENCE")
        try:
            await expect(panel).to_be_visible(timeout=12000)

            async def click(name):
                await panel.get_by_role("button", name=name, exact=True).click()

            await click("新增记录")
            await panel.get_by_label("合同名称").fill("年度仓储服务")
            await panel.get_by_label("负责人", exact=True).fill("林青")
            await panel.get_by_label("到期日").fill("2025-07-01")
            await click("保存记录")
            await expect(panel.get_by_text("年度仓储服务", exact=True)).to_be_visible()
            assert not sent
            if entry == "sessions":
                return
            if folder:
                await page.screenshot(path=Path(folder) / "app-tracker-draft.png")
            await click("编辑布局")
            editor = page.get_by_role("dialog", name="可视化编辑")
            await expect(editor).to_be_visible()
            await expect(editor.get_by_text("已逾期")).to_be_visible()
            if folder:
                await page.screenshot(path=Path(folder) / "app-editor.png")
            heading = editor.get_by_role("heading", name="合同履约看板", exact=True)
            drawer = await editor.get_by_text("说明", exact=True).first.bounding_box()
            target = await heading.bounding_box()
            assert drawer and target
            await page.mouse.move(drawer["x"] + 10, drawer["y"] + 8)
            await page.mouse.down()
            await page.mouse.move(target["x"] + 50, target["y"] + 10, steps=30)
            await page.mouse.up()
            description = "清单按到期日排序，优先跟进逾期合同。"
            await editor.locator("p").get_by_text("说明", exact=True).click()
            await editor.locator("textarea:visible").first.fill(description)
            await expect(editor.get_by_text(description, exact=True).first).to_be_visible()
            await heading.click()
            await editor.locator("textarea:visible").first.fill("合同进度跟踪")
            await editor.get_by_role("button", name="保存", exact=True).click()
            await expect(panel.get_by_role("heading", name="合同进度跟踪")).to_be_visible()
            await expect(panel.get_by_text(description, exact=True)).to_be_visible()
            await click("提交上架")
            await click("提交上架")
            await click("审核 v1")
            await click("通过并上架")
            await click("权限与接入")
            await panel.get_by_label("其他成员").select_option("write")
            await panel.get_by_label("允许可编辑成员通过接口写入事件").check()
            await panel.get_by_label("固定 HTTPS 地址").fill(url)
            await panel.get_by_label("Bearer 密钥").fill("test-source-credential")
            await click("保存")
            await expect(panel.get_by_text("已保存权限与接入设置")).to_be_visible()
            await expect(panel.get_by_label("Bearer 密钥")).to_have_value("")
            assert not fetched
            await click("收起面板")
            await expect(panel.get_by_text("还没有记录")).to_be_visible()
            for title, owner, due in [
                ("华东备件采购", "周宁", "2025-02-05"),
                ("季度设备维保", "陈晨", "2035-10-12"),
                ("仓储配送服务", "李林", "2035-12-31"),
            ]:
                await click("新增记录")
                await panel.get_by_label("合同名称").fill(title)
                await panel.get_by_label("负责人", exact=True).fill(owner)
                await panel.get_by_label("到期日").fill(due)
                await click("保存记录")
                await expect(panel.get_by_text(title, exact=True)).to_be_visible()
            await panel.get_by_role("button", name="完成", exact=True).last.click()
            await expect(panel.get_by_role("button", name="重开", exact=True)).to_be_visible()
            if folder:
                await panel.screenshot(path=Path(folder) / "app-tracker-live.png")
            await click("管理")
            await click("权限与接入")
            await click("立即同步")
            await expect(panel.get_by_text("同步成功", exact=False)).to_be_in_viewport(ratio=0.98)
            await expect(panel.get_by_role("button", name="立即同步")).to_be_in_viewport(ratio=0.98)
            assert fetched == [url]
            if folder:
                await panel.screenshot(path=Path(folder) / "app-access.png")
            await click("收起面板")
            app_id = (await client.get("/api/workspace-apps", headers=auth)).json()["apps"][0]["id"]
            event = {
                "version": 1,
                "data": {"id": "E7", "title": "入库验收", "due": "2025-01-08", "owner": "陈晨"},
            }
            (
                await client.post(f"/api/workspace-apps/{app_id}/ingest", headers=auth, json=event)
            ).raise_for_status()
            await expect(panel.get_by_text("入库验收", exact=True)).to_be_visible(timeout=16000)
            incoming = panel.get_by_role("article").filter(has_text="运输外包")
            await incoming.get_by_role("button", name="加入跟进").click()
            await expect(incoming.get_by_role("button", name="完成", exact=True)).to_be_visible()
            await expect(incoming).to_have_count(1)
            await page.evaluate('document.documentElement.setAttribute("data-theme","dark")')
            if folder:
                await panel.screenshot(path=Path(folder) / "app-tracker-dark.png")
            await page.set_viewport_size({"width": 390, "height": 844})
            await expect(panel).to_be_visible()
            assert await panel.evaluate("el=>el.scrollWidth<=el.clientWidth")
            if folder:
                await page.screenshot(path=Path(folder) / "app-tracker-mobile.png")
        except Exception:
            if folder:
                await page.screenshot(path=Path(folder) / f"failure-{entry}.png")
            raise


async def test_internal_html_sdk_and_confirmed_personal_expert(env_with_agent, monkeypatch):
    from playwright.async_api import expect

    client, server, auth, agent = env_with_agent
    html = """<h1>内部协作</h1><p id="out"></p><button id="ask">请教专家</button>
    <script>
      const out=document.getElementById("out");
      const table=window.oteam.table("contracts");
      async function start(){
        await window.oteam.save({amount:12});
        const saved=await window.oteam.load();
        const result=await table.insert({amount:saved.amount});
        const updated=await table.update(result.rows[0],{amount:15});
        const {summary}=await table.summary("amount");
        out.textContent="合计 "+summary.sum;
        await table.delete(updated.rows[0]);
      }
      start().catch(()=>out.textContent="error");
      document.querySelector("button").onclick=async()=>{
        out.textContent=await window.oteam.ask("请分析合同风险");
      };
    </script>"""
    body = {
        "title": "内部协作",
        "template": "blank",
        "audience": "internal",
        "brief": "sdk",
        "html": html,
    }
    key = (await client.post("/api/workspace-apps", headers=auth, json=body)).json()["id"]
    path = f"/api/workspace-apps/{key}"
    for action in [
        {"action": "submit", "version": 0, "expected": html},
        {"action": "approve", "version": 1},
    ]:
        (await client.post(path + "/actions", headers=auth, json=action)).raise_for_status()
    (
        await client.put(path + "/access", headers=auth, json={"revision": 0, "agent": True})
    ).raise_for_status()
    seen = []

    async def answer(request):
        seen.append(request)
        yield {"type": "token", "node": "agent", "content": "请先核对交期"}

    monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(agent), "stream", answer)
    async with dashboard(client, auth, sandboxed_frames=True) as (page, _, sent):
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        frame = page.frame_locator('iframe[title="内部协作"]')
        await expect(frame.get_by_text("合计 15")).to_be_visible(timeout=12000)
        await frame.get_by_role("button", name="请教专家").click()
        dialog = page.get_by_role("dialog", name="请专家分析")
        await expect(dialog.get_by_text("请分析合同风险")).to_be_visible()
        await dialog.get_by_role("combobox").select_option(agent)
        assert not seen
        await dialog.get_by_role("button", name="确认发送").click()
        await expect(frame.get_by_text("请先核对交期")).to_be_visible()
        assert len(seen) == 1
        assert not sent
        data = await client.post(
            path + "/runtime",
            headers=auth,
            json={"action": {"op": "list", "table": "contracts"}, "version": 1},
        )
        assert data.json()["rows"] == []
