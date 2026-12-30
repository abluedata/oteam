"""Browser checks for real work across app owners, editors and read-only members."""

import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from tests.integration.test_chat_switch_browser import dashboard
from tests.support.auth import create_user, ensure_users

pytestmark = [
    pytest.mark.skipif(
        not os.environ.get("OTEAM_CHAT_BROWSER"),
        reason="build dashboard and set OTEAM_CHAT_BROWSER",
    ),
    pytest.mark.usefixtures("isolated_app_sessions"),
]

BOARD = """<script type="application/json" id="oteam-board">
{"table":"contracts","label":"合同名称","blocks":[
  {"type":"Heading","text":"合同履约看板"},
  {"type":"Summary","text":"履约概览"},
  {"type":"Records","text":"跟进清单"},
  {"type":"Source","text":"数据源快照"},
  {"type":"Events","text":"接入事件"}
]}
</script>"""


async def publish(env, *, template="tracker", html=BOARD, pending=False):
    client, _, admin = env[:3]
    root = "/api/workspace-apps"
    body = {
        "title": "合同履约看板",
        "brief": "跟进履约",
        "template": template,
        "audience": "internal",
        "html": html,
    }
    key = (await client.post(root, headers=admin, json=body)).raise_for_status().json()["id"]
    path = f"{root}/{key}"
    for action in [
        {"action": "submit", "version": 0, "expected": html},
        {"action": "approve", "version": 1},
    ]:
        if pending and action["action"] == "approve":
            break
        (await client.post(path + "/actions", headers=admin, json=action)).raise_for_status()
    return key, path


def button(container, name):
    return container.get_by_role("button", name=name, exact=True)


def panel(page):
    return page.get_by_role("complementary", name="应用预览")


async def screenshot(target, name):
    if folder := os.environ.get("OTEAM_RECEIPT_EVIDENCE"):
        await target.screenshot(path=Path(folder) / f"app-{name}.png")


async def member_page(page, client, auth):
    prefs = {"locale": "zh", "onboarding_completed": True}
    (await client.patch("/api/preferences", headers=auth, json=prefs)).raise_for_status()
    url = urlsplit(page.url)
    origin = f"{url.scheme}://{url.netloc}"
    token = auth["Authorization"].removeprefix("Bearer ")
    return await page.context.browser.new_page(
        base_url=origin,
        viewport={"width": 390, "height": 844},
        locale="zh-CN",
        storage_state={
            "cookies": [],
            "origins": [
                {"origin": origin, "localStorage": [{"name": "auth_token", "value": token}]}
            ],
        },
    )


@pytest.mark.parametrize("entry", ["apps", "sessions"])
async def test_mobile_template_trial_stays_in_place_and_guards_input(env, entry):
    from playwright.async_api import expect

    client, _, admin = env
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        compact = entry == "apps"
        await page.set_viewport_size(
            {"width": 320 if compact else 390, "height": 568 if compact else 844}
        )
        await page.goto("/" + entry, wait_until="domcontentloaded")
        if entry == "sessions":
            await page.locator('button[aria-label="应用"]:not([data-nav-key]):visible').click()
        await page.get_by_text("合同履约看板", exact=True).first.click()
        await screenshot(page, f"trial-{entry}")
        for name in ("创建并试用", "AI 定制"):
            await expect(button(page, name)).to_be_in_viewport(ratio=0.98)
        dialog = page.locator("dialog[open]")
        brief = dialog.get_by_label("想做一个什么样的应用")
        await expect(brief).to_be_in_viewport(ratio=0.98)
        assert await brief.evaluate("""el => {
            const b = el.getBoundingClientRect();
            return document.elementFromPoint(b.left + 8, b.bottom - 5) === el;
        }""")
        await page.keyboard.press("Tab")
        assert await dialog.evaluate("d => d.contains(document.activeElement)")
        title = dialog.get_by_label("应用名称")
        await title.fill("仓储合同跟进")
        page.once("dialog", lambda prompt: prompt.dismiss())
        if compact:
            choice = dialog.get_by_label("选择起始模板")
            await choice.select_option("revenue")
            await expect(choice).to_have_value("tracker")
        else:
            await button(dialog, "换一个例子").click()
        await expect(title).to_have_value("仓储合同跟进")
        await button(page, "创建并试用").click()
        p = panel(page)
        await expect(button(p, "新增记录")).to_be_visible(timeout=15000)
        assert urlsplit(page.url).path == "/" + entry
        await expect(p.get_by_text("草稿试用", exact=False)).to_be_visible()
        await screenshot(p, f"trial-open-{entry}")
        if compact:
            await button(p, "粘贴表格").click()
            field = p.get_by_label("表格内容")
            await field.fill(
                "仓储租赁测试\t朱明\t2030/1/1\t已完成\n采购条款\t张女士\t2030-01-02\t待处理"
            )
            action = button(p, "确认导入 2 条")
            await expect(action).to_be_enabled()
            await expect(action).to_be_in_viewport(ratio=0.98)
            await screenshot(page, "small-import")
            await field.fill("")
            await button(p, "取消").click()
        await button(p, "新增记录").click()
        await expect(p.get_by_label("合同名称")).to_be_focused()
        await p.get_by_label("合同名称").fill("新合同")
        page.once("dialog", lambda dialog: dialog.dismiss())
        await page.keyboard.press("Escape")
        await expect(p.get_by_label("合同名称")).to_have_value("新合同")
        await p.get_by_label("到期日").fill("2030-10-08")
        await button(p, "保存记录").click()
        await expect(p.get_by_text("新合同", exact=True)).to_be_visible()
        apps = (await client.get("/api/workspace-apps", headers=admin)).json()["apps"]
        assert len(apps) == 1 and apps[0]["version"] == 0 and not sent


