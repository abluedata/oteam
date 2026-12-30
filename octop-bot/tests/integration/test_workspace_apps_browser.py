"""Verify the compiled Sessions rail and both sides of local app publication over HTTP."""

import os
from pathlib import Path
from urllib.parse import urljoin

import pytest

from tests.integration.test_chat_switch_browser import dashboard

pytestmark = [
    pytest.mark.skipif(
        not os.environ.get("OTEAM_CHAT_BROWSER"),
        reason="build dashboard and set OTEAM_CHAT_BROWSER",
    ),
    pytest.mark.usefixtures("isolated_app_sessions"),
]


async def test_session_apps_review_share_pause_and_mobile_entry(env, monkeypatch):
    from playwright.async_api import expect

    from octop.infra.errors import ErrorCode, OctopError
    from octop.infra.workspace_apps.service import WorkspaceApps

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
            locale="zh-CN", viewport={"width": 320, "height": 568}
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
            await expect(sandbox.locator("..")).to_have_attribute("aria-busy", "false")
            assert "window.oteam" not in (await sandbox.get_attribute("srcdoc") or "")
            assert body["brief"] not in await guest.locator("body").inner_text()
            # A service worker can take over between clicks and hide POSTs from
            # page.route. Observe both deliveries at the server, after commit.
            attempts = []
            receive = WorkspaceApps.receive

            def drop_receipt(apps, app_id, data, user=None):
                receive(apps, app_id, data, user)
                attempts.append(data.model_dump())
                if len(attempts) == 1:
                    raise OctopError.localized(ErrorCode.INTERNAL_ERROR)

            monkeypatch.setattr(WorkspaceApps, "receive", drop_receipt)
            await guest.locator("textarea").fill("希望增加每周汇总")
            submit = guest.locator("button[type=submit]")
            await submit.click()
            await expect(guest.get_by_role("alert")).to_contain_text("重试")
            await expect(guest.locator("textarea")).to_have_value("希望增加每周汇总")
            await expect(submit).to_be_in_viewport(ratio=0.98, timeout=2000)
            await submit.click()
            await expect(guest.get_by_role("status")).to_contain_text("已收到反馈")
            assert len(attempts) == 2 and attempts[0] == attempts[1]
            assert attempts[0]["request_id"] and attempts[0]["version"] == 1
            assert (
                len((await client.get(private + "/" + key + "/events", headers=auth)).json()) == 1
            )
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
        await (
            page.get_by_role("complementary", name="应用预览")
            .get_by_role("button", name="关闭", exact=True)
            .click()
        )
        await page.set_viewport_size({"width": 390, "height": 844})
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
        await page.get_by_role("button", name="AI 定制", exact=True).click()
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
            await page.mouse.move(drawer["x"] + 30, drawer["y"] + 10, steps=6)
            await page.mouse.move(target["x"] + 50, target["y"] + 10, steps=30)
            # Drop only when the editor shows its insertion point.
            await expect(editor.locator("[data-puck-line-placeholder]").first).to_be_visible()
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
            confirmations = []

            async def approve_access(dialog):
                confirmations.append(dialog.message)
                await dialog.accept()

            page.once("dialog", approve_access)
            await click("保存")
            assert len(confirmations) == 1 and "可编辑" in confirmations[0]
            assert "test-source-credential" not in confirmations[0]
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
    html = """<h1>内部协作</h1><p id="out">正在核对</p><button id="ask" disabled>请教专家</button>
    <script>
      const out=document.getElementById("out");
      const ask=document.getElementById("ask");
      const table=window.oteam.table("contracts");
      async function start(){
        await window.oteam.save({amount:12});
        const saved=await window.oteam.load();
        const result=await table.insert({amount:saved.amount});
        const updated=await table.update(result.rows[0],{amount:15});
        const {summary}=await table.summary("amount");
        await table.delete(updated.rows[0]);
        out.textContent="合计 "+summary.sum;
        ask.disabled=false;
      }
      start().catch(()=>out.textContent="error");
      ask.onclick=async()=>{
        ask.disabled=true;
        out.textContent="等待确认";
        out.textContent=await window.oteam.ask("请分析合同风险");
        ask.disabled=false;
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
        requests = []
        page.on("request", lambda r: requests.append(r) if r.url.endswith(path + "/ask") else None)
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        frame = page.frame_locator('iframe[title="内部协作"]')
        await expect(frame.get_by_text("合计 15")).to_be_visible(timeout=12000)
        trigger = frame.get_by_role("button", name="请教专家")
        await expect(trigger).to_be_enabled()
        await trigger.click()
        await expect(frame.locator("#out")).to_have_text("等待确认")
        dialog = page.get_by_role("dialog", name="请专家分析")
        await expect(dialog.get_by_text("请分析合同风险")).to_be_visible()
        await dialog.get_by_role("combobox").select_option(agent)
        assert not seen and not requests
        await dialog.get_by_role("button", name="确认发送").click()
        await expect(frame.get_by_text("请先核对交期")).to_be_visible()
        assert len(seen) == len(requests) == 1
        assert requests[0].post_data_json["prompt"] == "请分析合同风险"
        await expect(trigger).to_be_enabled()
        assert not sent
        data = await client.post(
            path + "/runtime",
            headers=auth,
            json={"action": {"op": "list", "table": "contracts"}, "version": 1},
        )
        assert data.json()["rows"] == []


async def test_open_boards_use_the_verified_date_across_midnight_despite_device_clock_skew(
    env, monkeypatch
):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo

    from playwright.async_api import expect

    from octop.infra.workspace_apps import runtime
    from tests.integration.test_workspace_app_workflows_browser import (
        member_page,
        panel,
        publish,
        screenshot,
    )
    from tests.support.auth import create_user

    client, server, admin = env
    viewer = await create_user(client, admin, username="nightwatch")
    key, path = await publish(env)
    zone = ZoneInfo(server.services.config.default_timezone)
    end = datetime(2026, 11, 3, 23, 59, 30, tzinfo=zone)
    now = end
    monkeypatch.setattr(runtime, "time", lambda: now.timestamp())
    for title, offset, done in (
        ("北厂仓储", -1, False),
        ("南区保养", 0, False),
        ("设备验收", 1, False),
        ("本期已交付", -1, True),
    ):
        data = {
            "title": title,
            "owner": "交接组",
            "due": (end + timedelta(days=offset)).date().isoformat(),
            "done": done,
        }
        action = {"op": "insert", "table": "contracts", "data": data}
        (
            await client.post(
                path + "/runtime", headers=admin, json={"version": 1, "action": action}
            )
        ).raise_for_status()

    async def counts(board, expected):
        summary = board.get_by_role("region", name="履约概览")
        await expect(summary.locator("strong")).to_have_text(expected, timeout=18000)

    async with dashboard(client, admin) as (desktop, _, sent):
        await desktop.clock.set_fixed_time(end - timedelta(minutes=1))
        await desktop.goto("/apps/" + key, wait_until="domcontentloaded")
        phone = await member_page(desktop, client, viewer)
        try:
            await phone.clock.set_fixed_time(end + timedelta(minutes=1))
            await phone.goto("/apps/" + key, wait_until="domcontentloaded")
            boards = panel(desktop), panel(phone)
            for board in boards:
                await counts(board, ["4", "2", "1", "1"])
                await expect(board.locator("time")).to_contain_text("23:59:30")
            await screenshot(phone, "day-checked")
            for board in boards:
                await board.locator('button[data-status="late"]').click()
                await expect(board.locator("article")).to_have_count(1)
            # No record changes, manual refresh or simulated online event.
            now = end + timedelta(minutes=1)
            for board in boards:
                await counts(board, ["4", "1", "2", "1"])
                await expect(board.locator("time")).to_contain_text("00:00:30")
                await expect(board.locator("article")).to_have_count(2)
                await expect(board.locator("article").filter(has_text="南区保养")).to_be_visible()
            await screenshot(phone, "day-filtered")
            assert not sent
        finally:
            await phone.close()


async def test_personal_import_stays_on_the_first_screen_above_a_full_list(env):
    import json

    from playwright.async_api import expect

    from tests.integration.test_workspace_app_workflows_browser import button, panel, screenshot

    client, _, admin = env
    title = "竞品与舆情雷达"
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        await page.set_viewport_size({"width": 320, "height": 568})
        await page.goto("/apps", wait_until="domcontentloaded")
        await page.get_by_text(title, exact=True).first.click()
        async with page.expect_response("**/document") as initial:
            await button(page, "创建并试用").click()
        path = (await initial.value).url
        data = [[f"跟进 {n:03}", "原记录", str(n % 2)] for n in range(1, 201)]
        payload = {"content": json.dumps(data, ensure_ascii=False)}
        (await client.put(path, headers=admin, json=payload)).raise_for_status()
        view = panel(page)
        await button(view, "刷新").click()
        frame = view.frame_locator("iframe")
        await expect(frame.locator("#rows .entry")).to_have_count(200)
        await expect(frame.locator("#badge")).to_have_text("我的数据")
        trigger = frame.locator("#editor summary")
        await screenshot(page, "personal-200")
        await expect(trigger).to_be_in_viewport(ratio=0.98)
        await trigger.click()
        await expect(frame.get_by_text("保存会替换", exact=False)).to_be_visible()
        entry = frame.locator("#source")
        await expect(entry).to_be_visible()
        assert len((await entry.input_value()).splitlines()) == 200
        data[-1][1] = "已核实"
        await entry.fill("\n".join("\t".join(row) for row in data))
        await button(frame, "保存并更新").click()
        await expect(frame.locator("#status")).to_contain_text("已保存")
        await button(view, "刷新").click()
        await expect(frame.locator("#rows .entry").last).to_contain_text("已核实")
        await expect(trigger).to_be_in_viewport(ratio=0.98)
        assert not sent


async def test_personal_windows_compare_the_latest_sheet_before_replacing_it(env):
    import json

    from playwright.async_api import expect

    from tests.integration.test_workspace_app_workflows_browser import (
        button,
        member_page,
        panel,
        screenshot,
    )

    client, _, auth = env
    async with dashboard(client, auth, sandboxed_frames=True) as (page, _, sent):
        await page.goto("/apps", wait_until="domcontentloaded")
        await page.get_by_text("营收大盘", exact=True).first.click()
        await button(page, "创建并试用").click()
        for action in ["提交上架", "提交上架", "审核 v1", "通过并上架"]:
            await button(panel(page), action).click()
        await expect(button(panel(page), "暂停访问")).to_be_visible()
        key = (await client.get("/api/workspace-apps", headers=auth)).json()["apps"][0]["id"]
        path = f"/api/workspace-apps/{key}/document"
        other = await member_page(page, client, auth)
        try:
            desktop, phone = [panel(tab).frame_locator("iframe") for tab in (page, other)]
            for tab, frame in [(page, desktop), (other, phone)]:
                await tab.goto("/apps/" + key, wait_until="domcontentloaded")
                await expect(frame.locator("#apply")).to_be_enabled(timeout=16000)
                await frame.get_by_text("导入我的数据").click()
            first = "2030-04-20\t2400\t20"
            second = "2030-04-20\t3500\t10"
            third = "2030-04-20\t4500\t12"
            local = phone.locator("#source")
            latest = phone.locator("#latest")
            submit = phone.locator("#apply")
            await desktop.locator("#source").fill(first)
            await local.fill(second)
            await button(desktop, "保存并更新").click()
            await expect(desktop.locator("#status")).to_contain_text("已保存")
            async with other.expect_response(
                lambda r: r.url.endswith(path) and r.request.method == "PUT"
            ) as stale:
                await submit.click()
            assert (await stale.value).status == 409
            await expect(latest).to_have_value(first)
            await expect(local).to_have_value(second)
            await expect(submit).to_be_disabled()
            await expect(phone.get_by_role("alert")).to_contain_text("其他页面已保存")
            await screenshot(other, "personal-conflict")
            prompts = []

            async def keep(dialog):
                prompts.append(dialog.message)
                await dialog.dismiss()

            other.on("dialog", keep)
            await local.fill(third)
            await button(panel(other), "刷新").click()
            await button(panel(other), "关闭").click()
            assert len(prompts) == 2 and all("尚未保存" in prompt for prompt in prompts)
            await expect(local).to_have_value(third)
            await expect(latest).to_have_value(first)
            check = phone.get_by_role("checkbox")
            await check.check()
            await expect(submit).to_be_enabled()
            # A further save on the desktop invalidates even a checked replacement.
            await desktop.locator("#source").fill(second)
            await button(desktop, "保存并更新").click()
            await expect(desktop.locator("#stats")).to_contain_text("3,500")
            await submit.click()
            await expect(latest).to_have_value(second)
            await expect(check).not_to_be_checked()
            await expect(submit).to_be_disabled()
            await expect(local).to_have_value(third)
            await check.check()
            await button(phone, "确认替换").click()
            await expect(latest).to_be_hidden()
            await expect(phone.locator("#status")).to_contain_text("已保存")
            await expect(phone.locator("#stats")).to_contain_text("4,500")
            await desktop.locator("#source").fill(first)
            await button(desktop, "保存并更新").click()
            await expect(desktop.locator("#latest")).to_have_value(third)
            await button(desktop, "放弃输入，采用最新数据").click()
            await expect(desktop.locator("#source")).to_have_value(third)
            await button(panel(other), "刷新").click()
            await expect(phone.locator("#stats")).to_contain_text("4,500")
            assert len(prompts) == 2 and not sent
            saved = (await client.get(path, headers=auth)).raise_for_status().json()
            assert json.loads(saved["content"]) == [third.split("\t")]
        finally:
            await other.close()


async def test_release_blocks_an_old_personal_save_and_offers_only_authorized_local_input(env):
    import json

    from playwright.async_api import expect

    from tests.integration.test_workspace_app_workflows_browser import (
        button,
        member_page,
        panel,
        screenshot,
    )
    from tests.support.auth import create_user

    client, _, admin = env
    viewer = await create_user(client, admin, username="shift_member")
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        await page.goto("/apps", wait_until="domcontentloaded")
        await page.get_by_text("营收大盘", exact=True).first.click()
        await button(page, "创建并试用").click()
        for action in ["提交上架", "提交上架", "审核 v1", "通过并上架"]:
            await button(panel(page), action).click()
        await expect(button(panel(page), "暂停访问")).to_be_visible()
        key = (await client.get("/api/workspace-apps", headers=admin)).json()["apps"][0]["id"]
        path = f"/api/workspace-apps/{key}"

        async def release(version):
            html = (await client.get(path + "/page", headers=admin)).json()["html"]
            draft = {"expected": html, "html": html + f"\n<!-- revision {version} -->"}
            (await client.put(path + "/draft", headers=admin, json=draft)).raise_for_status()
            for change in [
                {"action": "submit", "version": version - 1, "expected": draft["html"]},
                {"action": "approve", "version": version},
            ]:
                (
                    await client.post(path + "/actions", headers=admin, json=change)
                ).raise_for_status()

        other = await member_page(page, client, viewer)
        try:
            await other.add_init_script("""
            Object.defineProperty(navigator, "clipboard", {value:{
              writeText: async value => {
                if (window.blockCopy) throw new Error("denied");
                window.copied = value;
              }
            }});
            document.execCommand = () => false;
            """)
            await other.set_viewport_size({"width": 320, "height": 568})
            await other.goto("/apps/" + key, wait_until="domcontentloaded")
            p = panel(other)
            frame = p.frame_locator("iframe")
            await expect(frame.locator("#apply")).to_be_enabled(timeout=15000)
            await frame.get_by_text("导入我的数据").click()
            local = "2030-04-20\t3500\t10\n2030-04-21\t6700\t20"
            await frame.locator("#source").fill(local)
            await release(2)
            async with other.expect_response(
                lambda r: r.url.endswith(path + "/document") and r.request.method == "PUT"
            ) as stale:
                await button(frame, "保存并更新").click()
            assert (await stale.value).status == 409
            original = local + "0"
            await frame.locator("#source").fill(original)
            await other.evaluate("window.dispatchEvent(new Event('online'))")
            copy = p.get_by_label("换版前未保存的输入")
            await expect(copy).to_have_value(original)
            await expect(p.locator("iframe")).to_have_count(0)
            await expect(button(p, "打开最新版")).to_be_in_viewport(ratio=0.99)
            await screenshot(other, "personal-release")
            other.once("dialog", lambda d: d.dismiss())
            await button(p, "关闭").click()
            await expect(copy).to_have_value(original)
            await button(p, "复制原文").click()
            await expect(p.get_by_role("status")).to_contain_text("已复制")
            assert await other.evaluate("window.copied") == original
            other.once("dialog", lambda d: d.accept())
            await button(p, "打开最新版").click()
            await expect(frame.locator("#apply")).to_be_enabled(timeout=15000)
            await frame.get_by_text("导入我的数据").click()
            await expect(frame.locator("#source")).not_to_have_value(original)
            assert (await client.get(path + "/document", headers=viewer)).json()["content"] == ""
            await frame.locator("#source").fill(await other.evaluate("window.copied"))
            await button(frame, "保存并更新").click()
            await expect(frame.locator("#status")).to_contain_text("已保存")
            assert not sent
            saved = (await client.get(path + "/document", headers=viewer)).json()["content"]
            assert json.loads(saved) == [line.split("\t") for line in original.splitlines()]
            # Another release without a save. A dismissed clipboard request
            # leaves the text selectable, but removal of access must erase it.
            await frame.locator("#source").fill(local)
            await release(3)
            await other.evaluate("window.dispatchEvent(new Event('online'))")
            await expect(copy).to_have_value(local)
            await other.evaluate("window.blockCopy = true")
            await button(p, "复制原文").click()
            await expect(p.get_by_role("status")).to_contain_text("请手动复制")
            assert await copy.evaluate(
                "el=>el.selectionStart===0 && el.selectionEnd===el.value.length"
            )
            policy = {"revision": 0, "members": "none"}
            (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
            await other.evaluate("window.dispatchEvent(new Event('online'))")
            await expect(copy).to_have_count(0)
            await expect(p.locator("iframe")).to_have_count(0)
            assert (await client.get(path + "/document", headers=viewer)).status_code == 404
        finally:
            await other.close()


@pytest.mark.parametrize(
    "case", ["member", "expired", "direct", "unavailable", "direct-unavailable"]
)
async def test_app_link_survives_sign_in_and_checks_access_before_showing_records(
    env, monkeypatch, case
):
    from urllib.parse import urlsplit

    from playwright.async_api import expect

    from octop.infra.auth.sso.service import SsoService
    from tests.integration.test_workspace_app_workflows_browser import (
        button,
        panel,
        publish,
        screenshot,
    )
    from tests.support.auth import create_user

    client, server, admin = env
    member = await create_user(client, admin, username="shift_reader")
    (
        await client.patch("/api/preferences", headers=member, json={"locale": "zh"})
    ).raise_for_status()
    key, path = await publish(env)
    if case.endswith("unavailable"):
        policy = {"revision": 0, "members": "none"}
        (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
    data = {"title": "交接验收样本", "owner": "周工", "due": "2031-02-28"}
    action = {"op": "insert", "table": "contracts", "data": data}
    body = {"version": 1, "action": action}
    (await client.post(path + "/runtime", headers=admin, json=body)).raise_for_status()

    # Simulate the identity provider response only. The application performs
    # its usual login, routing, permission checks and HTTP reads.
    async def exchange(self, code):
        assert code == "local-test"
        return server.user_manager.get("shift_reader")

    monkeypatch.setattr(SsoService, "exchange_login_code", exchange)
    async with dashboard(client, admin) as (page, _, _):
        status = await page.request.get("/api/setup/status")
        assert status.ok
        origin = urlsplit(status.url)
        site = f"{origin.scheme}://{origin.netloc}"
        token = {"name": "auth_token", "value": member["Authorization"].removeprefix("Bearer ")}
        tab = await page.context.browser.new_page(
            base_url=site,
            viewport={"width": 390, "height": 844},
            locale="zh-CN",
            storage_state={
                "cookies": [],
                "origins": [{"origin": site, "localStorage": [token]}] if case == "expired" else [],
            },
        )
        reads = []
        tab.on("request", lambda r: reads.append(r) if path + "/" in r.url else None)
        try:
            if case == "expired":
                await tab.route("**/api/auth/me", lambda r: r.fulfill(status=401, json={}), times=1)
            link = "/apps/" + key if case.startswith("direct") else "/sessions?apps=" + key
            await tab.goto(link, wait_until="domcontentloaded")
            await expect(tab.locator("input[name=username]")).to_be_visible(timeout=15000)
            assert not reads
            await tab.goto("/login/oidc/complete#code=local-test", wait_until="domcontentloaded")
            if case.endswith("unavailable"):
                hint = tab.get_by_text("请核对登录账号", exact=False)
                await expect(hint).to_be_visible(timeout=15000)
                await expect(panel(tab)).to_have_count(0)
                await expect(tab.get_by_text("合同履约看板", exact=True)).to_have_count(0)
                await expect(button(tab, "新建应用")).to_have_count(0)
                await expect(button(tab, "创建应用")).to_have_count(0)
                for label in ["重试", "返回应用列表" if case.startswith("direct") else "关闭"]:
                    target = await button(tab, label).bounding_box()
                    # Firefox may report 43.99997 for a 44 CSS pixel control.
                    assert target and round(min(target["height"], target["width"]), 3) >= 44
                assert not reads and data["title"] not in await tab.locator("body").inner_text()
                assert (await client.get(path + "/page", headers=member)).status_code == 404
                await screenshot(tab, "no-access-" + case)
                policy = {"revision": 1, "members": "none", "readers": ["shift_reader"]}
                (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
                await button(tab, "重试").click()
            view = panel(tab)
            await expect(view.get_by_text(data["title"], exact=True)).to_be_visible(timeout=18000)
            await expect(button(view, "新增记录")).to_have_count(0)
            await view.get_by_role("searchbox").fill("验收")
            await view.get_by_role("button", name="待处理").click(timeout=7500)
            await expect(view.locator("article")).to_have_count(1)
            assert not await tab.evaluate("sessionStorage.getItem('octop.bot.login-return')")
            if case == "member":
                await screenshot(tab, "signed-in")
            if case in {"member", "direct"}:
                copied = tab.url
                await tab.reload(wait_until="domcontentloaded")
                await expect(view.get_by_text(data["title"], exact=True)).to_be_visible(
                    timeout=12000
                )
                assert copied == site + link
                await button(view, "关闭").click()
                await expect(view).to_have_count(0)
                await expect(tab).to_have_url(site + ("/apps" if case == "direct" else "/sessions"))
                await tab.goto(copied, wait_until="domcontentloaded")
                await expect(view.get_by_text(data["title"], exact=True)).to_be_visible(
                    timeout=12000
                )
            if case == "member":
                # Defer the tour for this visit only. Do not mark it completed.
                await tab.goto("/chat", wait_until="domcontentloaded")
                await expect(tab.get_by_text("欢迎使用 Oteam", exact=True)).to_be_visible(
                    timeout=15000
                )
        finally:
            await tab.close()


async def test_sessions_keeps_templates_discoverable_after_the_first_app(env):
    from playwright.async_api import expect

    client, _, auth = env
    body = {
        "title": "项目台账",
        "brief": "跟进项目",
        "template": "blank",
        "audience": "internal",
        "html": "<h1>项目台账</h1>",
    }
    (await client.post("/api/workspace-apps", headers=auth, json=body)).raise_for_status()
    async with dashboard(client, auth, sandboxed_frames=True) as (page, _, sent):
        await page.set_viewport_size({"width": 320, "height": 568})
        await page.goto("/sessions", wait_until="domcontentloaded")
        await page.locator('button[aria-label="应用"]:not([data-nav-key]):visible').click()
        dialog = page.locator("dialog[open]")
        await dialog.get_by_role("button", name="新建应用", exact=True).click()
        await expect(dialog.get_by_text("选择应用模板", exact=True)).to_be_visible()
        await expect(dialog.get_by_role("button", name="空白应用")).to_be_enabled()
        tracker = dialog.get_by_text("合同履约看板", exact=True)
        await expect(tracker).to_be_in_viewport(ratio=0.98)
        if folder := os.environ.get("OTEAM_RECEIPT_EVIDENCE"):
            await page.screenshot(path=Path(folder) / "app-repeat-templates.png")
        await tracker.click()
        await expect(dialog.get_by_label("应用名称")).to_have_value("合同履约看板")
        await dialog.get_by_role("button", name="创建并试用", exact=True).click()
        preview = page.get_by_role("complementary", name="应用预览")
        await expect(preview.get_by_role("button", name="新增记录")).to_be_enabled()
        assert not sent


async def test_lost_receipt_and_another_editor_removed_the_record(env):
    from playwright.async_api import expect

    from tests.integration.test_workspace_app_workflows_browser import button, panel, publish
    from tests.support.auth import create_user

    client, _, admin = env
    writer = await create_user(client, admin, username="writer")
    key, path = await publish(env)
    policy = {"revision": 0, "members": "none", "writers": ["writer"]}
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
    attempts = []

    async def records():
        result = await client.post(
            path + "/runtime",
            headers=admin,
            json={"version": 1, "action": {"op": "list", "table": "contracts"}},
        )
        return result.raise_for_status().json()["rows"]

    async def drop_first(route):
        action = route.request.post_data_json["action"]
        if action["op"] == "insert":
            attempts.append(action["request_id"])
            if len(attempts) == 1:
                response = await route.fetch()
                assert response.status == 200
                return await route.abort("failed")
        await route.continue_()

    async with dashboard(client, admin) as (page, _, sent):
        await page.route("**" + path + "/runtime", drop_first)
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "新增记录").click()
        dialog = p.get_by_role("dialog")
        await dialog.get_by_label("合同名称").fill("待核对的采购合同")
        await dialog.get_by_label("到期日").fill("2030-01-09")
        await button(dialog, "保存记录").click()
        await expect(dialog.get_by_role("alert")).to_contain_text("重试保存")
        row = (await records())[0]
        action = {"op": "delete", "table": "contracts", "id": row["id"], "revision": 1}
        (
            await client.post(
                path + "/runtime", headers=writer, json={"version": 1, "action": action}
            )
        ).raise_for_status()
        await button(dialog, "保存记录").click()
        try:
            await expect(dialog.get_by_role("alert")).to_contain_text("未找到上次提交")
        finally:
            if folder := os.environ.get("OTEAM_RECEIPT_EVIDENCE"):
                await page.screenshot(path=Path(folder) / "app-retry-removed.png")
        assert await records() == []
        await expect(dialog.get_by_label("合同名称")).to_have_value("待核对的采购合同")
        await dialog.get_by_label("合同名称").press("Enter")
        assert await records() == []
        await button(dialog, "另存为新记录").click()
        await expect(dialog).to_have_count(0)
        saved = await records()
        assert len(saved) == 1 and not sent
        stale = {
            "op": "update",
            "table": "contracts",
            "id": row["id"],
            "revision": 1,
            "data": {"title": "另一页保留的旧修改"},
        }
        response = await client.post(
            path + "/runtime", headers=writer, json={"version": 1, "action": stale}
        )
        assert response.status_code == 409
        assert saved[0]["id"] != row["id"] and await records() == saved
        assert len(attempts) == 3 and attempts[0] == attempts[1] != attempts[2]
