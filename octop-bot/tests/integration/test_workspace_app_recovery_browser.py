"""Recover missing drafts and keep handoffs consistent across concurrent changes."""

import os
from pathlib import Path

import pytest

from octop.infra.workspaces.app_directory import app_workspace_dir
from tests.integration.test_chat_switch_browser import dashboard
from tests.integration.test_workspace_app_workflows_browser import (
    BOARD,
    button,
    member_page,
    panel,
    publish,
    screenshot,
)

pytestmark = [
    pytest.mark.skipif(
        not os.environ.get("OTEAM_CHAT_BROWSER"),
        reason="build dashboard and set OTEAM_CHAT_BROWSER",
    ),
    pytest.mark.usefixtures("isolated_app_sessions"),
]


async def test_busy_reader_sees_complete_snapshots_across_two_interleaved_saves(env):
    from playwright.async_api import expect

    from tests.support.auth import ensure_users

    client, _, admin = env
    accounts = await ensure_users(client, admin, "clerk_a", "clerk_b", "supervisor")
    key, path = await publish(env)
    policy = {
        "revision": 0,
        "members": "none",
        "writers": ["clerk_a", "clerk_b"],
        "readers": ["supervisor"],
    }
    (await client.put(path + "/access", headers=admin, json=policy)).raise_for_status()

    async def request(auth, op, **kwargs):
        action = {"op": op, "table": "contracts", **kwargs}
        body = {"version": 1, "action": action}
        response = await client.post(path + "/runtime", headers=auth, json=body)
        return response.raise_for_status().json()

    for start in range(0, 1000, 200):
        state = (await request(admin, "changes"))["changes"]
        entries = [
            {
                "title": f"仓储合同 {i:04}",
                "owner": "采购部",
                "due": "2030-04-05",
                "done": i % 5 == 0,
            }
            for i in range(start + 1, start + 201)
        ]
        await request(admin, "import", records=entries, stamp=state["stamps"].get("contracts", ""))
    original = (await request(admin, "list", limit=2))["rows"]
    observed = []

    async def interleave(route):
        # Both commits succeed after a real read but before its browser
        # response arrives. The next poll must show exactly one more edit.
        response = await route.fetch()
        index = len(observed)
        if index < 2:
            item = original[index]
            auth = accounts[policy["writers"][index]]
            data = {**item["data"], "owner": ["仓储组", "验收组"][index]}
            await request(auth, "update", id=item["id"], revision=1, data=data)
        observed.append(route.request.post_data_json["action"]["op"])
        await route.fulfill(response=response)

    async with dashboard(client, accounts["supervisor"]) as (page, _, sent):
        await page.route("**" + path + "/runtime", interleave)
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        view = panel(page)
        await expect(view.get_by_text("1000", exact=True)).to_be_visible(timeout=16000)
        await expect(view.locator("article")).to_have_count(20)
        await expect(view.locator("article").first).to_contain_text("采购部")
        await expect(button(view, "新增记录")).to_have_count(0)
        assert observed == ["changes"]
        await screenshot(view, "concurrent-open")
        await button(view, "刷新").click()
        await expect(view.locator("article").first).to_contain_text("仓储组")
        await expect(view.locator("article").nth(1)).to_contain_text("采购部")
        await button(view, "刷新").click()
        await expect(view.locator("article").nth(1)).to_contain_text("验收组")
        await expect(view.locator("article").first).to_contain_text("仓储组")
        await expect(view.get_by_text("1000", exact=True)).to_be_visible()
        await expect(view.get_by_role("alert")).to_have_count(0)
        await screenshot(view, "concurrent-handoff")
        assert observed == ["changes"] * 3 and not sent


@pytest.mark.parametrize("source", ["submission", "file", "concurrent"])
async def test_author_rebuilds_missing_draft_on_a_phone(env, source, tmp_path: Path):
    from playwright.async_api import expect

    client, server, admin = env
    key, path = await publish(env)
    account = server.services.user_repo.get_by_username("admin")
    root = app_workspace_dir(account.id, server.paths.root, None)
    target = root / "apps" / key / "index.html"
    saved = tmp_path / "separate-original"
    target.rename(saved)
    assert saved.read_text(encoding="utf-8") == BOARD
    custom = BOARD.replace("跟进清单", "补回的清单")
    expected = BOARD if source == "submission" else custom
    async with dashboard(client, admin) as (page, _, sent):
        page.set_default_timeout(15000)
        await page.set_viewport_size({"width": 320, "height": 568})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        view = panel(page)
        await expect(button(view, "新增记录")).to_be_visible()
        await view.get_by_label("查看版本").select_option("0")
        recover = button(view, "用送审版 v1 恢复草稿")
        from_file = button(view, "从 HTML 文件恢复")
        await expect(recover).to_be_in_viewport(ratio=0.98)
        await expect(from_file).to_be_in_viewport(ratio=0.98)
        assert not target.exists()
        if source == "submission":
            await screenshot(view, "recover-draft")
            await recover.click()
        elif source == "file":
            upload = {"name": "index.html", "mimeType": "text/html", "buffer": custom.encode()}
            for accept in (False, True):
                async with page.expect_file_chooser() as file_request:
                    await from_file.click()
                page.once(
                    "dialog", lambda dialog, ok=accept: dialog.accept() if ok else dialog.dismiss()
                )
                await (await file_request.value).set_files(upload)
                if not accept:
                    assert not target.exists()
                    await expect(recover).to_be_visible()
        else:
            concurrent = await client.put(
                path + "/draft", headers=admin, json={"expected": None, "html": custom}
            )
            concurrent.raise_for_status()
            async with page.expect_response(lambda r: r.url.endswith(path + "/draft")) as result:
                await recover.click()
            assert (await result.value).status == 409
            await button(view, "重试").click()

        await expect(button(view, "新增记录")).to_be_visible()
        await expect(view.get_by_label("查看版本")).to_have_value("0")
        assert (await client.get(path + "/page?version=0", headers=admin)).json()[
            "html"
        ] == expected
        assert (await client.get(path + "/page", headers=admin)).json()["html"] == BOARD
        await view.get_by_label("查看版本").select_option("live")
        await expect(button(view, "新增记录")).to_be_visible()
        assert not sent