async def test_member_pastes_200_rows_reader_sees_all_pages_then_loses_access(env):
    from playwright.async_api import expect

    client, _, admin = env
    users = await ensure_users(client, admin, "writer", "reader")
    key, path = await publish(env)
    policy = {"members": "none", "writers": ["writer"], "readers": ["reader"], "revision": 0}
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
    async with dashboard(client, users["writer"], sandboxed_frames=True) as (page, _, sent):
        page.set_default_timeout(15000)
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "粘贴表格").click()
        content = "合同名称\t负责人\t到期日\t状态\n" + "\n".join(
            f"仓储合同 {i:03}\t陈华\t2030/4/5\t" + ("已完成" if i % 5 == 0 else "待处理")
            for i in range(1, 201)
        )
        field = p.get_by_label("表格内容")
        await field.fill(content.replace("2030/4/5", "2030-02-30", 1))
        await expect(p.get_by_role("alert")).to_contain_text("第 2 行")
        await expect(p.get_by_role("button", name="确认导入")).to_be_disabled()
        await field.fill(content)
        await screenshot(page, "import-preview")
        await button(p, "确认导入 200 条").click()
        await expect(p.get_by_text("200", exact=True)).to_be_visible()
        await expect(p.get_by_text("40", exact=True)).to_be_visible()
        await expect(p.locator("article")).to_have_count(20)
        await button(p, "下一页").click()
        await expect(p.locator("article").first).to_contain_text("仓储合同 021")
        await p.get_by_role("searchbox").fill("200")
        await expect(p.locator("article")).to_have_count(1)
        await expect(p.locator("article")).to_contain_text("仓储合同 200")
        await button(p, "粘贴表格").click()
        await field.fill(content)
        await expect(p.get_by_text("跳过 200 条", exact=False)).to_be_visible()
        await expect(button(p, "确认导入 0 条")).to_be_disabled()
        await field.fill("")
        await button(p, "取消").click()

        reader = await member_page(page, client, users["reader"])
        try:
            await reader.goto("/sessions?apps=" + key, wait_until="domcontentloaded")
            rp = panel(reader)
            await expect(rp.get_by_text("共享数据 · 只读", exact=True)).to_be_visible(timeout=16000)
            await expect(rp.get_by_text("200", exact=True)).to_be_visible()
            await expect(button(rp, "粘贴表格")).to_have_count(0)
            await expect(button(rp, "编辑记录")).to_have_count(0)
            await rp.get_by_role("searchbox").fill("200")
            await expect(rp.locator("article")).to_contain_text("仓储合同 200")
            await screenshot(rp, "reader-200")
            policy.update(revision=1, readers=[])
            (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
            await expect(rp.get_by_role("alert")).to_be_visible(timeout=18000)
            await expect(rp.locator("article")).to_have_count(0)
            assert (await client.get(path + "/page", headers=users["reader"])).status_code == 404
        finally:
            await reader.close()
        assert not sent


async def test_input_survives_failed_poll_and_lost_acknowledgment(env):
    from playwright.async_api import expect

    client, _, admin = env
    key, path = await publish(env)
    # A service worker can consume the request before Playwright injects the outage.
    async with dashboard(client, admin) as (page, _, sent):
        outage = False
        attempts = []

        async def interrupt(route):
            action = route.request.post_data_json["action"]
            if action["op"] == "changes" and outage:
                await route.fulfill(status=503, json={})
                return
            if action["op"] == "insert":
                attempts.append(action["request_id"])
                if len(attempts) == 1:
                    response = await route.fetch()
                    assert response.status == 200
                    await route.abort("failed")
                    return
            await route.continue_()

        await page.route("**" + path + "/runtime", interrupt)
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "新增记录").click()
        field = p.get_by_label("合同名称")
        await field.fill("未保存的工程合同")
        await p.get_by_label("到期日").fill("2030-10-08")
        outage = True
        dialog = p.get_by_role("dialog")
        await expect(dialog.get_by_role("alert")).to_contain_text("自动重试", timeout=16000)
        await expect(button(dialog, "保存记录")).to_be_disabled()
        await screenshot(page, "outage")
        outage = False
        await expect(button(dialog, "保存记录")).to_be_enabled(timeout=16000)
        await expect(field).to_have_value("未保存的工程合同")
        await button(dialog, "保存记录").click()
        await expect(dialog.get_by_role("alert")).to_contain_text("重试保存")
        await button(dialog, "保存记录").click()
        await expect(dialog).to_have_count(0)
        assert len(attempts) == 2 and attempts[0] == attempts[1]
        results = await client.post(
            path + "/runtime",
            headers=admin,
            json={"version": 1, "action": {"op": "list", "table": "contracts"}},
        )
        assert len(results.json()["rows"]) == 1 and not sent


