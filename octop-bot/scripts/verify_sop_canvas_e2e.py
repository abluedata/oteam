"""Real-server Playwright E2E verifier for Oteam Team Kanban SOP Canvas.

Starts a real Octop FastAPI + uvicorn server serving the built dashboard SPA
against an isolated SQLite DB. Only the two expert model responses are fixtures.
The real task dispatcher, checks and approval API run while Chromium verifies:
  1. Team Kanban Board with SOP templates & mini SVG thumbnails
  2. SOP Visual Studio (Xiao O incremental edit preview/apply/undo)
  3. Automatic dispatch -> failed check (exit 1) -> rework -> passed check (exit 0) -> signoff
  4. Dark mode & Mobile (390x844) layout checks with zero uncaught errors
  5. Capture the signed-off workflow and reopen the saved draft from the library
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

import httpx
import uvicorn

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))


if TYPE_CHECKING:
    from playwright.async_api import Page

    from octop.infra.server import OctopServer


async def _boot_server(
    octop_home: Path,
) -> tuple[str, str, tuple[uvicorn.Server, OctopServer, socket.socket], asyncio.Task[None]]:
    from tests.support.app import ensure_control_plane_bound, seed_cached_general_assistant
    from tests.support.auth import TEST_PASSWORD, auth_header, bootstrap_admin

    from octop.api.app import build_app
    from octop.infra.server import OctopServer

    seed_cached_general_assistant(octop_home)
    srv = OctopServer(home=octop_home)
    await srv.start()
    await ensure_control_plane_bound(srv)
    app = build_app(srv)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        await bootstrap_admin(client, octop_home, password=TEST_PASSWORD)
        hdr = await auth_header(client, password=TEST_PASSWORD)
        token = hdr["Authorization"].removeprefix("Bearer ").strip()

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, lifespan="off", access_log=False, log_config=None))
    task = asyncio.create_task(server.serve(sockets=[listener]))
    async with asyncio.timeout(15):
        while not server.started:
            await asyncio.sleep(0.05)
    return f"http://127.0.0.1:{port}", token, (server, srv, listener), task


def _find_playwright_chromium() -> str | None:
    base = Path.home() / "AppData" / "Local" / "ms-playwright"
    if not base.is_dir():
        return None
    candidates = sorted(base.glob("chromium-*/chrome-win*/chrome.exe"), reverse=True)
    return str(candidates[0]) if candidates else None


API = "/api/octop-bot/ai-team"
TASK_NAME = "订单导出权限越权修复验证"


def _expert_model() -> AsyncMock:
    from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult

    return AsyncMock(
        side_effect=[
            LLMCallResult("# 修复初稿\n仅修改了导出查询条件，未附结果。", True, "live"),
            LLMCallResult(
                "# 订单导出权限修复\n补齐 owner_id 过滤条件。\n## 回归结果\n成员隔离通过。",
                True,
                "live",
            ),
        ]
    )


async def _seed_task(client: httpx.AsyncClient) -> dict[str, Any]:
    templates = (await client.get(f"{API}/sops")).raise_for_status().json()["items"]
    template = next(t for t in templates if t["name"] == "研发缺陷修复与自动回归")
    response = await client.post(
        f"{API}/tasks",
        json={
            "name": TASK_NAME,
            "goal": "修复普通成员导出越权并执行自动回归校验",
            "sop_template_id": template["sop_id"],
        },
    )
    created = response.raise_for_status().json()
    group = created["group"]
    assert created["async_running"] and group["pipeline_roles"] == []
    assert group["approver_user_id"] == group["creator_user_id"]
    return {"sopCount": len(templates), "sopId": template["sop_id"], "groupId": group["group_id"]}


async def _verify_run(
    client: httpx.AsyncClient, gid: str, *, signed: bool = False
) -> dict[str, Any]:
    from octop.infra.bot_groups.ai_team_domain import drain_background_tasks

    await drain_background_tasks()
    detail = (await client.get(f"{API}/tasks/{gid}")).raise_for_status().json()
    run: dict[str, Any] = detail["sop_run"]
    expert, check, signoff = run["graph"]["nodes"]
    receipts = run["receipts_by_node"]
    assert (
        len(receipts[expert["id"]]) == len(detail["deliverable_versions"]) == (2 if signed else 1)
    )
    checks = receipts[check["id"]]
    assert [r["exit_code"] for r in checks] == ([1, 0] if signed else [1])
    assert [r["passed"] for r in checks] == ([False, True] if signed else [False])
    if signed:
        assert (
            run["status"] == "signed_off" and run["node_states"][signoff["id"]]["status"] == "done"
        )
        assert run["rework_counts"] == {"back": 1}
        assert run["transitions"][-1]["actor_user_id"] == detail["group"]["approver_user_id"]
        assert detail["deliverable_versions"][0]["human_status"] == "approved"
    else:
        assert run["status"] == "blocked" and run["active_node_id"] == check["id"]
        assert not run["signoff_gate"]["allowed"]
    return run


async def _capture_and_reopen(page: Page, base_url: str, run: dict[str, Any]) -> str:
    from playwright.async_api import expect

    runtime = page.get_by_test_id("task-sop-runtime-view")
    async with page.expect_response(f"{base_url}{API}/sops/from-task") as pending:
        await runtime.get_by_role("button", name="沉淀到画布流程库", exact=True).first.click()
    response = await pending.value
    assert response.ok, f"Capture failed: HTTP {response.status}"
    captured = await response.json()
    captured_id = captured["sop_id"]
    name = f"{TASK_NAME}标准流程"
    assert isinstance(captured_id, str) and captured_id and captured_id != run["sop_id"]
    assert captured["name"] == name and captured["published_version"] == 0
    assert captured["draft"] == run["graph"]

    studio = page.get_by_test_id("sop-studio-view")
    title = studio.get_by_text(name, exact=True)
    await expect(title).to_be_visible(timeout=10000)

    # Load the library afresh so the post-capture editor cannot stand in for a saved draft.
    await page.goto(f"{base_url}/octop-bot/experiences")
    await page.get_by_role("button", name="SOP 画布模板", exact=True).click()
    card = page.locator('[class*="sopTemplateCard"]').filter(has=page.get_by_text(name, exact=True))
    await card.get_by_role("button", name="画布编排", exact=True).click()
    await expect(title).to_be_visible()
    nodes = run["graph"]["nodes"]
    await expect(studio.locator("[data-sop-node-id]")).to_have_count(len(nodes))
    for node in nodes:
        node_card = studio.locator(f'[data-sop-node-id="{node["id"]}"]')
        await expect(node_card.get_by_text(node["name"], exact=True)).to_be_visible()
    return captured_id


async def run_e2e(out_dir: Path) -> dict[str, object]:
    from playwright.async_api import async_playwright, expect

    out_dir.mkdir(parents=True, exist_ok=True)
    page_errors: list[str] = []
    server_500s: list[str] = []
    exe_path = _find_playwright_chromium()

    with (
        tempfile.TemporaryDirectory(prefix="oteam_sop_e2e_", ignore_cleanup_errors=True) as tmp,
        patch.dict(os.environ, OCTOP_HOME=tmp, OCTOP_PORTAL_ORIGIN=""),
        patch(
            "octop.infra.bot_groups.ai_team_domain.pipeline.call_llm_chat_async", _expert_model()
        ) as model,
    ):
        base_url, token, handles, srv_task = await _boot_server(Path(tmp))
        server, octop_srv, listener = handles
        try:
            async with (
                async_playwright() as p,
                httpx.AsyncClient(
                    base_url=base_url, headers={"Authorization": f"Bearer {token}"}, trust_env=False
                ) as client,
            ):
                browser = await p.chromium.launch(
                    headless=True,
                    executable_path=exe_path,
                )
                context = await browser.new_context(viewport={"width": 1440, "height": 900})
                page = await context.new_page()
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on(
                    "response",
                    lambda resp: (
                        server_500s.append(f"{resp.status} {resp.url}")
                        if resp.status >= 500
                        else None
                    ),
                )

                # Inject real JWT session & open /octop-bot board
                await page.goto(f"{base_url}/login", wait_until="domcontentloaded")
                await page.evaluate(
                    """(tok) => {
                        localStorage.setItem('auth_token', tok);
                        sessionStorage.setItem('auth_token', tok);
                        document.documentElement.setAttribute('data-theme', 'light');
                    }""",
                    token,
                )

                seed_res = await _seed_task(client)
                gid = seed_res["groupId"]
                failed = await _verify_run(client, gid)
                assert model.await_count == 1
                denied = await client.post(f"{API}/tasks/{gid}/sop/signoff", json={})
                assert denied.status_code == 400
                assert denied.json()["error"]["message"] == failed["signoff_gate"]["reason"]

                # 1. Board overview (Desktop Light)
                await page.goto(f"{base_url}/octop-bot", wait_until="networkidle")
                await page.wait_for_selector("text=团队 SOP 画布模板", timeout=15000)
                close_modal = page.locator(
                    ".octop-modal-close, .ant-modal-close, button[aria-label='Close']"
                ).first
                if await close_modal.count() > 0 and await close_modal.is_visible():
                    await close_modal.click()
                    await page.wait_for_timeout(300)
                shot_board = out_dir / "01-board-desktop-light.png"
                await page.screenshot(path=str(shot_board), full_page=False)

                # 2. Open SOP Studio, test Xiao O incremental edit + Undo
                await page.get_by_role("button", name="SOP 画布", exact=True).click()
                studio = page.get_by_test_id("sop-studio-view")
                await studio.get_by_role("button", name="+ 安全审计与回退环").click()
                apply_btn = studio.get_by_role("button", name="应用变更")
                await expect(apply_btn).to_be_visible(timeout=10000)
                nodes = studio.locator("[data-sop-node-id]")
                audit = nodes.filter(has=page.get_by_text("安全审计", exact=True))
                original_count = await nodes.count()
                await expect(audit).to_have_count(0)
                await apply_btn.click()
                await expect(audit).to_be_visible()
                audit_id = await audit.get_attribute("data-sop-node-id")
                assert audit_id
                await expect(nodes).to_have_count(original_count + 1)
                shot_studio = out_dir / "02-studio-desktop-light.png"
                await page.screenshot(path=str(shot_studio), full_page=False)

                # Undo and verify node disappears, then back to board
                await studio.get_by_role("button", name="撤销", exact=True).click()
                await expect(audit).to_have_count(0)
                await expect(studio.locator(f'[data-sop-node-id="{audit_id}"]')).to_have_count(0)
                await expect(nodes).to_have_count(original_count)
                await studio.get_by_role("button", name="返回团队看板").click()

                # 3. Click the real SOP task card from the board -> blocked (exit 1) -> rework -> signoff
                await page.get_by_text(TASK_NAME, exact=True).first.click()
                await page.wait_for_selector("[data-testid='task-sop-runtime-view']", timeout=15000)
                assert f"/octop-bot/groups/{gid}" in page.url, page.url
                signoff_btn = page.get_by_role("button", name="确认签收 SOP 任务")
                blocked_disabled = await signoff_btn.is_disabled()
                assert blocked_disabled, "Signoff button MUST be disabled when check node failed!"
                shot_blocked = out_dir / "03-runtime-blocked-desktop-light.png"
                await page.screenshot(path=str(shot_blocked), full_page=False)

                await page.get_by_role("button", name="协同对话与交付物").click()
                progress = page.get_by_role("group", name="SOP 协同进度")
                for node in failed["graph"]["nodes"]:
                    await expect(progress.get_by_text(node["name"], exact=True)).to_be_visible()
                await expect(progress.locator('[aria-current="step"]')).to_contain_text(
                    failed["graph"]["nodes"][1]["name"]
                )
                await progress.get_by_role("button", name="SOP 运行态画布").click()

                # Let the real rework path dispatch the expert and rerun the check.
                await page.get_by_role("button", name="沿回退线打回修复并复验").click()
                await expect(signoff_btn).to_be_enabled(timeout=15000)
                unlocked_disabled = await signoff_btn.is_disabled()
                assert not unlocked_disabled, "Signoff button MUST unlock after rework passes!"
                await signoff_btn.click()
                await page.wait_for_selector("text=沉淀到画布流程库", timeout=10000)
                signed = await _verify_run(client, gid, signed=True)
                assert model.await_count == 2
                shot_after_rework = out_dir / "04-runtime-signedoff-desktop-light.png"
                await page.screenshot(path=str(shot_after_rework), full_page=False)

                # 4. Dark theme check
                await page.evaluate("document.documentElement.setAttribute('data-theme', 'dark')")
                await page.wait_for_timeout(300)
                shot_dark = out_dir / "05-runtime-desktop-dark.png"
                await page.screenshot(path=str(shot_dark), full_page=False)

                # 5. Mobile viewport check (390x844)
                await page.evaluate("document.documentElement.setAttribute('data-theme', 'light')")
                await page.set_viewport_size({"width": 390, "height": 844})
                stage = page.get_by_test_id("sop-canvas-stage-detail")
                for node in signed["graph"]["nodes"]:
                    card = stage.locator(f'[data-sop-node-id="{node["id"]}"]')
                    # IntersectionObserver includes clipping by the stage and its ancestors.
                    await expect(card).to_be_in_viewport(ratio=0.99)
                overflow_px = await page.evaluate(
                    "Math.max(0, document.documentElement.scrollWidth - window.innerWidth)"
                )
                shot_mobile = out_dir / "06-runtime-mobile.png"
                await page.screenshot(path=str(shot_mobile), full_page=False)

                await page.set_viewport_size({"width": 1440, "height": 900})
                captured_id = await _capture_and_reopen(page, base_url, signed)
                await browser.close()
        finally:
            server.should_exit = True
            await asyncio.wait_for(srv_task, 10)
            await octop_srv.stop()
            listener.close()

    return {
        "ok": not page_errors and not server_500s and overflow_px == 0,
        "seed": seed_res,
        "captured_sop_id": captured_id,
        "expert_model": "fixture",
        "blocked_disabled": blocked_disabled,
        "unlocked_after_rework": not unlocked_disabled,
        "mobile_overflow_px": overflow_px,
        "page_errors": page_errors,
        "server_500s": server_500s,
        "screenshots": [str(p) for p in sorted(out_dir.glob("*.png"))],
    }


def main() -> int:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else REPO_ROOT / ".sop-qa-loop" / "e2e-shots"
    result = asyncio.run(run_e2e(out_dir))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
