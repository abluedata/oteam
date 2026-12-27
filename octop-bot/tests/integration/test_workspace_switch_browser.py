"""Exercise the compiled dashboard on a loopback server with two disposable projects."""

from __future__ import annotations

import asyncio
import os
import re
import subprocess
from urllib.parse import parse_qs, urlsplit

import pytest

from tests.integration.test_chat_switch_browser import dashboard

pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


@pytest.mark.parametrize("matching", [False, True], ids=["different", "same"])
async def test_switch_between_two_temp_projects(env_with_provider, tmp_path, matching):
    from playwright.async_api import expect

    client, _, auth = env_with_provider
    requests = []
    ids = {}
    files = {}
    for key in ["A", "B"]:
        p = tmp_path / ("demo-" + key)
        p.mkdir()
        files[key] = file = p / "README.md"
        assert file.resolve().is_relative_to(tmp_path.resolve())
        if key == "A":

            def git(*args, directory=p):
                subprocess.run(
                    ["git", "-C", str(directory), *args], check=True, capture_output=True
                )

            git("init", "--quiet")
            file.write_text("# Original\n")
            git("add", "README.md")
            git(
                "-c",
                "user.name=Local Demo",
                "-c",
                "user.email=demo@invalid.test",
                "commit",
                "--quiet",
                "-m",
                "fixture",
            )
        file.write_text("同一份初始文字" if matching else "内容来自工作区" + key)
        post = await client.post(
            "/api/workspaces",
            headers=auth,
            json={"name": "示例工程 " + key, "location": str(p)},
        )
        post.raise_for_status()
        ids[key] = post.json()["id"]
    listing = (await client.get("/api/workspaces", headers=auth)).json()["items"]
    for k in ids:
        assert next(x for x in listing if x["id"] == ids[k])["can_write"]
    started = asyncio.Event()
    release = asyncio.Event()
    late = asyncio.Event()
    async with dashboard(client, auth) as (page, _, __):
        page.set_default_timeout(12000)
        await page.set_viewport_size({"width": 1440, "height": 850})

        async def hold(route):
            resp = await route.fetch()
            started.set()
            await asyncio.wait_for(release.wait(), 25)
            await route.fulfill(response=resp)
            late.set()

        await page.route(
            re.compile(r"/api/workspaces/" + re.escape(ids["A"]) + r"/git/diff\?"), hold
        )

        def see(r):
            uri = urlsplit(r.url)
            if uri.path.endswith("/file") and "/api/workspaces/" in uri.path:
                key = next(
                    (k for k in ids if uri.path.endswith("/" + ids[k] + "/file")),
                    "other",
                )
                requests.append(
                    [
                        r.request.method,
                        key,
                        parse_qs(uri.query).get("inline", [""])[0],
                        r.status,
                    ]
                )

        page.on("response", see)
        await page.goto("/workspaces/" + ids["A"], wait_until="domcontentloaded")
        a, b = [page.get_by_test_id("workspace-item-" + ids[key]) for key in ("A", "B")]
        await expect(a).to_have_attribute("aria-selected", "true", timeout=15000)
        stage = page.get_by_test_id("workspaces-stage-pane")
        tree = page.get_by_test_id("workspaces-explorer-pane")
        await tree.get_by_role("tab", name=re.compile("Git")).click()
        await tree.get_by_title("README.md", exact=True).first.click()
        try:
            await asyncio.wait_for(started.wait(), 15)
            await b.click()
            await expect(b).to_have_attribute("aria-selected", "true")
        finally:
            release.set()
        await asyncio.wait_for(late.wait(), 15)
        # A's late Git response must never open an editor backed by B.
        await expect(page).to_have_url(re.compile(r"/workspaces/" + re.escape(ids["B"]) + r"$"))
        await expect(tree.get_by_title("README.md", exact=True).first).to_be_visible()
        await page.evaluate(
            "() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"
        )
        await expect(stage.get_by_text("全文", exact=True)).to_have_count(0)
        await expect(stage.get_by_role("button", name="下载文件", exact=True)).to_have_count(0)
        await expect(stage.locator("[contenteditable=true]:visible")).to_have_count(0)
        assert not requests
        assert all("本地模拟更改" not in f.read_text() for f in files.values())

        await tree.get_by_title("README.md", exact=True).first.click()
        await expect(stage).to_contain_text(files["B"].read_text(), timeout=10000)
        async with page.expect_download(timeout=9000) as download:
            await stage.get_by_role("button", name="下载文件", exact=True).click()
        item = await download.value
        assert (await item.path()).read_bytes() == files["B"].read_bytes()
        editable = stage.locator("[contenteditable=true]:visible").first
        await expect(editable).to_be_visible()
        await editable.click()
        await page.keyboard.press("End")
        await page.keyboard.insert_text(" 本地模拟更改")
        save = stage.get_by_role("button", name=re.compile("保\\s*存"))
        await expect(save).to_be_enabled()
        async with page.expect_response(
            lambda r: r.request.method == "PUT" and urlsplit(r.url).path.endswith("/file"),
            timeout=9000,
        ) as put:
            await save.click()
        assert (await put.value).status == 200
        assert all(key == "B" for _, key, _, _ in requests)
        assert any(method == "GET" and inline == "false" for method, _, inline, _ in requests)
        assert sum(method == "PUT" for method, *_ in requests) == 1
        assert "本地模拟更改" not in files["A"].read_text()
        assert "本地模拟更改" in files["B"].read_text()