async def test_second_admin_changing_access_invalidates_review(env):
    from playwright.async_api import expect

    client, _, admin = env
    other = await create_user(client, admin, username="reviewer", role="admin")
    key, path = await publish(env, pending=True)
    (
        await client.put(path + "/access", headers=other, json={"members": "none", "revision": 0})
    ).raise_for_status()
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "审核 v1").click()
        await expect(p.get_by_text("其他成员不可见", exact=False)).to_be_visible()
        await screenshot(page, "review")
        (
            await client.put(
                path + "/access", headers=other, json={"members": "write", "revision": 1}
            )
        ).raise_for_status()
        await button(p, "通过并上架").click()
        await expect(p.get_by_role("alert")).to_contain_text("重新核对访问范围")
        info = (await client.get("/api/workspace-apps", headers=admin)).json()["apps"][0]
        assert info["pending_version"] == 1 and not info["version"]
        await button(p, "审核 v1").click()
        await expect(p.get_by_text("其他成员可编辑", exact=False)).to_be_visible()
        await button(p, "通过并上架").click()
        await expect(button(p, "暂停访问")).to_be_visible()
        assert not sent


async def test_two_editors_compare_before_combining_independent_changes(env):
    from playwright.async_api import expect

    client, _, admin = env
    writer = await create_user(client, admin, username="writer")
    key, path = await publish(env)
    (
        await client.put(
            path + "/access",
            headers=admin,
            json={"members": "none", "writers": ["writer"], "revision": 0},
        )
    ).raise_for_status()
    record = {"title": "租赁合同", "owner": "陈华", "due": "2030-01-01", "done": False}
    action = {"op": "insert", "table": "contracts", "data": record}
    (
        await client.post(path + "/runtime", headers=admin, json={"version": 1, "action": action})
    ).raise_for_status()
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "编辑记录").click()
        other = await member_page(page, client, writer)
        try:
            await other.goto("/apps/" + key, wait_until="domcontentloaded")
            wp = panel(other)
            await button(wp, "编辑记录").click()
            await wp.get_by_label("负责人", exact=True).fill("李晴")
            await p.get_by_label("合同名称").fill("北区仓储合同")
            await button(p, "保存记录").click()
            await expect(p.locator("article")).to_contain_text("北区仓储合同")
            await expect(wp.get_by_text("另一位成员已更新这条记录")).to_be_visible(timeout=17000)
            await expect(wp.get_by_label("负责人", exact=True)).to_have_value("李晴")
            await expect(wp.get_by_label("合同名称")).to_have_value("北区仓储合同")
            await screenshot(other, "conflict")
            await button(wp, "保存我的修改").click()
            await expect(wp.locator("article")).to_contain_text("李晴")
            state = (
                await client.post(
                    path + "/runtime",
                    headers=admin,
                    json={"version": 1, "action": {"op": "list", "table": "contracts"}},
                )
            ).json()["rows"]
            assert len(state) == 1 and state[0]["revision"] == 3
            assert state[0]["data"] == {**record, "owner": "李晴", "title": "北区仓储合同"}
        finally:
            await other.close()
        assert not sent


async def test_html_app_closes_on_loss_of_access(env):
    from playwright.async_api import expect

    client, _, admin = env
    reader = await create_user(client, admin, username="reader")
    html = "<h3>内部采购数据</h3>"
    key, path = await publish(env, template="blank", html=html)
    async with dashboard(client, reader, sandboxed_frames=True) as (page, _, sent):
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        selector = 'iframe[title="合同履约看板"]'
        await expect(page.frame_locator(selector).get_by_text("内部采购数据")).to_be_visible(
            timeout=16000
        )
        (
            await client.put(
                path + "/access", headers=admin, json={"revision": 0, "members": "none"}
            )
        ).raise_for_status()
        assert (await client.get(path + "/page", headers=reader)).status_code == 404
        await expect(page.locator(selector)).to_have_count(0, timeout=17000)
        assert not sent


