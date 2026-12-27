"""Opt-in external Oteam smoke trial with a disposable host, database and task."""

import asyncio
import os
import re
from contextlib import suppress
from pathlib import Path

from playwright.async_api import async_playwright, expect
from starlette.responses import FileResponse
from starlette.staticfiles import StaticFiles
from tests.integration.test_control_browser import desktop_site
from tests.manual.phone_trial import prepare
from tests.support.app import octop_client

from octop.infra.db.pool import SqlitePool
from octop.infra.utils.paths import PathLayout


async def test_cloud_trial(tmp_octop_home, monkeypatch, capfd):
    dashboard = Path(os.environ["OTEAM_TRIAL_DIST"]).resolve(strict=True)
    smoke = os.getenv("OTEAM_TRIAL_SMOKE") == "1"
    for key in tuple(os.environ):
        if key.startswith("OCTOP_"):
            monkeypatch.delenv(key)
    db = PathLayout(tmp_octop_home).db
    monkeypatch.setenv("OCTOP_HOME", str(tmp_octop_home))
    monkeypatch.setenv("OCTOP_DATABASE_DRIVER", "sqlite")
    monkeypatch.setenv("OCTOP_DATABASE_SQLITE_PATH", str(db))
    async with octop_client(tmp_octop_home) as (client, server), async_playwright() as pw:
        assert isinstance(server.services.db, SqlitePool)
        assert server.services.db.path.resolve() == db.resolve()
        target, token = await prepare(client, tmp_octop_home)
        app = client._octop_app
        monkeypatch.setenv("OCTOP_DESKTOP_SHELL", "1")
        static = StaticFiles(directory=dashboard)

        async def trial(scope, receive, send):
            path = scope["path"]
            if scope["type"] != "http" or path.startswith("/api/"):
                await app(scope, receive, send)
            elif path in ("/", "/remote"):
                await FileResponse(dashboard / "index.html")(scope, receive, send)
            else:
                await static(scope, receive, send)

        async with desktop_site(trial) as origin:
            browser = await pw.chromium.launch(
                channel="chrome",
                headless=smoke,
                args=[
                    "--disable-background-networking",
                    "--no-proxy-server",
                    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                ],
            )
            try:
                storage = {
                    "cookies": [],
                    "origins": [
                        {"origin": origin, "localStorage": [{"name": "auth_token", "value": token}]}
                    ],
                }
                page = await browser.new_page(
                    locale="zh-CN", viewport={"width": 1360, "height": 900}, storage_state=storage
                )
                closed = asyncio.Event()
                page.on("close", lambda *_: closed.set())
                browser.on("disconnected", lambda *_: closed.set())
                page.set_default_timeout(20000)
                await page.goto(origin + "/remote?target_id=" + target)
                await page.get_by_role("button", name="手机管理").click()
                await page.get_by_role("checkbox", name="允许手机跨网连接").click()
                await expect(page.get_by_text(re.compile("中继已连接"))).to_be_visible(
                    timeout=35000
                )
                await page.get_by_role("checkbox", name="仅共享指定项目").check()
                await page.get_by_role("checkbox", name=re.compile("采购计划撤回")).check()
                await page.get_by_role("button", name="生成一次性邀请码").click()
                await expect(
                    page.get_by_text("https://oteam.ablue.top/phone", exact=True)
                ).to_be_visible()
                await expect(page.get_by_role("button", name="复制一次性邀请链接")).to_be_visible()
                if not smoke:
                    with capfd.disabled():
                        print(
                            "试用已就绪。请用 Oteam 互联 App 扫码，核对两端 6 位校验码后允许连接。二维码 5 分钟有效，过期可重新生成。关闭体验页或 20 分钟后结束。",
                            flush=True,
                        )
                    with suppress(TimeoutError):
                        await asyncio.wait_for(closed.wait(), timeout=1200)
            finally:
                await app.state.phone_host.stop(disable=True)
                await browser.close()