async def test_manual_refresh_keeps_the_readers_filter_search_and_page(env):
    import re

    from playwright.async_api import expect

    from tests.support.auth import create_user

    client, _, admin = env
    reader = await create_user(client, admin, username="supervisor")
    key, path = await publish(env)

    async def run(op, **values):
        action = {"op": op, "table": "contracts", **values}
        result = await client.post(
            path + "/runtime", headers=admin, json={"version": 1, "action": action}
        )
        return result.raise_for_status().json()

    entries = [
        {"title": f"到货验收 {i:02}", "owner": "采购组", "due": "2099-03-28", "done": i == 23}
        for i in range(1, 24)
    ]
    await run("import", records=entries, stamp="")
    row = (await run("list"))["rows"][20]
    async with dashboard(client, reader) as (page, _, sent):
        page.set_default_timeout(15000)
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        view = panel(page)
        pending = view.get_by_role("button", name=re.compile("^待处理"))
        await pending.click()
        query = view.get_by_role("searchbox")
        await query.fill("到货")
        await button(view, "下一页").click()
        await expect(view.locator("article")).to_have_count(2)
        await expect(view.locator("article").first).to_contain_text("到货验收 21")
        await run(
            "update",
            id=row["id"],
            revision=row["revision"],
            data={**row["data"], "owner": "二组接手"},
        )
        async with page.expect_response(lambda r: r.url.endswith(path + "/runtime")):
            await button(view, "刷新").click()
        await expect(query).to_have_value("到货")
        await expect(pending).to_have_attribute("aria-pressed", "true")
        await expect(view.locator("article")).to_have_count(2)
        await expect(view.locator("article").first).to_contain_text("二组接手")
        await expect(view.get_by_text(re.compile(r"已核对 \d{2}:\d{2}:\d{2}"))).to_be_visible()
        await screenshot(view, "refresh-context")
        await expect(button(view, "编辑记录")).to_have_count(0)
        assert not sent


async def test_tracking_rechecks_the_source_after_a_credential_change(env, monkeypatch):
    import httpx
    from playwright.async_api import expect

    from octop.infra.workspace_apps import sources
    from tests.support.auth import create_user

    client, _, admin = env
    writer = await create_user(client, admin, username="buyer")
    viewer = await create_user(client, admin, username="supervisor")
    key, path = await publish(env)

    async def upstream(*args, **kwargs):
        old = kwargs["headers"]["Authorization"] == "Bearer original"
        return httpx.Response(
            200,
            json=[
                {"id": "X1", "title": "原范围合同" if old else "新范围合同", "due": "2031-03-01"}
            ],
        )

    async def configure(revision):
        config = {
            "members": "read" if revision else "none",
            "writers": ["buyer"],
            "revision": revision,
            "url": "https://api.example.org/contracts",
            "token": "replacement" if revision else "original",
        }
        (await client.put(path + "/access", headers=admin, json=config)).raise_for_status()
        (await client.post(path + "/sync", headers=admin, json={"version": 1})).raise_for_status()

    monkeypatch.setattr(sources, "safe_request", upstream)
    await configure(0)
    assert (await client.get(path + "/page", headers=viewer)).status_code == 404
    async with dashboard(client, writer) as (page, _, sent):
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.goto("/apps/" + key, wait_until="domcontentloaded")
        view = panel(page)
        await expect(view.locator("article")).to_contain_text("原范围合同", timeout=15000)

        async def rotate_before_delivery(route):
            if route.request.post_data_json["action"]["op"] == "insert":
                await configure(1)
            await route.continue_()

        endpoint = "**" + path + "/runtime"
        await page.route(endpoint, rotate_before_delivery)
        async with page.expect_response(
            lambda r: (
                r.url.endswith(path + "/runtime")
                and r.request.post_data_json["action"]["op"] == "insert"
            )
        ) as submitted:
            await button(view, "加入跟进").click()
        await page.unroute(endpoint, rotate_before_delivery)
        reader = await member_page(page, client, viewer)
        try:
            await reader.goto("/apps/" + key, wait_until="domcontentloaded")
            member = panel(reader)
            await expect(member.locator("article")).to_be_visible(timeout=15000)
            await screenshot(member, "delayed-track-reader")
            assert (await submitted.value).status == 409
            await expect(member.locator("article")).to_contain_text("新范围合同")
            assert "原范围合同" not in await member.inner_text()
            await expect(view.get_by_role("alert")).to_contain_text("请核对")
            await expect(view.locator("article")).to_contain_text("新范围合同")
            await screenshot(view, "delayed-track-review")
            await button(view, "加入跟进").click()
            await expect(button(view, "编辑记录")).to_be_visible()
            await expect(view.locator("article")).to_contain_text("数据源副本")
            await expect(view.locator("article")).to_have_count(1)
            await reader.evaluate("window.dispatchEvent(new Event('online'))")
            await expect(member.locator("article")).to_contain_text("数据源副本")
            await expect(member.locator("article")).to_contain_text("新范围合同")
            assert "原范围合同" not in await member.inner_text()
        finally:
            await reader.close()
        assert not sent