async def test_expert_sends_only_reviewed_data_and_pausing_closes_an_unsent_prompt(
    env_with_agent, monkeypatch
):
    from playwright.async_api import expect

    client, server, admin, agent = env_with_agent
    key, path = await publish(env_with_agent)
    (
        await client.put(path + "/access", headers=admin, json={"revision": 0, "agent": True})
    ).raise_for_status()
    data = {
        "title": "待确认仓储合同",
        "owner": "林一",
        "due": "2025-01-01",
        "other": "财务系统内部标记",
    }
    (
        await client.post(
            path + "/runtime",
            headers=admin,
            json={"version": 1, "action": {"op": "insert", "table": "contracts", "data": data}},
        )
    ).raise_for_status()
    seen = []

    async def answer(request):
        seen.append(request)
        yield {"type": "token", "node": "agent", "content": "请核对交期"}

    monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(agent), "stream", answer)
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "请专家分析").click()
        modal = page.get_by_role("dialog", name="请专家分析")
        await expect(modal).to_be_visible()
        question = modal.get_by_role("textbox")
        message = await question.input_value()
        assert "财务系统内部标记" not in message and "待确认仓储合同" in message
        await modal.get_by_role("combobox").select_option(agent)
        await question.fill("请分析这条已去除姓名的记录")
        await screenshot(page, "expert-review")
        assert not seen
        async with page.expect_request("**" + path + "/ask") as captured:
            await button(modal, "确认发送").click()
        assert (await captured.value).post_data_json["prompt"] == "请分析这条已去除姓名的记录"
        await expect(p.get_by_text("请核对交期")).to_be_visible()
        await button(p, "请专家分析").click()
        await modal.get_by_role("combobox").select_option(agent)
        (
            await client.post(
                path + "/actions", headers=admin, json={"action": "pause", "version": 1}
            )
        ).raise_for_status()
        await expect(modal).to_have_count(0, timeout=17000)
        await expect(p.locator("article")).to_have_count(0)
        assert len(seen) == 1 and not sent


async def test_member_creates_draft_admin_limits_audience_then_members_follow_share_link(env):
    from playwright.async_api import expect

    client, _, admin = env
    users = await ensure_users(client, admin, "maker", "operator", "auditor", "outsider")
    maker = users["maker"]
    async with dashboard(client, maker, sandboxed_frames=True) as (page, _, sent):
        page.set_default_timeout(16000)
        await page.goto("/apps", wait_until="domcontentloaded")
        await page.get_by_text("合同履约看板", exact=True).first.click()
        await page.get_by_label("应用名称", exact=True).fill("采购履约与验收")
        await button(page, "创建并试用").click()
        p = panel(page)
        await button(p, "新增记录").click()
        await p.get_by_label("合同名称").fill("仅试用合同")
        await p.get_by_label("到期日").fill("2031-04-12")
        await button(p, "保存记录").click()
        await expect(p.get_by_text("仅试用合同", exact=True)).to_be_visible()
        await button(p, "提交上架").click()
        await button(p, "提交上架").click()
        await expect(p.get_by_text("版本 v1 正在等待", exact=False)).to_be_visible()
        assert not await button(p, "审核 v1").count()
        assert not await button(p, "权限与接入").count()
        app = (await client.get("/api/workspace-apps", headers=maker)).json()["apps"][0]
        key = app["id"]
        path = "/api/workspace-apps/" + key
        reviewer = await member_page(page, client, admin)
        reviewer.set_default_timeout(14000)
        await reviewer.goto("/apps", wait_until="domcontentloaded")
        await reviewer.get_by_text("采购履约与验收", exact=True).first.click()
        rp = panel(reviewer)
        await button(rp, "审核 v1").click()
        await button(rp, "权限与接入").click()
        await rp.get_by_label("其他成员").select_option("none")
        await rp.get_by_label("可编辑账号").click()
        await expect(rp.locator("datalist option[value=operator]").first).to_have_count(1)
        await rp.get_by_label("可编辑账号").fill("operator")
        await rp.get_by_label("只读账号").fill("auditor")
        await button(rp, "保存").click()
        await expect(rp.get_by_text("已保存权限与接入设置")).to_be_visible()
        await button(rp, "返回").click()
        await button(rp, "审核 v1").click()
        await expect(rp.get_by_text("单独授权 1 人可编辑，1 人只读。", exact=False)).to_be_visible()
        await screenshot(reviewer, "approval-audience")
        await button(rp, "通过并上架").click()
        await expect(button(rp, "暂停访问")).to_be_visible()
        await button(rp, "分享应用").click()
        link = await rp.locator("input[readonly]").input_value()
        link = urlsplit(link)
        assert link.query == "apps=" + key
        assert (await client.get(path + "/page", headers=users["outsider"])).status_code == 404
        watcher = await member_page(page, client, users["auditor"])
        writer = await member_page(page, client, users["operator"])
        for target in (writer, watcher):
            target.set_default_timeout(15000)
            await target.goto(link.path + "?" + link.query, wait_until="domcontentloaded")
            await expect(panel(target).get_by_text("还没有记录")).to_be_visible(timeout=16000)
            assert not await panel(target).get_by_text("仅试用合同").count()
        op = panel(writer)
        await button(op, "新增记录").click()
        await op.get_by_label("合同名称").fill("冷链设备采购")
        await op.get_by_label("负责人", exact=True).fill("王经理")
        await op.get_by_label("到期日").fill("2025-11-03")
        await button(op, "保存记录").click()
        await expect(op.get_by_text("冷链设备采购", exact=True)).to_be_visible()
        await watcher.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(panel(watcher).get_by_text("冷链设备采购", exact=True)).to_be_visible(
            timeout=16000
        )
        await expect(button(panel(watcher), "编辑记录")).to_have_count(0)
        await screenshot(watcher, "member-link")
        await button(op, "完成").click()
        await expect(button(op, "重开")).to_be_visible()
        await watcher.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(panel(watcher).locator("article")).to_contain_text("已完成", timeout=16000)
        assert not sent
        for target in (watcher, writer, reviewer):
            await target.close()


