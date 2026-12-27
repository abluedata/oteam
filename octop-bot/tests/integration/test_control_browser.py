"""Opt-in two-browser smoke with the built dashboard, isolated SQLite and a real TLS relay.

Build the dashboard first. Set OTEAM_PHONE_BROWSER=chrome to run this test and,
optionally, OTEAM_DUAL_EVIDENCE to capture only task views, never pairing credentials.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import socket
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import serialization

from tests.integration.test_remote_control_sync import LocalModel, wait_for_status
from tests.integration.test_remote_relay_site import BROWSER, ROOT, build, site


class PublishedTaskModel(LocalModel):
    """Keep each handoff distinguishable when both screens follow the default plan."""

    def __init__(self, *, malformed_review: bool):
        super().__init__()
        self.malformed_review = malformed_review

    async def __call__(self, goal, node, prompt, write, cancel):
        if node.action == "prototype_draft":
            return await super().__call__(goal, node, prompt, write, cancel)
        self.calls.append((node.action, prompt))
        text = {
            "ai-planner": "先核对审批状态，再说明撤回条件。",
            "ai-executor": "仅未审批的采购计划可撤回。",
            "ai-checker": (
                "采购撤回方案"
                if self.malformed_review
                else '{"verdict":"passed","summary":"交付范围与修改后的原型一致。"}'
            ),
        }[node.agent]
        write(text)
        return text


@asynccontextmanager
async def desktop_site(app):
    # The env fixture already owns startup/shutdown and the event loop.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = uvicorn.Server(
            uvicorn.Config(app, lifespan="off", access_log=False, log_config=None)
        )
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("desktop server stopped during startup")
                    await asyncio.sleep(0.02)
            yield f"http://127.0.0.1:{port}"
        finally:
            server.should_exit = True
            await asyncio.wait_for(task, 10)


def certificate_pin(path: Path) -> str:
    cert = x509.load_pem_x509_certificate(path.read_bytes())
    spki = cert.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return base64.b64encode(hashlib.sha256(spki).digest()).decode()


async def capture(page, name, *, desktop=False):
    if folder := os.environ.get("OTEAM_DUAL_EVIDENCE"):
        # Crop out the account rail and do not capture while any dialog is visible.
        target = page.locator("body")
        if desktop:
            assert not await page.get_by_role("dialog").count()
            target = page.get_by_role("heading", name="手机协同").locator(
                "xpath=ancestor::header/.."
            )
        # Playwright masks off-screen elements as well. Avoid covering an unrelated
        # header when the author label has scrolled behind the fixed toolbar.
        masks = []
        for label in await page.get_by_text(re.compile(r"^(确认席位|拒绝席位|user:)")).all():
            if await label.evaluate("""el => {
                const r = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }"""):
                masks.append(label)
        await target.screenshot(
            path=Path(folder) / f"{name}.png",
            animations="disabled",
            mask=masks,
            mask_color="#CBD5E1",
        )


@pytest.mark.skipif(
    not BROWSER, reason="build the dashboard and set OTEAM_PHONE_BROWSER=chrome for dual UI smoke"
)
@pytest.mark.parametrize("choice", ["stop", "accept", "reject", "invalid_review"])
async def test_desktop_goal_and_phone_share_one_run(env, monkeypatch, tmp_path, choice):
    from playwright.async_api import async_playwright, expect

    assert (ROOT / "src/octop/dashboard/index.html").is_file(), "build the dashboard first"
    assets = tmp_path / "mobile"
    assets.mkdir()
    await build(assets)
    async with (
        site(env, monkeypatch, tmp_path, assets, use_app=True) as (client, auth, mobile, _, _),
        desktop_site(client._octop_app) as origin,
        async_playwright() as pw,
    ):
        model = PublishedTaskModel(malformed_review=choice == "invalid_review")
        client._octop_app.state.remote_runs.org.executor = model
        response = await client.patch(
            "/api/preferences", headers=auth, json={"locale": "zh", "onboarding_completed": True}
        )
        response.raise_for_status()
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
            desktop = await browser.new_page(
                locale="zh-CN",
                viewport={"width": 1360, "height": 900},
                storage_state={
                    "cookies": [],
                    "origins": [
                        {
                            "origin": origin,
                            "localStorage": [
                                {
                                    "name": "auth_token",
                                    "value": auth["Authorization"].removeprefix("Bearer "),
                                }
                            ],
                        }
                    ],
                },
            )
            phone = await browser.new_page(
                locale="zh-CN",
                viewport={"width": 390, "height": 844},
                is_mobile=True,
                has_touch=True,
            )
            desktop.set_default_timeout(12000)
            phone.set_default_timeout(12000)
            urls = []
            phone.on("request", lambda request: urls.append(request.url))
            await desktop.goto(origin + "/team-tasks?new=controlled")
            dialog = desktop.get_by_role("dialog").filter(has_text="发布任务")
            await dialog.get_by_placeholder(re.compile("说说要做什么")).fill("采购计划撤回")
            await dialog.get_by_label("先确认原型再起草").check()
            async with desktop.expect_response("**/api/organization/goals") as create:
                await dialog.get_by_role("button", name="发布任务").click()
            result = await create.value
            assert result.status == 200
            run = await result.json()
            await desktop.wait_for_url("**/remote?target_id=*")
            assert parse_qs(urlsplit(desktop.url).query)["target_id"] == [run["target_id"]]
            waiting = await wait_for_status(client, auth, run, "waiting")
            assert waiting["pending"][0]["kind"] == "prototype"
            await expect(desktop.get_by_role("button", name="确认原型")).to_be_enabled()
            if choice == "stop":
                await capture(desktop, "01-desktop-waiting", desktop=True)

            await desktop.get_by_role("button", name="手机管理").click()
            # The personal-phone flow offers account pairing first. This scenario
            # exercises access to only the selected task.
            scope = desktop.get_by_role("checkbox", name="仅共享指定项目")
            await expect(scope).not_to_be_checked()
            await expect(desktop.get_by_text("个人手机可查看", exact=False)).to_be_visible()
            await scope.check()
            await expect(
                desktop.get_by_role("checkbox", name=re.compile("采购计划撤回"))
            ).to_be_checked()
            async with desktop.expect_request("**/pairings") as invitation_request:
                await desktop.get_by_role("button", name="生成一次性邀请码").click()
            assert (await invitation_request.value).post_data_json["targets"] == [
                {"target_type": "team_task", "target_id": run["target_id"]}
            ]
            invitation = await desktop.get_by_text(re.compile(r"^[A-Z2-9]{12}$")).inner_text()
            await phone.goto(mobile + "/phone")
            await phone.get_by_label("邀请码").fill(invitation)
            await phone.get_by_label("设备名称").fill("测试手机")
            await phone.get_by_role("button", name="请求配对").click()
            code = await phone.get_by_text(re.compile(r"^\d{6}$")).inner_text()
            await expect(desktop.get_by_text(code, exact=True)).to_be_visible()
            await desktop.get_by_role("button", name="校验码一致，允许连接").click()
            await expect(phone.get_by_text("通过中继连接")).to_be_visible(timeout=10000)
            await (
                desktop.get_by_role("dialog")
                .get_by_role("button", name=re.compile(r"Close|关闭"))
                .click()
            )
            await expect(desktop.get_by_role("dialog")).to_have_count(0)
            await phone.reload()
            await expect(phone.get_by_text("通过中继连接")).to_be_visible()
            await expect(phone.get_by_text("采购撤回方案", exact=True)).to_be_visible()
            await expect(phone.get_by_role("button", name="确认原型")).to_be_enabled()
            if choice == "stop":
                await capture(phone, "02-phone-reloaded")
            assert len(model.calls) == 1

            await phone.get_by_role("textbox", name="追加要求，下一步前采用").fill(
                "仅梳理未审批的计划"
            )
            await phone.get_by_role("button", name="追加", exact=True).click()
            await expect(
                desktop.get_by_text("仅梳理未审批的计划", exact=True).first
            ).to_be_visible()
            # Appending invalidates the first prototype. Wait until the replacement
            # version is visible on both screens before issuing a stop.
            for page in (desktop, phone):
                await expect(page.get_by_text("采购撤回方案", exact=True)).to_have_count(2)
            updated = await wait_for_status(client, auth, run, "waiting")
            assert updated["requirements_version"] == waiting["requirements_version"] + 1
            assert updated["pending"][0]["revision"] > waiting["pending"][0]["revision"]
            assert "仅梳理未审批的计划" in model.calls[1][1]
            if choice != "stop":
                await decide(choice, client, auth, run, updated, desktop, phone, model)
                return
            await expect(phone.get_by_role("button", name="确认原型")).to_be_enabled()
            await capture(phone, "02b-phone-amended")
            await phone.get_by_role("button", name="叫停").click()
            stopped = await wait_for_status(client, auth, run, "stopped")
            assert stopped["generation"] == waiting["generation"] + 1
            assert stopped["appends"][-1]["text"] == "仅梳理未审批的计划"
            assert not stopped["confirmations"]
            for page in (desktop, phone):
                await expect(page.get_by_text("已停止", exact=True)).to_be_visible()
                await expect(page.get_by_role("button", name="确认原型")).to_have_count(0)
                await expect(page.get_by_role("button", name="恢复", exact=True)).to_be_enabled()
            await capture(phone, "03-phone-stopped")
            await expect(desktop.locator('aside button[aria-current="page"] small')).to_have_text(
                "团队任务 · 已停止"
            )
            await capture(desktop, "04-desktop-stopped", desktop=True)
            await desktop.get_by_role("button", name="手机管理").click()
            await desktop.get_by_role("button", name="撤销授权", exact=True).click()
            await desktop.get_by_role("button", name="确认撤销", exact=True).click()
            await expect(phone.get_by_text("设备授权已失效。请重新配对。")).to_be_visible()
            await expect(phone.get_by_text("采购撤回方案", exact=True)).to_have_count(0)
            await capture(phone, "05-phone-revoked")
            assert [kind for kind, _ in model.calls] == ["prototype_draft", "prototype_draft"]
            assert all(url.startswith(mobile + "/") and "/api/" not in url for url in urls)
            await verify_replay(desktop, origin)
        finally:
            await browser.close()


async def decide(choice, client, auth, run, updated, desktop, phone, model):
    from playwright.async_api import expect

    async def click(page, name):
        await page.get_by_role("button", name=name, exact=True).click()

    # Cancelling the review panel cannot be mistaken for a decision.
    await click(phone, "确认原型")
    await click(phone, "取消")
    assert (await wait_for_status(client, auth, run, "waiting"))["pending"] == updated["pending"]
    assert len(model.calls) == 2
    if choice == "reject":
        await click(phone, "拒绝")
        await click(phone, "确认拒绝")
        for page in (desktop, phone):
            await expect(page.get_by_text("已拒绝，待修订", exact=True).first).to_be_visible()
            await expect(page.get_by_role("button", name="确认原型")).to_have_count(0)
        refused = await wait_for_status(client, auth, run, "waiting")
        assert not refused["pending"] and not refused["confirmations"]
        entry = refused["rejections"][-1]
        assert entry["pending_id"] == updated["pending"][0]["pending_id"] and entry["rejected_at"]
        assert len(model.calls) == 2
        await capture(phone, "08-phone-rejected")
        return

    await click(phone, "确认原型")
    await click(phone, "确认提交")
    if choice == "invalid_review":
        failed = await wait_for_status(client, auth, run, "failed")
        assert not failed["pending"] and "accept_delivery" not in failed["capabilities"]
        assert model.calls[-1][0] == "review"
        for page in (phone, desktop):
            await expect(page.locator('strong[data-state="failed"]').first).to_be_visible()
            await expect(page.get_by_role("button", name="验收交付")).to_have_count(0)
        return
    for page in (phone, desktop):
        await expect(page.get_by_role("button", name="验收交付")).to_be_enabled()
    delivery = await wait_for_status(client, auth, run, "waiting")
    assert delivery["confirmations"][0]["pending_id"] == updated["pending"][0]["pending_id"]
    assert delivery["pending"][0]["kind"] == "delivery"
    await capture(phone, "06-phone-delivery")
    await click(desktop, "验收交付")
    await click(desktop, "确认提交")
    complete = await wait_for_status(client, auth, run, "completed")
    assert [t["kind"] for t in complete["confirmations"]] == ["prototype", "delivery"]
    assert [action for action, _ in model.calls] == [
        "prototype_draft",
        "prototype_draft",
        "draft",
        "draft",
        "review",
    ]
    assert json.loads(model.calls[3][1])["previous"][-1] == "先核对审批状态，再说明撤回条件。"
    assert json.loads(model.calls[4][1])["previous"][-1] == "仅未审批的采购计划可撤回。"
    for page in (phone, desktop):
        await expect(page.locator('strong[data-state="completed"]').first).to_be_visible()
        await expect(page.get_by_role("button", name="验收交付")).to_have_count(0)
    await expect(desktop.locator('aside button[aria-current="page"] small')).to_have_text(
        "团队任务 · 已完成"
    )
    await capture(desktop, "07-desktop-accepted", desktop=True)


async def verify_replay(desktop, origin):
    from playwright.async_api import expect

    await desktop.goto(origin + "/remote/replay")
    await desktop.get_by_role("button", name="开始回放").click()
    await expect(desktop.get_by_text("全文与源一致", exact=True)).to_have_count(2, timeout=30000)
    expected = "".join(f"第 {i} 条，完成核对。\n" for i in range(1, 201))
    assert await desktop.locator("section pre").all_text_contents() == [expected, expected]
    timing = await desktop.locator("section small").all_text_contents()
    assert len(timing) == 2 and all(re.fullmatch(r"200 / 200 · 首句 [0-9]+ ms", t) for t in timing)
    if folder := os.environ.get("OTEAM_DUAL_EVIDENCE"):
        (Path(folder) / "replay.txt").write_text("\n".join(timing), encoding="utf-8")