async def test_large_workspace_file_download_button_keeps_original_bytes(env, tmp_path):
    """The preview bound must not remove the action or truncate a download."""
    import filecmp

    from playwright.async_api import expect

    client, _, auth = env
    location = tmp_path / "large"
    location.mkdir()
    source = location / "月度报告-本地样本.txt"
    with source.open("wb") as stream:
        stream.write(b"start")
        stream.seek(20 * 1024 * 1024)
        stream.write(b"end")
    created = await client.post(
        "/api/workspaces", headers=auth, json={"name": "本地样本", "location": str(location)}
    )
    created.raise_for_status()
    workspace_id = created.json()["id"]
    async with dashboard(client, auth) as (page, _, __):
        await page.set_viewport_size({"width": 1440, "height": 850})
        await page.goto(f"/workspaces/{workspace_id}", wait_until="domcontentloaded")
        tree = page.get_by_test_id("workspaces-explorer-pane")
        stage = page.get_by_test_id("workspaces-stage-pane")
        trigger = tree.get_by_title(source.name, exact=True).first
        await expect(trigger).to_be_visible(timeout=15000)

        def preview(response):
            url = urlsplit(response.url)
            return url.path.endswith(f"/{workspace_id}/file") and parse_qs(url.query).get(
                "inline"
            ) == ["true"]

        async with page.expect_response(preview) as limited:
            await trigger.click()
        assert (await limited.value).status == 400
        download = stage.get_by_role("button", name="下载文件", exact=True)
        await expect(download).to_be_enabled()
        async with page.expect_download(timeout=18000) as pending:
            await download.click()
        item = await pending.value
        assert item.suggested_filename == source.name
        destination = await item.path()
        assert destination.stat().st_size == source.stat().st_size
        assert filecmp.cmp(source, destination, shallow=False)


async def test_picked_workspace_retry_selects_the_one_created_project(env_with_provider, tmp_path):
    from playwright.async_api import expect

    client, _, auth = env_with_provider
    folder = tmp_path / "retry-add"
    folder.mkdir()
    (folder / "saved.md").write_text("# the selected directory\n")
    attempts = []
    retry_response = asyncio.Event()
    name = "重新添加的项目"
    async with dashboard(client, auth) as (page, _, __):
        page.set_default_timeout(12000)
        await page.goto("/workspaces/default", wait_until="domcontentloaded")
        await expect(page.get_by_test_id("workspace-item-default")).to_be_visible()
        await page.evaluate(
            "path => { window.octopDesktop = {openDirectoryPicker: async () => path} }",
            str(folder),
        )

        async def fail_twice(route):
            if route.request.method == "POST":
                attempts.append(route.request.post_data_json)
                if len(attempts) == 2:
                    await asyncio.wait_for(retry_response.wait(), 20)
                if len(attempts) <= 2:
                    await route.fulfill(status=409, json={"detail": "retry"})
                    return
            await route.continue_()

        await page.route("**/api/workspaces", fail_twice)
        await page.get_by_label("添加工作区", exact=True).click()
        dialog = page.get_by_role("dialog")
        path, label = dialog.get_by_role("textbox").first, dialog.get_by_role("textbox").last
        await expect(path).to_have_value(str(folder))
        await label.fill(name)

        def is_create(response):
            return (
                response.request.method == "POST"
                and urlsplit(response.url).path == "/api/workspaces"
            )

        async with page.expect_response(is_create) as failed:
            try:
                await label.press("Enter")
                await expect(label).to_be_disabled()
            finally:
                retry_response.set()
        assert (await failed.value).status == 409
        await expect(label).to_be_enabled()
        await expect(label).to_have_value(name)
        await expect(path).to_have_value(str(folder))
        add = dialog.get_by_role("button", name=re.compile(r"添\s*加$"))
        await expect(add).to_be_enabled()
        async with page.expect_response(is_create) as completed:
            await add.click()
        created = await completed.value
        assert created.ok
        project = (await created.json())["id"]
        await expect(dialog).to_be_hidden()
        await expect(page).to_have_url(re.compile(r"/workspaces/" + re.escape(project) + r"$"))
        selected = page.get_by_test_id("workspace-item-" + project)
        await expect(selected).to_have_attribute("aria-selected", "true")
        await page.reload(wait_until="domcontentloaded")
        await expect(selected).to_have_attribute("aria-selected", "true")
        await expect(page.get_by_title("saved.md", exact=True).first).to_be_visible()
        retry = {"location": str(folder), "name": name}
        assert attempts == [{"location": str(folder)}, retry, retry]
        items = (await client.get("/api/workspaces", headers=auth)).json()["items"]
        assert [row["id"] for row in items if row["name"] == name] == [project]