@pytest.mark.parametrize("same_table", [True, False])
async def test_release_during_edit_rechecks_the_table_and_does_not_bypass_revocation(
    env, same_table
):
    from playwright.async_api import expect

    client, _, admin = env
    member = await create_user(client, admin, username="operator")
    key, path = await publish(env)
    policy = {"revision": 0, "members": "none", "writers": ["operator"]}
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
    async with dashboard(client, member, sandboxed_frames=True) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "新增记录").click()
        dialog = p.get_by_role("dialog")
        await dialog.get_by_label("合同名称").fill("待续签租赁")
        await dialog.get_by_label("到期日").fill("2031-06-08")
        updated = BOARD.replace('"blocks":[', '"blocks":[{"type":"Note","text":"第二版已启用"},')
        if not same_table:
            updated = updated.replace('"contracts"', '"bids"')
        draft = {"html": updated, "expected": BOARD}
        (await client.put(path + "/draft", headers=admin, json=draft)).raise_for_status()
        for action in [
            {"action": "submit", "version": 1, "expected": updated},
            {"action": "approve", "version": 2},
        ]:
            (await client.post(path + "/actions", headers=admin, json=action)).raise_for_status()
        await page.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(dialog.get_by_role("alert")).to_contain_text("v2")
        await expect(dialog.get_by_label("合同名称")).to_have_value("待续签租赁")
        await expect(button(dialog, "保存记录")).to_be_disabled()
        switch = button(dialog, "保留输入并切换")
        if same_table:
            await screenshot(page, "switch-release")
            await switch.click()
            await expect(dialog.get_by_label("合同名称")).to_have_value("待续签租赁")
            await expect(dialog.get_by_label("到期日")).to_have_value("2031-06-08")
            await button(dialog, "保存记录").click()
            await expect(p.get_by_text("待续签租赁", exact=True)).to_be_visible()
            await expect(p.get_by_text("第二版已启用")).to_be_visible()
        else:
            await expect(switch).to_have_count(0)
            await expect(dialog.get_by_role("alert")).to_contain_text("先复制")
            await screenshot(page, "changed-table")
            policy.update(revision=1, writers=[])
            (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
            await page.evaluate("window.dispatchEvent(new Event('online'))")
            await expect(dialog).to_have_count(0)
            await expect(p.get_by_role("alert")).to_contain_text("无法访问")
            for table in ("contracts", "bids"):
                body = {"version": 2, "action": {"op": "list", "table": table}}
                assert not (await client.post(path + "/runtime", headers=admin, json=body)).json()[
                    "rows"
                ]
        assert not sent


@pytest.mark.parametrize(
    "title", ["营收大盘", "代码与发版看板", "竞品与舆情雷达", "反馈表单", "作品展示", "事件接入"]
)
async def test_direct_trial(env, title):
    from playwright.async_api import expect

    client, _, admin = env
    async with dashboard(client, admin, sandboxed_frames=True) as (page, _, sent):
        page.set_default_timeout(16000)
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps", wait_until="domcontentloaded")
        outside = title in ("反馈表单", "作品展示", "事件接入")
        if outside:
            await page.get_by_role("button", name="对外").first.click()
        await page.get_by_text(title, exact=True).first.click()
        if outside:
            await page.get_by_label("想做一个什么样的应用").fill("这段制作要求仅供内部使用")
        intro = "仓储交接手册 <试用版> & 验收清单"
        if title == "作品展示":
            await page.get_by_label("作品介绍（上架后公开）").fill(intro)
        await button(page, "创建并试用").click()
        p = panel(page)
        frame = p.frame_locator(f'iframe[title="{title}"]')
        await expect(frame.get_by_role("heading", name=title, exact=True)).to_be_visible(
            timeout=12000
        )
        await expect(p.locator('[aria-busy="false"] > iframe')).to_be_visible()
        await screenshot(page, "trial-" + title)
        assert not sent
        info = (await client.get("/api/workspace-apps", headers=admin)).json()["apps"]
        assert len(info) == 1 and not info[0]["version"]
        if outside:
            assert (await frame.locator("body").evaluate("()=>typeof window.oteam")) == "undefined"
            if title == "反馈表单":
                submissions = []
                page.on(
                    "request",
                    lambda r: submissions.append(r) if r.url.endswith("/feedback") else None,
                )
                field = p.get_by_label("你的反馈")
                await field.fill("这段试填不应进入收件箱")
                await button(p, "模拟提交").click()
                await expect(p.get_by_role("status")).to_contain_text("未发送")
                await button(p, "再次试填").click()
                await expect(field).to_have_value("")
                path = "/api/workspace-apps/" + info[0]["id"] + "/events"
                assert not submissions and not (await client.get(path, headers=admin)).json()
                return
            for action in ("提交上架", "提交上架", "审核 v1", "通过并上架"):
                await button(p, action).click()
            await expect(button(p, "暂停访问")).to_be_visible()
            key = info[0]["id"]
            if title == "事件接入":
                endpoint = f"/api/workspace-apps/{key}/events"
                event = {"message": "内部告警内容", "request_id": "a" * 32, "version": 1}
                assert (await client.post(endpoint, json=event)).status_code == 401
                for _ in range(2):
                    (await client.post(endpoint, headers=admin, json=event)).raise_for_status()
                await button(p, "收件箱").click()
                await expect(p.get_by_text("内部告警内容", exact=True)).to_have_count(1)
            guest = await page.context.browser.new_page(viewport={"width": 390, "height": 844})
            origin = urlsplit(page.url)
            try:
                await guest.goto(f"{origin.scheme}://{origin.netloc}/share/apps/{key}")
                html = guest.frame_locator("iframe")
                await expect(html.get_by_role("heading", name=title)).to_be_visible()
                await expect(guest.locator('[aria-busy="false"] > iframe')).to_be_visible()
                src = await guest.locator("iframe").get_attribute("srcdoc")
                assert src and "内部告警内容" not in src and "这段制作要求" not in src
                if title == "作品展示":
                    await expect(html.get_by_text(intro, exact=True)).to_be_visible()
                    await screenshot(guest, "public-showcase")
            finally:
                await guest.close()
            return
        trigger = frame.get_by_text("导入我的数据")
        await expect(frame.locator("#apply")).to_be_enabled()
        await expect(trigger).to_be_in_viewport(ratio=0.98)
        await trigger.click()
        await expect(frame.locator("#editor")).to_have_attribute("open", "")
        if title == "营收大盘":
            data = "日期\t营收\t退款金额\n2030-05-01\t1,000.50\t120\n2030-05-02\t2,000.00\t20"
        else:
            data = "名称\t说明\t关注级别\n测试\t客户提醒,尽快处理\t1"
        entry = frame.locator("#source")
        await entry.fill(data)
        if title == "营收大盘":
            assert await entry.evaluate(
                "el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1"
            )
        await button(frame, "保存并更新").click()
        await expect(frame.locator("#badge")).to_have_text("我的数据")
        await screenshot(page, "import-" + title)
        if title == "营收大盘":
            await expect(frame.locator("#stats")).to_contain_text("3,000.5")
            await entry.fill("2030-02-29,123,8")
            await button(frame, "保存并更新").click()
            await expect(frame.locator("#status")).to_contain_text("第 1 行")
            await expect(frame.locator("#stats")).to_contain_text("3,000.5")
            page.once("dialog", lambda dialog: dialog.accept())
        async with page.expect_response("**/document") as reloaded:
            await button(p, "刷新").click()
        assert (await reloaded.value).ok
        await expect(frame.locator("#badge")).to_have_text("我的数据")
        if title == "营收大盘":
            await expect(frame.locator("#stats")).to_contain_text("3,000.5")
        else:
            await expect(frame.locator("#rows")).to_contain_text("客户提醒,尽快处理")
            await frame.get_by_text("导入我的数据").click()
            await button(frame, "保存并更新").click()
            await expect(frame.locator("#status")).to_contain_text("已保存")


async def test_source_distinguishes_first_failure_valid_rows_and_stale_snapshot(env, monkeypatch):
    import time

    import httpx
    from playwright.async_api import expect

    from octop.infra.workspace_apps import sources

    client, _, admin = env
    key, path = await publish(env)
    viewer = await create_user(client, admin, username="viewer")
    current = int(time.time()) - 240
    status = 503
    payload = []

    async def reply(*args, **kwargs):
        assert kwargs["headers"]["Authorization"] == "Bearer fake-access"
        return httpx.Response(status, json=payload)

    monkeypatch.setattr(sources, "safe_request", reply)
    monkeypatch.setattr(sources, "now_ts", lambda: current)
    policy = {
        "revision": 0,
        "members": "read",
        "url": "https://api.example.org/orders",
        "token": "fake-access",
    }
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()

    async def sync():
        response = await client.post(path + "/sync", headers=admin, json={"version": 1})
        assert response.is_success == (status == 200)

    await sync()
    async with dashboard(client, viewer, sandboxed_frames=True) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await expect(p.get_by_text("不含数据源记录", exact=False)).to_be_visible(timeout=15000)
        await screenshot(page, "first-source-error")
        current += 61
        status = 200
        payload = [
            {"id": "1001", "title": "待追踪合同", "owner": "林小明", "due": "2024-05-06"},
            {"id": "1001", "title": "变更后合同", "owner": "林小明", "due": "2032-05-06"},
            {"id": "1001", "title": "错误日期合同", "due": "2035-02-29"},
        ]
        await sync()
        await page.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(p.get_by_text("数据更新于", exact=False)).to_be_visible()
        await expect(p.get_by_text("未计入汇总", exact=False)).to_be_visible()
        await expect(p.get_by_text("业务编号重复", exact=False)).to_be_visible()
        current += 61
        status = 503
        await sync()
        await page.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(p.get_by_text("仍显示", exact=False)).to_be_visible()
        await expect(p.locator("article")).to_have_count(1)
        await expect(p.locator("article")).to_contain_text("变更后合同")
        await screenshot(page, "stale-source")
        text = await p.inner_text()
        assert "fake-access" not in text and "api.example.org" not in text
        assert not sent


async def test_adjust_after_response_lost(env):
    from playwright.async_api import expect

    client, _, admin = env
    writer = await create_user(client, admin, username="writer")
    key, path = await publish(env)
    policy = {"revision": 0, "members": "none", "writers": ["writer"]}
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()
    # A service worker can consume the request before Playwright injects the outage.
    async with dashboard(client, admin) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        attempts = []

        async def uncertain(route):
            action = route.request.post_data_json["action"]
            if action["op"] == "insert":
                attempts.append(action["request_id"])
                if len(attempts) == 1:
                    response = await route.fetch()
                    assert response.status == 200
                    return await route.abort("failed")
            await route.continue_()

        await page.route("**" + path + "/runtime", uncertain)
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "新增记录").click()
        dialog = p.get_by_role("dialog")
        await dialog.get_by_label("合同名称").fill("修正金额的合同")
        await dialog.get_by_label("负责人", exact=True).fill("初始经办人")
        await dialog.get_by_label("到期日").fill("2031-03-04")
        await button(dialog, "保存记录").click()
        await expect(dialog.get_by_role("alert")).to_contain_text("重试保存")
        original = (
            await client.post(
                path + "/runtime",
                headers=writer,
                json={"version": 1, "action": {"op": "list", "table": "contracts"}},
            )
        ).json()["rows"][0]
        action = {
            "op": "update",
            "table": "contracts",
            "id": original["id"],
            "revision": original["revision"],
            "data": {**original["data"], "owner": "新经办人"},
        }
        (
            await client.post(
                path + "/runtime", headers=writer, json={"version": 1, "action": action}
            )
        ).raise_for_status()
        await dialog.get_by_label("合同名称").fill("修订后的合同")
        await button(dialog, "保存记录").click()
        await expect(dialog.get_by_text("已找到上次保存的记录")).to_be_visible()
        await expect(dialog.get_by_label("负责人", exact=True)).to_have_value("新经办人")
        await screenshot(page, "reconcile")
        await button(dialog, "保存我的修改").click()
        await expect(p.locator("article")).to_have_count(1)
        await expect(p.get_by_text("修订后的合同", exact=True)).to_be_visible()
        await expect(p.locator("article")).to_contain_text("新经办人")
        saved = (
            await client.post(
                path + "/runtime",
                headers=writer,
                json={"version": 1, "action": {"op": "list", "table": "contracts"}},
            )
        ).json()["rows"]
        assert len(saved) == 1 and saved[0]["id"] == original["id"] and saved[0]["revision"] == 3
        assert len(attempts) == 2 and attempts[0] == attempts[1] and not sent


async def test_import_does_not_swap_contracts_when_a_member_or_event_changes_the_preview(env):
    from playwright.async_api import expect

    client, _, admin = env
    user = (await ensure_users(client, admin, "writer"))["writer"]
    key, path = await publish(env)
    policy = {"members": "none", "writers": ["writer"], "revision": 0, "ingest": True}
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()

    async def runtime(op, **values):
        req = {"version": 1, "action": {"op": op, "table": "contracts", **values}}
        return (
            (await client.post(path + "/runtime", headers=admin, json=req))
            .raise_for_status()
            .json()["rows"]
        )

    one = {"title": "一号标段", "due": "2030-11-02", "owner": "陈华"}
    two = {**one, "title": "二号标段"}
    saved = (await runtime("insert", data=one))[0]
    async with dashboard(client, user) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await button(p, "粘贴表格").click(timeout=15000)
        dialog = p.get_by_role("dialog")
        field = dialog.get_by_label("表格内容")
        content = "一号标段\t陈华\t2030-11-02\n二号标段\t陈华\t2030-11-02"
        await field.fill(content)
        await expect(dialog.get_by_role("table")).to_contain_text("二号标段")
        submit = button(dialog, "确认导入 1 条")
        await expect(submit).to_be_enabled()
        await screenshot(page, "paste-before-change")
        await runtime("update", id=saved["id"], revision=1, data=two)
        await page.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(button(dialog, "重新预览")).to_be_visible()
        await expect(submit).to_be_disabled()
        await expect(field).to_have_value(content)
        await screenshot(page, "paste-stale")
        await button(dialog, "重新预览").click()
        await expect(dialog.get_by_role("table")).to_contain_text("一号标段")
        await expect(submit).to_be_enabled()
        await screenshot(page, "paste-rechecked")

        # Inject a matching event between the last preview and the actual DB commit.
        async def incoming(route):
            if route.request.post_data_json["action"]["op"] == "import":
                event = {"version": 1, "data": {"id": "X1", **one}}
                (await client.post(path + "/ingest", headers=admin, json=event)).raise_for_status()
            await route.continue_()

        await page.route("**" + path + "/runtime", incoming)
        async with page.expect_response(
            lambda r: (
                r.url.endswith("/runtime") and r.request.post_data_json["action"]["op"] == "import"
            )
        ) as receipt:
            await submit.click()
        assert (await receipt.value).status == 409
        await page.unroute("**" + path + "/runtime", incoming)
        await expect(button(dialog, "重新预览")).to_be_visible()
        await button(dialog, "重新预览").click()
        await expect(button(dialog, "确认导入 0 条")).to_be_disabled()
        await expect(field).to_have_value(content)
        assert [r["data"] for r in await runtime("list")] == [two]
        await field.fill(content + "\n三号标段\t陈华\t2030-11-02")
        await submit.click()
        await expect(dialog).to_have_count(0)
        await expect(p.locator("article")).to_have_count(3)
        assert sorted(r["data"]["title"] for r in await runtime("list")) == ["三号标段", "二号标段"]
        assert not sent


async def test_keyboard_cancel_returns_to_the_opener_and_save_follows_the_record(env):
    from playwright.async_api import expect

    client, _, admin = env
    key, path = await publish(env)
    row = {"title": "货运", "due": "2028-02-01"}
    req = {"version": 1, "action": {"op": "insert", "table": "contracts", "data": row}}
    (await client.post(path + "/runtime", headers=admin, json=req)).raise_for_status()
    async with dashboard(client, admin) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        for label, field in (
            ("新增记录", "合同名称"),
            ("粘贴表格", "表格内容"),
            ("编辑记录", "合同名称"),
        ):
            trigger = button(p, label)
            await trigger.focus(timeout=15000)
            await page.keyboard.press("Enter")
            await expect(p.get_by_label(field)).to_be_focused()
            await page.keyboard.press("Escape")
            await expect(p.get_by_role("dialog")).to_have_count(0)
            await expect(trigger).to_be_focused()
        await page.keyboard.press("Enter")
        await page.set_viewport_size({"width": 320, "height": 320})
        await p.get_by_label("合同名称").fill("移动验收")
        await page.keyboard.press("Enter")
        await expect(p.get_by_role("article", name="移动验收")).to_be_focused()
        await expect(p.get_by_role("article", name="移动验收")).to_be_in_viewport()
        assert not sent


async def test_admin_rotates_source_token_and_expands_visibility_at_the_same_address(
    env, monkeypatch
):
    import httpx
    from playwright.async_api import expect

    from octop.infra.workspace_apps import sources

    client, _, admin = env
    key, path = await publish(env)
    viewer = await create_user(client, admin, username="viewer")

    async def reply(*args, **kwargs):
        old = kwargs["headers"]["Authorization"] == "Bearer initial-scope"
        return httpx.Response(
            200,
            json=[
                {"id": "X1", "title": "原范围合同" if old else "新范围合同", "due": "2031-03-01"}
            ],
        )

    monkeypatch.setattr(sources, "safe_request", reply)
    config = {
        "members": "none",
        "revision": 0,
        "url": "https://api.example.org/contracts",
        "token": "initial-scope",
    }
    (await client.put(path + "/access", headers=admin, json=config)).raise_for_status()
    (await client.post(path + "/sync", headers=admin, json={"version": 1})).raise_for_status()
    assert (await client.get(path + "/page", headers=viewer)).status_code == 404
    async with dashboard(client, admin) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        p = panel(page)
        await expect(p.locator("article")).to_contain_text("原范围合同", timeout=15000)
        await button(p, "管理").click()
        await button(p, "权限与接入").click()
        await p.get_by_label("其他成员").select_option("read")
        token = p.get_by_label("Bearer 密钥")
        await token.fill("next-scope")
        prompts = []

        async def confirm(dialog):
            prompts.append(dialog.message)
            if len(prompts) == 1:
                await dialog.dismiss()
            else:
                await dialog.accept()

        page.on("dialog", confirm)
        await button(p, "保存").click()
        assert len(prompts) == 1 and "清空旧快照" in prompts[0] and "next-scope" not in prompts[0]
        await expect(p.locator("article")).to_contain_text("原范围合同")
        assert (await client.get(path + "/page", headers=viewer)).status_code == 404
        await button(p, "保存").click()
        await expect(token).to_have_value("")
        await expect(p.locator("article")).to_have_count(0)
        reader = await member_page(page, client, viewer)
        try:
            await reader.goto("/apps/" + key, wait_until="domcontentloaded")
            member = panel(reader)
            await expect(member.get_by_text("等待首次同步", exact=False)).to_be_visible(
                timeout=15000
            )
            await expect(member.locator("article")).to_have_count(0)
            await screenshot(member, "new-scope-pending")
            await button(p, "立即同步").click()
            await expect(p.locator("article")).to_contain_text("新范围合同")
            await reader.evaluate("window.dispatchEvent(new Event('online'))")
            await expect(member.locator("article")).to_contain_text("新范围合同")
            assert "原范围合同" not in await member.inner_text()
            await screenshot(member, "new-scope-ready")
        finally:
            await reader.close()
        assert not sent
