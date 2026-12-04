#!/usr/bin/env python3
"""End-to-end full-lifecycle verification case (v31 / branch 1128) for Oteam Intelligent Organization.

Non-destructive:
- Clones ``octop-bot/.octop_runtime/octop.db`` via SQLite online backup into a temporary sandbox
  (or initializes a fresh SQLite DB if absent); NEVER modifies live ``.octop_runtime/octop.db``.
- Exercises all 15 lifecycle checkpoints across multi-human collaboration, plain-Chinese three-space
  information architecture, formatted Markdown diff deliverables, honest unconfigured-LLM error + retry,
  and all 3 layers of post-approval AI execution interception.
- Spins up a real local Uvicorn + FastAPI server and runs headless Chrome for Testing / Chromium
  across Desktop (1440x900) and Mobile (390x844) in both Light and Dark themes, saving screenshots
  and sanitized deliverables under ``test-case/report_v31.md`` and ``test-case/artifacts/v31_*``.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import pathlib
import shutil
import socket
import sqlite3
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from typing import Any

CASE_DIR = pathlib.Path(__file__).resolve().parent
OTEAM_ROOT = CASE_DIR.parent
OCTOP_BOT_ROOT = OTEAM_ROOT / "octop-bot"
SRC_DIR = OCTOP_BOT_ROOT / "src"
SOURCE_DB = OCTOP_BOT_ROOT / ".octop_runtime" / "octop.db"
ARTIFACTS_DIR = CASE_DIR / "artifacts"

for p in (str(OCTOP_BOT_ROOT), str(SRC_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import httpx  # noqa: E402
import uvicorn  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from playwright.async_api import async_playwright  # noqa: E402
from tests.support.app import seed_cached_general_assistant  # noqa: E402
from tests.support.auth import TEST_PASSWORD, auth_header, bootstrap_admin  # noqa: E402

from octop.api.app import _install_exception_handlers, build_app  # noqa: E402
from octop.api.deps import current_user, get_server  # noqa: E402
from octop.api.routers import bot_ai_team, bot_groups  # noqa: E402
from octop.config import DatabaseConfig  # noqa: E402
from octop.infra.bot_groups import ai_team  # noqa: E402
from octop.infra.bot_groups.ai_team_domain import deliverables as deliverables_mod  # noqa: E402
from octop.infra.bot_groups.ai_team_domain.llm import _resolve_provider_endpoint  # noqa: E402
from octop.infra.crypto.sealed_repos import SealedProviderRepo  # noqa: E402
from octop.infra.db.migrate import run_migrations  # noqa: E402
from octop.infra.db.pool import SqlitePool  # noqa: E402
from octop.infra.db.rebind import persist_database_config  # noqa: E402
from octop.infra.db.repos.providers import ProviderRepo  # noqa: E402
from octop.infra.db.repos.secrets import SecretRepo  # noqa: E402
from octop.infra.db.services import RepoBundle  # noqa: E402
from octop.infra.server import OctopServer  # noqa: E402
from octop.infra.users.identity import User  # noqa: E402
from octop.infra.users.permissions import BASELINE_PERMISSIONS  # noqa: E402

FORBIDDEN_UI_TERMS = [
    "已熔断",
    "待测试",
    "human_only",
    "Tier-2",
    "8 字段",
    "组织任务巡检看板",
    "角色与提示词库",
    "共同把关",
    "参与拍板",
    "接力看板",
    "定下的规矩",
]


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _make_user(uid: int, username: str, display_name: str, role: str = "user") -> User:
    return User(
        id=uid,
        username=username,
        role=role,
        display_name=display_name,
        permissions=frozenset(BASELINE_PERMISSIONS),
        locale="zh-CN",
    )


def _clone_or_init_db(src: pathlib.Path, dst: pathlib.Path) -> bool:
    if not src.exists():
        return False
    src_conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    dst_conn = sqlite3.connect(dst)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()
    return True


def _redact(obj: Any, secrets_to_mask: list[str]) -> Any:
    if isinstance(obj, str):
        out = obj
        for sec in secrets_to_mask:
            if sec and len(sec) >= 6:
                out = out.replace(sec, "***REDACTED***")
        return out
    if isinstance(obj, list):
        return [_redact(x, secrets_to_mask) for x in obj]
    if isinstance(obj, dict):
        return {k: _redact(v, secrets_to_mask) for k, v in obj.items()}
    return obj


class _SandboxOpenAIHandler(BaseHTTPRequestHandler):
    """Local OpenAI-compatible HTTP server producing structured Markdown deliverables for sandbox runs."""

    call_count = 0

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        messages = body.get("messages") or []
        joined = "\n".join(str(m.get("content") or "") for m in messages)
        sys_prompt = str(messages[0].get("content") or "") if messages else ""
        type(self).call_count += 1
        idx = type(self).call_count

        if "专属 AI 助手" in sys_prompt:
            reply = (
                "已为你整理核心要点：储值本金与赠送金必须分账核算，退卡按原支付路径退回本金。"
                "如果这条需要全组遵守，可以直接点消息旁的「记为团队要求」。"
            )
        elif "规划" in sys_prompt and "执行" not in sys_prompt:
            reply = (
                "1. 目标拆解：明确连锁门店会员储值入账、消费扣减顺序与退卡结算闭环。\n"
                "2. 涉及职责：财务核对分账与手续费、后端保障扣减幂等、风控把关单日限额与通知。"
            )
        elif "检查" in sys_prompt or "核验" in sys_prompt:
            reply = json.dumps(
                {
                    "verdict": "passed",
                    "summary": "已核对团队要求与各方关注重点，结构完整。",
                    "fixed": "已自动补齐：退卡对账流水与异常告警说明",
                    "attention": "请财务、后端与风控同事分别核对各自负责章节",
                },
                ensure_ascii=False,
            )
        elif "经验" in sys_prompt and ("JSON" in sys_prompt or "title" in sys_prompt):
            reply = json.dumps(
                {
                    "title": "储值与退卡方案必须明确本赠分账及幂等流水校验",
                    "applicable_when": "涉及会员储值、余额扣减或退卡结算的业务方案",
                    "not_applicable_when": "仅修改门店宣传展示文案时",
                    "action_steps": "拆分本金与赠送金子账户；使用请求唯一键防重复扣减；列出退卡原路退回对账单。",
                },
                ensure_ascii=False,
            )
        else:
            # Executor / main deliverable Markdown generator (adapts cleanly to each round's revision!)
            has_bank_cancel_fallback = "银行卡注销" in joined or "弱网重复提交" in joined
            has_consistency_decision = "异步延迟扣减" in joined or "团队已统一" in joined
            has_fee_waiver = "7 日内未消费全额免手续费" in joined
            has_updated_cap = "调整为 5000 元" in joined

            cap_value = "5,000 元（超额需店长与风控双重复核）" if has_updated_cap else "10,000 元"
            fee_rule = (
                "充值 7 日内且未发生消费全额免收手续费；其余情形按实收本金 2% 扣除通道成本"
                if has_fee_waiver
                else "按门店公示规则核算退卡通道手续费"
            )

            sections = [
                "# 连锁门店会员储值与退卡结算方案",
                "",
                "## 一、账户结构与限额规则",
                "- 会员储值账户拆分为**实收本金账户**与**活动赠送金账户**独立记账。",
                f"- 单个会员单日累计储值上限为 **{cap_value}**，触发异常高频充值时自动拦截。",
                "- 赠送金处理原则：赠送金不可提现，退卡仅退还剩余实收本金。",
                "",
                "## 二、扣减顺序与退卡结算标准",
                "",
                "| 业务环节 | 结算口径 | 对账与风控要求 |",
                "| --- | --- | --- |",
                "| 门店消费扣款 | 优先扣减实收本金，本金不足再扣减赠送金 | 必须实时强一致写入门店结算流水 |",
                f"| 会员申请退卡 | 仅退还剩余实收本金（{fee_rule}） | 财务复核后原路退回支付渠道 |",
            ]
            if has_bank_cancel_fallback:
                sections.extend(
                    [
                        "| 弱网重复提交 | 凭 `member_id + request_no` 唯一键幂等拦截 | 同一请求仅生成一条扣减或退款单 |",
                        "",
                        "## 三、接口幂等与原路退回异常兜底（按后端同事意见补充）",
                        "- 所有充值、扣减、退卡接口必须校验请求唯一编号，重复点击直接返回首次处理结果。",
                        "- 原路退回失败（如原银行卡注销）时自动转入人工财务待办，禁止直接抹平账本。",
                    ]
                )
            if has_consistency_decision:
                sections.extend(
                    [
                        "",
                        "## 四、收银高峰期一致性统一决议",
                        "- 团队统一决定：节假日收银高峰期仍保持储值余额扣款实时强一致，严禁改走异步延迟扣减，防止余额超扣。",
                    ]
                )
            sections.extend(
                [
                    "",
                    "## 五、上线执行动作说明"
                    if has_consistency_decision
                    else "## 四、上线执行动作说明",
                    "- 方案最终确认通过后，系统将归档正式版方案、同步门店收银参数，并对外发送全员邮件通知各门店店长执行。",
                ]
            )
            reply = "\n".join(sections) + "\n"

        payload = {
            "id": f"chatcmpl-v31-{idx}",
            "object": "chat.completion",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": reply}}],
            "usage": {"prompt_tokens": 260, "completion_tokens": 420, "total_tokens": 680},
        }
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


@contextlib.contextmanager
def _start_sandbox_llm_server():
    port = _pick_free_port()
    server = ThreadingHTTPServer(("127.0.0.1", port), _SandboxOpenAIHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}/v1"
    finally:
        server.shutdown()
        server.server_close()


def _build_client(pool: SqlitePool, initial_user: User) -> tuple[TestClient, dict[str, User]]:
    state = {"current": initial_user}
    repos = RepoBundle.from_pool(pool)
    app = FastAPI()
    _install_exception_handlers(app)
    app.include_router(bot_ai_team.router, prefix="/api/octop-bot")
    app.include_router(bot_groups.router, prefix="/api")
    app.dependency_overrides[get_server] = lambda: SimpleNamespace(
        services=SimpleNamespace(db=pool, repos=repos),
        app_runtime=None,
    )
    app.dependency_overrides[current_user] = lambda: state["current"]
    return TestClient(app), state


def _setup_teams_users_roles(pool: SqlitePool) -> dict[str, Any]:
    ts = int(time.time())
    team_a = "ug_v31_retail_core"
    team_b = "ug_v31_franchise_ext"

    users_spec = [
        ("lin_pm", "林悦", "user", [team_a]),
        ("zhou_fin", "周岚", "user", [team_a]),
        ("chen_be", "陈默", "user", [team_a]),
        ("gu_risk", "顾言", "user", [team_a]),
        ("xu_bridge", "许航", "user", [team_a, team_b]),
        ("ma_ext", "马远", "user", [team_b]),
    ]
    users_by_key: dict[str, User] = {}

    with pool.transaction() as conn:
        admin_row = conn.execute(
            "SELECT id, username, display_name FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1"
        ).fetchone()
        if admin_row is None:
            conn.execute(
                "INSERT INTO users(username, password_hash, role, display_name, created_at) "
                "VALUES ('admin_v31', 'sandbox_nologin', 'admin', '系统管理员', ?)",
                (ts,),
            )
            admin_row = conn.execute(
                "SELECT id, username, display_name FROM users WHERE username = 'admin_v31'"
            ).fetchone()
        assert admin_row is not None
        users_by_key["admin"] = _make_user(
            int(admin_row["id"]),
            str(admin_row["username"]),
            str(admin_row["display_name"] or admin_row["username"]),
            "admin",
        )

        conn.execute(
            """
            INSERT INTO user_group(user_group_id, name, description, enabled, created_at, updated_at)
            VALUES (?, '产品研发一部', '负责门店会员储值与交易结算业务', 1, ?, ?)
            ON CONFLICT(user_group_id) DO UPDATE SET name = excluded.name, enabled = 1
            """,
            (team_a, ts, ts),
        )
        conn.execute(
            """
            INSERT INTO user_group(user_group_id, name, description, enabled, created_at, updated_at)
            VALUES (?, '外部加盟运营组', '独立加盟渠道协作团队', 1, ?, ?)
            ON CONFLICT(user_group_id) DO UPDATE SET name = excluded.name, enabled = 1
            """,
            (team_b, ts, ts),
        )
        conn.execute(
            """
            INSERT INTO user_group_member(user_group_id, user_id, role_title, responsibility, created_at)
            VALUES (?, ?, '团队管理员', '维护团队配置与模型连接', ?)
            ON CONFLICT(user_group_id, user_id) DO NOTHING
            """,
            (team_a, users_by_key["admin"].id, ts),
        )

        for uname, dname, urole, team_ids in users_spec:
            existing = conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()
            if existing is None:
                conn.execute(
                    "INSERT INTO users(username, password_hash, role, display_name, created_at) "
                    "VALUES (?, 'sandbox_nologin', ?, ?, ?)",
                    (uname, urole, dname, ts),
                )
                uid = int(
                    conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()[
                        "id"
                    ]
                )
            else:
                uid = int(existing["id"])
            for tid in team_ids:
                conn.execute(
                    """
                    INSERT INTO user_group_member(user_group_id, user_id, created_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(user_group_id, user_id) DO NOTHING
                    """,
                    (tid, uid, ts),
                )
            users_by_key[uname] = _make_user(uid, uname, dname, urole)

        custom_roles = [
            (
                "role_v31_plan",
                users_by_key["lin_pm"].id,
                "规划 AI",
                "梳理会员储值与退卡业务目标及分工重点",
                "你是产品规划 AI。请拆解会员储值与退卡结算的核心目标、边界与分工。",
            ),
            (
                "role_v31_exec",
                users_by_key["chen_be"].id,
                "执行 AI",
                "编写结构化储值结算方案、表格口径与接口幂等说明",
                "你是方案执行 AI。请输出结构清晰的 Markdown 方案，包含表格和可执行验收点。",
            ),
            (
                "role_v31_check",
                users_by_key["zhou_fin"].id,
                "检查 AI",
                "核验团队要求遵循情况、本赠分账与退卡对账完整性",
                "你是质量检查 AI。请核验方案是否满足所有团队要求并输出 JSON 检查结论。",
            ),
        ]
        for aid, owner_uid, rname, rdesc, rprompt in custom_roles:
            conn.execute(
                """
                INSERT INTO agents(
                  agent_id, user_id, name, description, system_prompt,
                  enabled, config_json, kind, is_shared, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 1, '{}', 'expert', 1, ?, ?)
                ON CONFLICT(agent_id) DO UPDATE SET
                  name = excluded.name,
                  description = excluded.description,
                  system_prompt = excluded.system_prompt,
                  is_shared = 1,
                  enabled = 1
                """,
                (aid, owner_uid, rname, rdesc, rprompt, ts, ts),
            )

        conn.execute(
            """
            INSERT INTO agents(
              agent_id, user_id, name, description, system_prompt,
              enabled, config_json, kind, is_shared, created_at, updated_at
            ) VALUES (?, ?, '林悦的私密草稿助手', '仅自己可见助手', '', 1, ?, 'expert', 0, ?, ?)
            ON CONFLICT(agent_id) DO UPDATE SET
              config_json = excluded.config_json,
              is_shared = 0,
              enabled = 1
            """,
            (
                "role_v31_private",
                users_by_key["lin_pm"].id,
                json.dumps({"octop_bot": {"private": True}}),
                ts,
                ts,
            ),
        )

    return {"users": users_by_key, "team_a": team_a, "team_b": team_b}


def _poll_task(
    client: TestClient,
    group_id: str,
    team_id: str,
    *,
    target_stages: tuple[str, ...] = ("awaiting_human", "approved", "error"),
    min_version: int = 0,
    timeout_sec: float = 30.0,
) -> dict[str, Any]:
    deadline = time.time() + timeout_sec
    detail: dict[str, Any] = {}
    while time.time() < deadline:
        res = client.get(f"/api/octop-bot/ai-team/tasks/{group_id}?team_id={team_id}")
        assert res.status_code == 200, res.text
        detail = res.json()
        grp = detail["group"]
        stage = str(grp["pipeline_stage"])
        ver = int(grp["current_version"] or 0)
        if stage == "error" and "error" in target_stages:
            return detail
        if stage in target_stages and ver >= min_version:
            return detail
        time.sleep(0.08)
    return detail


async def _run_browser_ui_walkthrough() -> dict[str, Any]:
    """Launch an isolated live server + Chrome for Testing to verify UI copy, diff, and responsive themes."""
    tmp_root = pathlib.Path(tempfile.mkdtemp(prefix="oteam_v31_ui_"))
    home = tmp_root / ".octop"
    home.mkdir(parents=True, exist_ok=True)

    os.environ["OCTOP_PORTAL_ORIGIN"] = ""
    os.environ["OCTOP_AI_TEAM_DEMO"] = "1"
    os.environ["OCTOP_DEMO_MODE"] = "1"

    seed_cached_general_assistant(home)
    srv = OctopServer(home=home)
    await srv.start()
    if not srv.database_bound:
        persist_database_config(srv.paths.config, DatabaseConfig())
        await srv.bind_control_plane()
    if srv.app_runtime is not None:
        await srv.app_runtime.proactive_scheduler.shutdown()
        srv.app_runtime.proactive_scheduler.suspend()

    app = build_app(srv)
    port = _pick_free_port()
    base_url = f"http://127.0.0.1:{port}"
    uv_server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    server_task = asyncio.create_task(uv_server.serve())

    cft_candidates = [
        pathlib.Path.home()
        / ".cache"
        / "puppeteer"
        / "chrome"
        / "win64-150.0.7871.24"
        / "chrome-win64"
        / "chrome.exe",
    ]
    exe_path = next((str(p) for p in cft_candidates if p.exists()), None)
    screenshots: list[str] = []
    page_errors: list[str] = []
    forbidden_hits: list[str] = []

    try:
        async with httpx.AsyncClient(base_url=base_url, timeout=20.0) as hc:
            for _ in range(40):
                try:
                    if (await hc.get("/api/auth/status")).status_code == 200:
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.15)

            await bootstrap_admin(hc, home, username="linyue", password=TEST_PASSWORD)
            admin_hdr = await auth_header(hc, username="linyue", password=TEST_PASSWORD)
            token = admin_hdr["Authorization"].removeprefix("Bearer ").strip()
            seed_resp = await hc.post("/api/octop-bot/ai-team/seed-demo", headers=admin_hdr)
            assert seed_resp.status_code == 200, seed_resp.text

        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True, executable_path=exe_path)
            try:
                # 1. Desktop Light: Panorama Board + Task Detail Visual Diff
                ctx_light = await browser.new_context(
                    viewport={"width": 1440, "height": 900}, color_scheme="light"
                )
                await ctx_light.add_init_script(
                    f"window.localStorage.setItem('auth_token', {token!r});"
                )
                page = await ctx_light.new_page()
                page.on("pageerror", lambda exc: page_errors.append(str(exc)))

                await page.goto(f"{base_url}/", wait_until="domcontentloaded")
                await page.get_by_text("团队任务", exact=True).first.wait_for(timeout=15000)
                await page.wait_for_timeout(500)
                close_btn = page.locator(".octop-modal-close")
                if await close_btn.count() > 0 and await close_btn.first.is_visible():
                    await close_btn.first.click()
                    await page.wait_for_timeout(250)

                await page.get_by_text("团队任务", exact=True).first.click()
                await page.wait_for_url("**/octop-bot**")
                await page.get_by_text("待你处理").first.wait_for(timeout=15000)
                if await close_btn.count() > 0 and await close_btn.first.is_visible():
                    await close_btn.first.click()
                    await page.wait_for_timeout(250)

                board_text = await page.inner_text("body")
                for term in FORBIDDEN_UI_TERMS:
                    if term in board_text:
                        forbidden_hits.append(f"board_light:{term}")
                p1 = ARTIFACTS_DIR / "v31_ui_board_light.png"
                await page.screenshot(path=str(p1))
                screenshots.append(p1.name)

                await page.get_by_text("客户 A 会员积分系统方案").first.click()
                await page.get_by_text("对比改动").first.wait_for(timeout=10000)
                detail_text = await page.inner_text("body")
                for term in FORBIDDEN_UI_TERMS:
                    if term in detail_text:
                        forbidden_hits.append(f"detail_light:{term}")
                p2 = ARTIFACTS_DIR / "v31_ui_detail_diff_light.png"
                await page.screenshot(path=str(p2))
                screenshots.append(p2.name)
                await ctx_light.close()

                # 2. Desktop Dark + Mobile Dark
                ctx_dark = await browser.new_context(
                    viewport={"width": 1440, "height": 900}, color_scheme="dark"
                )
                await ctx_dark.add_init_script(
                    f"window.localStorage.setItem('auth_token', {token!r});"
                )
                dpage = await ctx_dark.new_page()
                dpage.on("pageerror", lambda exc: page_errors.append(str(exc)))
                await dpage.goto(f"{base_url}/octop-bot", wait_until="domcontentloaded")
                await dpage.get_by_text("待你处理").first.wait_for(timeout=15000)
                await dpage.wait_for_timeout(500)
                dclose = dpage.locator(".octop-modal-close")
                if await dclose.count() > 0 and await dclose.first.is_visible():
                    await dclose.first.click()
                    await dpage.wait_for_timeout(250)

                await dpage.get_by_text("客户 A 会员积分系统方案").first.click()
                await dpage.get_by_text("对比改动").first.wait_for(timeout=10000)
                p3 = ARTIFACTS_DIR / "v31_ui_detail_diff_dark.png"
                await dpage.screenshot(path=str(p3))
                screenshots.append(p3.name)

                await dpage.get_by_text("团队要求", exact=True).first.click()
                await dpage.wait_for_url("**/octop-bot/experiences**")
                await dpage.get_by_text("团队要求 · 大家定下的要求和总结的经验").wait_for(
                    timeout=10000
                )
                rules_text = await dpage.inner_text("body")
                for term in FORBIDDEN_UI_TERMS:
                    if term in rules_text:
                        forbidden_hits.append(f"rules_dark:{term}")
                p4 = ARTIFACTS_DIR / "v31_ui_rules_dark.png"
                await dpage.screenshot(path=str(p4))
                screenshots.append(p4.name)

                await dpage.set_viewport_size({"width": 390, "height": 844})
                await dpage.goto(f"{base_url}/octop-bot", wait_until="domcontentloaded")
                await dpage.get_by_text("待你处理").first.wait_for(timeout=15000)
                await dpage.wait_for_timeout(400)
                p5 = ARTIFACTS_DIR / "v31_ui_mobile_dark.png"
                await dpage.screenshot(path=str(p5))
                screenshots.append(p5.name)
                await ctx_dark.close()
            finally:
                await browser.close()
    finally:
        uv_server.should_exit = True
        with contextlib.suppress(Exception):
            await asyncio.wait_for(server_task, timeout=3.0)
        await srv.stop()
        shutil.rmtree(tmp_root, ignore_errors=True)

    return {
        "screenshots": screenshots,
        "page_errors": page_errors,
        "forbidden_hits": forbidden_hits,
    }


def main() -> None:
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    secrets_to_mask: list[str] = ["sk-v31-fernet-check-secret-8888", "sk-v31-local-sandbox-key"]
    checks: list[dict[str, Any]] = []
    summary: dict[str, Any] = {"checks": checks}

    def record_check(code: str, title: str, passed: bool, detail: Any = None) -> None:
        checks.append({"code": code, "title": title, "passed": bool(passed), "detail": detail})
        status = "PASS" if passed else "FAIL"
        print(f"[CHECK {status}] {code} ({title}): {detail}", flush=True)
        if not passed:
            raise AssertionError(f"Check failed [{code}]: {detail}")

    with (
        tempfile.TemporaryDirectory(prefix="oteam_v31_case_") as tmpdir,
        _start_sandbox_llm_server() as sandbox_llm_base_url,
    ):
        tmp = pathlib.Path(tmpdir)
        db_path = tmp / "v31_sandbox.db"
        cloned = _clone_or_init_db(SOURCE_DB, db_path)
        pool = SqlitePool(db_path)
        client_stack = contextlib.ExitStack()

        try:
            run_migrations(pool)

            sealed_repo = SealedProviderRepo(ProviderRepo(pool), SecretRepo(pool))
            for prov in sealed_repo.list_all():
                if getattr(prov, "api_key", None):
                    secrets_to_mask.append(str(prov.api_key))

            # 1. Schema v31 & removal of legacy budget/halt columns from API payloads
            with pool.connect() as conn:
                ver_row = conn.execute("SELECT version FROM _schema_version").fetchone()
                schema_ver = int(ver_row["version"]) if ver_row else 0
                bg_cols = {
                    str(r["name"]) for r in conn.execute("PRAGMA table_info(bot_groups)").fetchall()
                }
                ugm_cols = {
                    str(r["name"])
                    for r in conn.execute("PRAGMA table_info(user_group_member)").fetchall()
                }
                tables = {
                    str(r["name"])
                    for r in conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    ).fetchall()
                }

            ctx = _setup_teams_users_roles(pool)
            users: dict[str, User] = ctx["users"]
            team_a: str = ctx["team_a"]
            team_b: str = ctx["team_b"]
            client_raw, state = _build_client(pool, users["admin"])
            client = client_stack.enter_context(client_raw)

            ov_init = client.get(f"/api/octop-bot/ai-team/overview?team_id={team_a}")
            assert ov_init.status_code == 200, ov_init.text

            record_check(
                "01_schema_v31_and_clean_contract",
                "数据库升级与多人协作结构就绪",
                schema_ver >= 31
                and {
                    "creator_user_id",
                    "approver_user_id",
                    "conflict_json",
                    "execution_json",
                    "error_message",
                }.issubset(bg_cols)
                and {"role_title", "responsibility"}.issubset(ugm_cols)
                and {"task_collaborators", "task_human_requests"}.issubset(tables),
                {
                    "cloned_runtime_db": cloned,
                    "schema_version": schema_ver,
                    "new_tables": ["task_collaborators", "task_human_requests"],
                },
            )

            # 2. Encrypted LLM config at rest + Honest error when unconfigured + Retry after connecting LLM
            dummy_secret = "sk-v31-fernet-check-secret-8888"
            r_put_enc = client.put(
                "/api/octop-bot/ai-team/llm-config",
                json={
                    "provider_name": "EncVerifyProvider",
                    "base_url": "https://example.invalid/v1",
                    "model": "enc-check-model",
                    "api_key": dummy_secret,
                    "enabled": False,
                },
            )
            assert r_put_enc.status_code == 200, r_put_enc.text
            with pool.connect() as conn:
                raw_cfg_val = str(
                    (
                        conn.execute(
                            "SELECT value FROM settings WHERE key = ?",
                            (ai_team.LLM_CONFIG_KEY,),
                        ).fetchone()
                        or {"value": ""}
                    )["value"]
                )
            masked_cfg = client.get("/api/octop-bot/ai-team/llm-config").json()

            # Clear LLM config so sandbox has NO enabled provider -> verify honest error (zero fake markdown!)
            with pool.transaction() as conn:
                conn.execute("DELETE FROM settings WHERE key = ?", (ai_team.LLM_CONFIG_KEY,))
                conn.execute("UPDATE providers SET enabled = 0")

            state["current"] = users["lin_pm"]
            r_unconf_task = client.post(
                "/api/octop-bot/ai-team/tasks",
                json={
                    "name": "模型未连接真实报错校验任务",
                    "project_id": "member-stored-value",
                    "goal": "验证未连接可用模型时绝不拼凑假文档，而是直接提示错误并支持一键重试。",
                    "input_content": "会员储值与退卡基础规则说明。",
                    "team_id": team_a,
                },
            )
            assert r_unconf_task.status_code == 200, r_unconf_task.text
            unconf_gid = r_unconf_task.json()["group"]["group_id"]
            unconf_detail = _poll_task(
                client, unconf_gid, team_a, target_stages=("error",), timeout_sec=10.0
            )
            unconf_stage = unconf_detail["group"]["pipeline_stage"]
            unconf_versions = unconf_detail["deliverable_versions"]

            # Now connect the sandbox OpenAI-compatible HTTP model server (or live external if set via env)
            live_ep = _resolve_provider_endpoint(pool)
            active_base_url = live_ep[0] if live_ep else sandbox_llm_base_url
            active_model = live_ep[2] if live_ep else "sandbox-gpt-v31"
            state["current"] = users["admin"]
            r_enable_llm = client.put(
                "/api/octop-bot/ai-team/llm-config",
                json={
                    "provider_name": "本地验收模型服务",
                    "base_url": active_base_url,
                    "model": active_model,
                    "api_key": "sk-v31-local-sandbox-key",
                    "enabled": True,
                },
            )
            assert r_enable_llm.status_code == 200, r_enable_llm.text

            # Retry the failed task -> succeeds and produces v1!
            state["current"] = users["lin_pm"]
            r_retry = client.post(f"/api/octop-bot/ai-team/tasks/{unconf_gid}/retry")
            assert r_retry.status_code == 200, r_retry.text
            retried_detail = _poll_task(
                client,
                unconf_gid,
                team_a,
                target_stages=("awaiting_human",),
                min_version=1,
                timeout_sec=15.0,
            )

            record_check(
                "02_honest_llm_error_and_retry",
                "密钥加密存储、未配模型真实报错与一键重试恢复",
                dummy_secret not in raw_cfg_val
                and "gAAAAA" in raw_cfg_val
                and dummy_secret not in json.dumps(masked_cfg)
                and unconf_stage == "error"
                and len(unconf_versions) == 0
                and retried_detail["group"]["pipeline_stage"] == "awaiting_human"
                and int(retried_detail["group"]["current_version"]) == 1,
                {
                    "encrypted_at_rest": "gAAAAA" in raw_cfg_val,
                    "unconfigured_stage": unconf_stage,
                    "fake_versions_when_unconfigured": len(unconf_versions),
                    "stage_after_retry": retried_detail["group"]["pipeline_stage"],
                    "version_after_retry": retried_detail["group"]["current_version"],
                },
            )

            # 3. My AI private workspace & one-click promote to Team Rules
            member_rule_seeds = [
                (
                    "zhou_fin",
                    "财务 · 本金与赠送金分账核算",
                    "会员储值实收本金与活动赠送金必须分账核算，赠送金不可提现，退卡仅退剩余实收本金。",
                    "储值本金与赠送金分账且赠送金不可提现",
                ),
                (
                    "gu_risk",
                    "风控 · 单日充值限额规则",
                    "单个会员单日累计储值上限为 10000 元，异常高频充值自动拦截。",
                    "单会员单日累计储值上限 10000 元",
                ),
            ]
            created_rules: list[dict[str, Any]] = []
            for ukey, t_title, msg_text, r_title in member_rule_seeds:
                state["current"] = users[ukey]
                r_th = client.post(
                    "/api/octop-bot/ai-team/my-ai/threads",
                    json={
                        "title": t_title,
                        "project_id": "member-stored-value",
                        "team_id": team_a,
                    },
                )
                assert r_th.status_code == 200, r_th.text
                th_json = r_th.json()
                assert th_json["visibility"] == "private"
                tid = th_json["thread_id"]

                r_m = client.post(
                    f"/api/octop-bot/ai-team/my-ai/threads/{tid}/messages",
                    json={"content": msg_text},
                )
                assert r_m.status_code == 200, r_m.text
                msg_pk = int(r_m.json()["user_message"]["msg_pk"])

                r_prom = client.post(
                    "/api/octop-bot/ai-team/my-ai/promote-rule",
                    json={
                        "title": r_title,
                        "statement": msg_text,
                        "thread_id": tid,
                        "msg_pk": msg_pk,
                        "project_id": "member-stored-value",
                        "team_id": team_a,
                    },
                )
                assert r_prom.status_code == 200, r_prom.text
                created_rules.append(r_prom.json())

            # Colleague cannot overwrite周岚's rule
            state["current"] = users["chen_be"]
            r_illegal_edit = client.patch(
                f"/api/octop-bot/ai-team/requirements/{created_rules[0]['req_id']}",
                json={"statement": "他人试图擅自篡改财务规则"},
            )

            record_check(
                "03_my_ai_private_and_promote_rule",
                "「我的 AI」默认私密思考与一键记为团队要求",
                len(created_rules) == 2
                and all(r["status"] == "active" for r in created_rules)
                and r_illegal_edit.status_code == 403,
                {
                    "promoted_rule_ids": [r["req_id"] for r in created_rules],
                    "cross_member_overwrite_blocked": r_illegal_edit.status_code,
                },
            )

            # 4. Cross-team isolation & private bot guard
            state["current"] = users["xu_bridge"]
            r_ext_rule = client.post(
                "/api/octop-bot/ai-team/my-ai/promote-rule",
                json={
                    "title": "外部加盟独立返点规则",
                    "statement": "TEAM_B_SECRET_REBATE 仅外部加盟运营组可见",
                    "project_id": "member-stored-value",
                    "team_id": team_b,
                },
            )
            assert r_ext_rule.status_code == 200, r_ext_rule.text
            ext_req_id = r_ext_rule.json()["req_id"]

            state["current"] = users["lin_pm"]
            reqs_team_a = client.get(f"/api/octop-bot/ai-team/requirements?team_id={team_a}").json()
            r_priv_bot_guard = client.post(
                "/api/octop-bot/ai-team/tasks",
                json={
                    "name": "私密助手入群拦截测试",
                    "project_id": "member-stored-value",
                    "goal": "测试私密助手不可用于共享任务",
                    "team_id": team_a,
                    "member_agent_ids": ["role_v31_plan", "role_v31_private"],
                },
            )

            state["current"] = users["ma_ext"]
            outsider_codes = {
                "overview": client.get(
                    f"/api/octop-bot/ai-team/overview?team_id={team_a}"
                ).status_code,
                "tasks": client.get(f"/api/octop-bot/ai-team/tasks?team_id={team_a}").status_code,
                "requirements": client.get(
                    f"/api/octop-bot/ai-team/requirements?team_id={team_a}"
                ).status_code,
                "experiences": client.get(
                    f"/api/octop-bot/ai-team/experiences?team_id={team_a}"
                ).status_code,
            }

            record_check(
                "04_cross_team_isolation_and_private_bot_guard",
                "跨团队数据物理隔离与私密助手保护",
                ext_req_id not in {r["req_id"] for r in reqs_team_a}
                and r_priv_bot_guard.status_code == 400
                and all(c == 403 for c in outsider_codes.values()),
                {
                    "no_bridge_rule_leak": ext_req_id not in {r["req_id"] for r in reqs_team_a},
                    "private_bot_rejected": r_priv_bot_guard.status_code,
                    "outsider_403s": outsider_codes,
                },
            )

            # 5. Member duties & auto-matching collaborators + separated creator vs approver
            state["current"] = users["admin"]
            duties_spec = [
                ("lin_pm", "产品负责人", "负责门店会员储值与退卡业务体验及范围定义"),
                ("zhou_fin", "财务负责人", "负责储值实收本金、赠送金分账与退卡对账审批"),
                ("chen_be", "后端负责人", "负责储值扣减接口、幂等键与原路退款流水实现"),
                ("gu_risk", "风控负责人", "负责单日充值限额、防刷拦截与异常交易监控"),
            ]
            for ukey, rtitle, resp_text in duties_spec:
                r_duty = client.patch(
                    f"/api/octop-bot/ai-team/teams/{team_a}/members/{users[ukey].id}",
                    json={"role_title": rtitle, "responsibility": resp_text},
                )
                assert r_duty.status_code == 200, r_duty.text

            # 6. need_info supplement check on concise task
            state["current"] = users["lin_pm"]
            r_short = client.post(
                "/api/octop-bot/ai-team/tasks",
                json={
                    "name": "储值卡",
                    "project_id": "member-stored-value",
                    "goal": "",
                    "input_content": "",
                    "team_id": team_a,
                },
            )
            assert r_short.status_code == 200, r_short.text
            short_gid = r_short.json()["group"]["group_id"]
            short_stage_0 = r_short.json()["group"]["pipeline_stage"]
            r_sup = client.post(
                f"/api/octop-bot/ai-team/groups/{short_gid}/messages",
                json={
                    "text": "需要梳理门店储值充值、消费扣减和退卡规则，产出完整评审方案。",
                    "attachment_name": "门店调研纪要.md",
                    "attachment_content": "直营店共 120 家，支持微信与支付宝原路退卡。",
                },
            )
            assert r_sup.status_code == 200, r_sup.text
            short_after = _poll_task(
                client, short_gid, team_a, target_stages=("awaiting_human",), min_version=1
            )

            record_check(
                "05_need_info_supplement_to_v1",
                "简略任务先提问补充、补齐背景后自动生成初稿",
                short_stage_0 == "need_info"
                and short_after["group"]["pipeline_stage"] == "awaiting_human"
                and int(short_after["group"]["current_version"]) == 1,
                {
                    "initial_stage": short_stage_0,
                    "after_supplement_stage": short_after["group"]["pipeline_stage"],
                    "version": short_after["group"]["current_version"],
                },
            )

            # Main flagship task:林悦 initiates, designates周岚 (Finance Lead) as final approver!
            state["current"] = users["lin_pm"]
            r_main = client.post(
                "/api/octop-bot/ai-team/tasks",
                json={
                    "name": "连锁门店会员储值与退卡结算方案",
                    "project_id": "member-stored-value",
                    "goal": "明确会员储值本金与赠送金分账、单日充值限额、接口扣减与退卡结算流程",
                    "input_doc_name": "储值业务立项说明.md",
                    "input_content": "适用全国 120 家直营门店，需兼顾财务分账合规、接口防重扣与风控限额。",
                    "acceptance_criteria": "包含账户分账规则、退卡结算表格及上线执行步骤",
                    "approver_user_id": users["zhou_fin"].id,
                    "team_id": team_a,
                    "member_agent_ids": ["role_v31_plan", "role_v31_exec", "role_v31_check"],
                },
            )
            assert r_main.status_code == 200, r_main.text
            gid = r_main.json()["group"]["group_id"]
            v1_detail = _poll_task(
                client, gid, team_a, target_stages=("awaiting_human",), min_version=1
            )
            grp_v1 = v1_detail["group"]
            v1_doc = str(v1_detail["deliverable_versions"][0]["content_md"])
            collab_ids = {int(c["user_id"]) for c in grp_v1["collaborators"]}
            legacy_leaked = [
                k
                for k in ("budget_limit_cents", "budget_used_cents", "max_revisions", "halt_reason")
                if k in grp_v1
            ]

            record_check(
                "06_duty_routing_and_separated_approver",
                "发起人与最终确认人分离、按职责自动匹配参与同事并引用团队要求",
                int(grp_v1["creator_user_id"]) == users["lin_pm"].id
                and int(grp_v1["approver_user_id"]) == users["zhou_fin"].id
                and users["chen_be"].id in collab_ids
                and users["gu_risk"].id in collab_ids
                and grp_v1["referenced_rules_count"] >= 2
                and len(legacy_leaked) == 0,
                {
                    "creator": grp_v1["creator_name"],
                    "approver": grp_v1["approver_name"],
                    "auto_collaborators": [c["user_name"] for c in grp_v1["collaborators"]],
                    "referenced_rules_count": grp_v1["referenced_rules_count"],
                    "legacy_fields_leaked": legacy_leaked,
                },
            )

            # 7. Same-team colleague (陈默, Backend Lead — NOT the approver!) submits revision -> v2 + auto experience
            state["current"] = users["chen_be"]
            r_colleague_rev = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/1/reject",
                json={
                    "comment": "请补充弱网重复提交的幂等唯一键校验，并明确原银行卡注销无法原路退回时的财务异常处理。"
                },
            )
            assert r_colleague_rev.status_code == 200, r_colleague_rev.text
            v2_detail = _poll_task(
                client, gid, team_a, target_stages=("awaiting_human",), min_version=2
            )
            v2_doc = str(v2_detail["deliverable_versions"][0]["content_md"])
            chen_collab = next(
                c
                for c in v2_detail["group"]["collaborators"]
                if int(c["user_id"]) == users["chen_be"].id
            )
            r_exp_create = client.post(
                "/api/octop-bot/ai-team/experiences",
                json={
                    "title": "储值与退卡方案必须包含幂等防重与原路退回异常转人工兜底",
                    "statement": "所有扣减与退卡接口须校验请求唯一键，原银行卡注销无法原路退回时自动转入人工财务待办。",
                    "project_id": "member-stored-value",
                    "source_group_id": gid,
                    "team_id": team_a,
                },
            )
            assert r_exp_create.status_code == 200, r_exp_create.text
            exp_id = r_exp_create.json()["exp_id"]
            r_exp_dis = client.post(f"/api/octop-bot/ai-team/experiences/{exp_id}/disable")
            assert r_exp_dis.status_code == 200 and r_exp_dis.json()["status"] == "disabled"
            r_exp_reen = client.post(
                f"/api/octop-bot/ai-team/experiences/{exp_id}/publish", json={}
            )
            assert r_exp_reen.status_code == 200 and r_exp_reen.json()["status"] == "published"
            exps_list = client.get(f"/api/octop-bot/ai-team/experiences?team_id={team_a}").json()

            record_check(
                "07_colleague_revision_v2_and_experience",
                "非确认人同事直接提修改意见生成第 2 版并沉淀团队经验（含停用与恢复）",
                int(v2_detail["group"]["current_version"]) == 2
                and "幂等" in v2_doc
                and chen_collab["status"] == "revised"
                and any(e["exp_id"] == exp_id and e["status"] == "published" for e in exps_list),
                {
                    "new_version": v2_detail["group"]["current_version"],
                    "chen_status": chen_collab["status"],
                    "has_markdown_table": "| 业务环节 |" in v2_doc,
                    "experience_id": exp_id,
                    "experiences_count": len(exps_list),
                },
            )

            # 8. Opinion conflict detection & unified resolution -> v3
            # Current v2 says "必须实时强一致"; 顾言 proposes "异步队列最终一致" -> triggers conflict card!
            state["current"] = users["gu_risk"]
            r_conflict = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/messages",
                json={"text": "节假日收银高峰期并发大，建议扣款流水改走异步队列最终一致处理。"},
            )
            assert r_conflict.status_code == 200, r_conflict.text
            conflict_obj = r_conflict.json().get("conflict")

            # While conflict is unresolved, approval must be blocked (400)
            state["current"] = users["zhou_fin"]
            r_approve_during_conflict = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/2/approve",
                json={"confirmed_high_risk": True},
            )

            # Final approver周岚 resolves the conflict by clicking the first option in conflict['options'] -> AI generates v3!
            assert conflict_obj is not None and conflict_obj.get("options")
            r_resolve = client.post(
                f"/api/octop-bot/ai-team/tasks/{gid}/conflict/resolve",
                json={"chosen_option": conflict_obj["options"][0]},
            )
            assert r_resolve.status_code == 200, r_resolve.text
            v3_detail = _poll_task(
                client, gid, team_a, target_stages=("awaiting_human",), min_version=3
            )
            v3_doc = str(v3_detail["deliverable_versions"][0]["content_md"])

            record_check(
                "08_opinion_conflict_detection_and_resolution",
                "同事意见冲突自动拦截并统一拍板生成第 3 版",
                conflict_obj is not None
                and r_approve_during_conflict.status_code == 400
                and v3_detail["group"]["conflict"] is None
                and int(v3_detail["group"]["current_version"]) == 3,
                {
                    "conflict_topic": conflict_obj.get("topic") if conflict_obj else None,
                    "approve_blocked_on_conflict": r_approve_during_conflict.status_code,
                    "resolved_version": v3_detail["group"]["current_version"],
                },
            )

            # 9. @Ask Colleague (`human-requests`) + reply with `save_as_rule=True` -> v4
            state["current"] = users["lin_pm"]
            r_ask = client.post(
                "/api/octop-bot/ai-team/human-requests",
                json={
                    "group_id": gid,
                    "target_user_id": users["zhou_fin"].id,
                    "question": "充值后未消费退卡是否免收通道手续费？",
                    "context": "门店反馈新客充错金额当天退卡扣手续费容易引发投诉。",
                    "options": ["7 日内未消费全额免手续费", "统一按 2% 收取手续费"],
                },
            )
            assert r_ask.status_code == 200, r_ask.text
            hr_id = r_ask.json()["request_id"]

            # Approval blocked while human request is pending
            state["current"] = users["zhou_fin"]
            r_block_pending_hr = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/3/approve",
                json={"confirmed_high_risk": True},
            )

            r_reply_hr = client.post(
                f"/api/octop-bot/ai-team/human-requests/{hr_id}/reply",
                json={
                    "answer": "7 日内未消费全额免手续费，其余按实收本金 2% 扣除通道成本",
                    "save_as_rule": True,
                },
            )
            assert r_reply_hr.status_code == 200, r_reply_hr.text
            v4_detail = _poll_task(
                client, gid, team_a, target_stages=("awaiting_human",), min_version=4
            )
            reqs_after_hr = client.get(
                f"/api/octop-bot/ai-team/requirements?team_id={team_a}"
            ).json()

            record_check(
                "09_ask_colleague_decision_and_save_rule",
                "「@找同事确认」阻塞把关、答复自动改稿并同步记为团队要求",
                r_block_pending_hr.status_code == 400
                and int(v4_detail["group"]["current_version"]) == 4
                and len(reqs_after_hr) >= 3,
                {
                    "request_id": hr_id,
                    "blocked_while_pending": r_block_pending_hr.status_code,
                    "version_after_reply": v4_detail["group"]["current_version"],
                    "total_active_rules": len(reqs_after_hr),
                },
            )

            # 10. Requirement update stale alert & one-click sync (`sync-requirement`) -> v5
            risk_rule_id = created_rules[1]["req_id"]
            state["current"] = users["gu_risk"]
            r_upd_rule = client.patch(
                f"/api/octop-bot/ai-team/requirements/{risk_rule_id}",
                json={
                    "statement": "单会员单日累计储值上限调整为 5000 元，超额需店长与风控双重复核。"
                },
            )
            assert r_upd_rule.status_code == 200, r_upd_rule.text
            before_sync = client.get(f"/api/octop-bot/ai-team/tasks/{gid}?team_id={team_a}").json()
            stale_before = list(before_sync["stale_requirement_ids"])

            state["current"] = users["lin_pm"]
            r_sync = client.post(
                f"/api/octop-bot/ai-team/tasks/{gid}/sync-requirement",
                json={"req_id": risk_rule_id},
            )
            assert r_sync.status_code == 200, r_sync.text
            v5_detail = _poll_task(
                client, gid, team_a, target_stages=("awaiting_human",), min_version=5
            )
            v5_doc = str(v5_detail["deliverable_versions"][0]["content_md"])

            record_check(
                "10_stale_rule_alert_and_one_click_sync",
                "团队要求更新提醒并一键按最新要求自动改稿",
                risk_rule_id in stale_before
                and risk_rule_id not in v5_detail["stale_requirement_ids"]
                and int(v5_detail["group"]["current_version"]) == 5
                and "5,000 元" in v5_doc,
                {
                    "stale_before_sync": stale_before,
                    "stale_after_sync": v5_detail["stale_requirement_ids"],
                    "synced_version": v5_detail["group"]["current_version"],
                },
            )

            # 11. Collaborator gate: prevent premature approval until ALL collaborators confirm!
            cur_ver = int(v5_detail["group"]["current_version"])
            # Also test `set-approver` transfer round-trip (周岚 -> 林悦 -> 周岚)
            state["current"] = users["zhou_fin"]
            r_tr1 = client.post(
                f"/api/octop-bot/ai-team/tasks/{gid}/set-approver",
                json={"approver_user_id": users["lin_pm"].id},
            )
            assert (
                r_tr1.status_code == 200 and r_tr1.json()["approver_user_id"] == users["lin_pm"].id
            )
            state["current"] = users["lin_pm"]
            r_tr2 = client.post(
                f"/api/octop-bot/ai-team/tasks/{gid}/set-approver",
                json={"approver_user_id": users["zhou_fin"].id},
            )
            assert (
                r_tr2.status_code == 200
                and r_tr2.json()["approver_user_id"] == users["zhou_fin"].id
            )

            # Premature approval by周岚 BEFORE 陈默 and 顾言 confirm -> must be 400!
            state["current"] = users["zhou_fin"]
            r_premature_app = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{cur_ver}/approve",
                json={"confirmed_high_risk": True},
            )
            # Non-approver (陈默) trying to approve -> must be 403!
            state["current"] = users["chen_be"]
            r_non_approver_403 = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{cur_ver}/approve",
                json={"confirmed_high_risk": True},
            )

            # All pending collaborators confirm their responsible sections
            current_collabs = client.get(
                f"/api/octop-bot/ai-team/tasks/{gid}?team_id={team_a}"
            ).json()["group"]["collaborators"]
            for c_item in current_collabs:
                uid = int(c_item["user_id"])
                matched_user = next(u for u in users.values() if u.id == uid)
                state["current"] = matched_user
                rc = client.post(
                    f"/api/octop-bot/ai-team/tasks/{gid}/collaborators",
                    json={"action": "confirm"},
                )
                assert rc.status_code == 200, rc.text

            record_check(
                "11_multi_human_collaborator_signoff_gate",
                "参与人未全部确认前拦截自我审批、支持换人确认与全员核对放行",
                r_premature_app.status_code == 400
                and r_non_approver_403.status_code == 403
                and len(current_collabs) >= 2,
                {
                    "premature_approve_blocked": r_premature_app.status_code,
                    "non_approver_blocked": r_non_approver_403.status_code,
                    "confirmed_collaborators": [c["user_name"] for c in current_collabs],
                },
            )

            # 12. Execution Interception Layer 1: High-risk / irreversible action checklist gate
            state["current"] = users["zhou_fin"]
            exec_plan = client.get(f"/api/octop-bot/ai-team/tasks/{gid}?team_id={team_a}").json()[
                "group"
            ]["execution_plan"]
            r_no_risk_check = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{cur_ver}/approve",
                json={"confirmed_high_risk": False},
            )

            record_check(
                "12_exec_guard_layer1_risk_checklist",
                "审批后第 1 层拦截：包含对外通知等不可自动撤回动作时强制勾选确认",
                bool(exec_plan["has_high_risk"])
                and any(not s["reversible"] for s in exec_plan["steps"])
                and r_no_risk_check.status_code == 400,
                {
                    "has_high_risk": exec_plan["has_high_risk"],
                    "steps": [
                        {"label": s["label"], "risk": s["risk"], "reversible": s["reversible"]}
                        for s in exec_plan["steps"]
                    ],
                    "unconfirmed_blocked": r_no_risk_check.status_code,
                },
            )

            # 13. Execution Interception Layer 2: 8-second countdown & instant cancel (zero side effects)
            r_app_countdown = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{cur_ver}/approve",
                json={"confirmed_high_risk": True},
            )
            assert r_app_countdown.status_code == 200, r_app_countdown.text
            stage_in_countdown = r_app_countdown.json()["pipeline_stage"]

            r_cancel_countdown = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/execution/cancel")
            assert r_cancel_countdown.status_code == 200, r_cancel_countdown.text
            stage_after_cancel = r_cancel_countdown.json()["pipeline_stage"]

            record_check(
                "13_exec_guard_layer2_countdown_undo",
                "审批后第 2 层拦截：8 秒缓冲倒计时内一键撤销，外部动作零执行",
                stage_in_countdown == "exec_countdown"
                and stage_after_cancel == "awaiting_human"
                and r_cancel_countdown.json()["execution"] is None,
                {
                    "countdown_stage": stage_in_countdown,
                    "after_cancel_stage": stage_after_cancel,
                },
            )

            # 14. Execution Interception Layer 3: Live step monitor, colleague Emergency Stop, Rollback, & Final Completion
            state["current"] = users["zhou_fin"]
            assert (
                client.post(
                    f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{cur_ver}/approve",
                    json={"confirmed_high_risk": True},
                ).status_code
                == 200
            )
            r_start_now = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/execution/start-now")
            assert r_start_now.status_code == 200, r_start_now.text
            stage_executing = r_start_now.json()["pipeline_stage"]

            # Colleague 顾言 (Risk Lead, NOT the approver!) hits Emergency Stop!
            state["current"] = users["gu_risk"]
            r_colleague_stop = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/execution/stop")
            assert r_colleague_stop.status_code == 200, r_colleague_stop.text
            stop_json = r_colleague_stop.json()

            # Approver 周岚 rolls back reversible steps & returns task to awaiting_human
            state["current"] = users["zhou_fin"]
            r_rollback = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/execution/rollback")
            assert r_rollback.status_code == 200, r_rollback.text

            # Re-approve and let execution complete cleanly to `approved`
            orig_cd = deliverables_mod._EXEC_COUNTDOWN_SECONDS
            orig_step = deliverables_mod._EXEC_STEP_SECONDS
            deliverables_mod._EXEC_COUNTDOWN_SECONDS = 0.03
            deliverables_mod._EXEC_STEP_SECONDS = 0.03
            try:
                r_final_app = client.post(
                    f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{cur_ver}/approve",
                    json={"confirmed_high_risk": True},
                )
                assert r_final_app.status_code == 200, r_final_app.text
                final_detail = _poll_task(
                    client,
                    gid,
                    team_a,
                    target_stages=("approved",),
                    min_version=cur_ver,
                    timeout_sec=10.0,
                )
            finally:
                deliverables_mod._EXEC_COUNTDOWN_SECONDS = orig_cd
                deliverables_mod._EXEC_STEP_SECONDS = orig_step

            record_check(
                "14_exec_guard_layer3_colleague_stop_rollback_and_complete",
                "审批后第 3 层拦截：同事紧急停止、撤回已做操作与最终执行完成锁定",
                stage_executing == "executing_actions"
                and stop_json["pipeline_stage"] == "exec_stopped"
                and stop_json["execution"]["stopped_by_name"] == "顾言"
                and r_rollback.json()["pipeline_stage"] == "awaiting_human"
                and final_detail["group"]["pipeline_stage"] == "approved",
                {
                    "executing_stage": stage_executing,
                    "stopped_by": stop_json["execution"]["stopped_by_name"],
                    "after_rollback_stage": r_rollback.json()["pipeline_stage"],
                    "final_completed_stage": final_detail["group"]["pipeline_stage"],
                },
            )

            with pool.connect() as conn:
                usage_row = conn.execute(
                    "SELECT COUNT(*) AS cnt, COALESCE(SUM(input_tokens), 0) AS inp, COALESCE(SUM(output_tokens), 0) AS outp "
                    "FROM usage_log WHERE source = 'ai_team'"
                ).fetchone()
                usage_stats = {
                    "rows": int(usage_row["cnt"]),
                    "input_tokens": int(usage_row["inp"]),
                    "output_tokens": int(usage_row["outp"]),
                }

            summary.update(
                {
                    "scenario": "连锁门店会员储值与退卡结算方案 (member-stored-value)",
                    "team_a": team_a,
                    "team_b": team_b,
                    "primary_group_id": gid,
                    "v1_length": len(v1_doc),
                    "v1_content_md": v1_doc,
                    "v2_length": len(v2_doc),
                    "v2_content_md": v2_doc,
                    "v3_length": len(v3_doc),
                    "v3_content_md": v3_doc,
                    "final_version": cur_ver,
                    "final_length": len(v5_doc),
                    "final_content_md": v5_doc,
                    "final_pipeline_stage": final_detail["group"]["pipeline_stage"],
                    "usage_log": usage_stats,
                }
            )
        finally:
            client_stack.close()
            pool.close()

    # 15. Headless Chrome for Testing UI Walkthrough (Desktop + Mobile + Light + Dark + Jargon Guard)
    ui_result = asyncio.run(_run_browser_ui_walkthrough())
    record_check(
        "15_browser_desktop_mobile_light_dark_and_plain_copy",
        "桌面与手机端深浅色真实页面走查、可视化改动对比与零生僻词守卫",
        len(ui_result["screenshots"]) == 5
        and len(ui_result["page_errors"]) == 0
        and len(ui_result["forbidden_hits"]) == 0,
        ui_result,
    )
    summary["ui_walkthrough"] = ui_result

    safe_summary = _redact(summary, secrets_to_mask)
    (ARTIFACTS_DIR / "v31_deliverable_v1.md").write_text(
        safe_summary["v1_content_md"], encoding="utf-8"
    )
    (ARTIFACTS_DIR / "v31_deliverable_v2.md").write_text(
        safe_summary["v2_content_md"], encoding="utf-8"
    )
    (ARTIFACTS_DIR / "v31_deliverable_v3.md").write_text(
        safe_summary["v3_content_md"], encoding="utf-8"
    )
    (ARTIFACTS_DIR / "v31_deliverable_final.md").write_text(
        safe_summary["final_content_md"], encoding="utf-8"
    )

    transcript = {
        k: v
        for k, v in safe_summary.items()
        if k not in ("v1_content_md", "v2_content_md", "v3_content_md", "final_content_md")
    }
    (ARTIFACTS_DIR / "v31_transcript.json").write_text(
        json.dumps(transcript, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    all_passed = all(c["passed"] for c in safe_summary["checks"])
    report_lines = [
        "# 团队协作与执行拦截全流程验收报告（v31）",
        "",
        f"- **验收结论**：**{'✅ 15 项全流程检查全部通过' if all_passed else '❌ 存在未通过项'}**",
        "- **测试业务场景**：连锁门店会员储值与退卡结算方案（产品「林悦」发起、财务「周岚」最终确认、后端「陈默」与风控「顾言」协同修改核对；同时对照外部团队「马远」验证跨组隔离）",
        "- **覆盖重点**：三大空间导航与通俗文案、多人职责分工自动拉人、防自己批自己门禁、同事意见冲突统一拍板、`@找同事确认`、排版级版本对比、未连模型真实报错不造假、批准后三层防误触拦截，以及桌面与手机深浅色实测截图。",
        "",
        "## 一、15 项业务与安全验收结果",
        "",
        "| 序号 | 验收项 | 结果 | 实测核对摘要 |",
        "| --- | --- | --- | --- |",
    ]
    for idx, item in enumerate(safe_summary["checks"], 1):
        mark = "✅ 通过" if item["passed"] else "❌ 失败"
        detail_str = json.dumps(item["detail"], ensure_ascii=False).replace("|", "\\|")
        report_lines.append(f"| {idx} | {item['title']} | {mark} | `{detail_str}` |")

    report_lines.extend(
        [
            "",
            "## 二、多轮协作产出的方案演进记录",
            "",
            f"- **第 1 版初稿**（`{safe_summary['v1_length']}` 字）：AI 结合财务分账与风控限额两条团队要求生成初稿 —— [v31_deliverable_v1.md](artifacts/v31_deliverable_v1.md)",
            f"- **第 2 版同事修订稿**（`{safe_summary['v2_length']}` 字）：后端同事陈默补充接口幂等与银行卡注销退回兜底 —— [v31_deliverable_v2.md](artifacts/v31_deliverable_v2.md)",
            f"- **第 3 版冲突统一稿**（`{safe_summary['v3_length']}` 字）：统一收银高峰期实时强一致扣款口径 —— [v31_deliverable_v3.md](artifacts/v31_deliverable_v3.md)",
            f"- **第 {safe_summary['final_version']} 版最终定稿**（`{safe_summary['final_length']}` 字，状态 `{safe_summary['final_pipeline_stage']}`）：合并 `@财务确认` 免手续费细则与最新 5,000 元限额要求，经全员核对与三层执行拦截验证后完成锁定 —— [v31_deliverable_final.md](artifacts/v31_deliverable_final.md)",
            f"- **模型调用记录**：本次验收共记录 `{safe_summary['usage_log']['rows']}` 次模型调用（输入 `{safe_summary['usage_log']['input_tokens']}` tokens，输出 `{safe_summary['usage_log']['output_tokens']}` tokens）",
            "- **完整流水数据**：[v31_transcript.json](artifacts/v31_transcript.json)",
            "",
            "## 三、真实浏览器双端深浅色实测截图",
            "",
            "- 桌面端浅色 · 团队任务全景看板：[v31_ui_board_light.png](artifacts/v31_ui_board_light.png)",
            "- 桌面端浅色 · 任务详情与排版级改动对比：[v31_ui_detail_diff_light.png](artifacts/v31_ui_detail_diff_light.png)",
            "- 桌面端深色 · 任务详情与多人核对状态：[v31_ui_detail_diff_dark.png](artifacts/v31_ui_detail_diff_dark.png)",
            "- 桌面端深色 · 团队要求与总结经验空间：[v31_ui_rules_dark.png](artifacts/v31_ui_rules_dark.png)",
            "- 手机端深色 · 移动端自适应看板：[v31_ui_mobile_dark.png](artifacts/v31_ui_mobile_dark.png)",
        ]
    )
    (CASE_DIR / "report_v31.md").write_text("\n".join(report_lines) + "\n", encoding="utf-8")

    print("=== V31 FULL LIFECYCLE CASE SUMMARY ===")
    print(f"checks_passed: {sum(1 for c in checks if c['passed'])}/{len(checks)}")
    print(
        f"final_version: v{summary['final_version']} | final_stage: {summary['final_pipeline_stage']}"
    )
    print("Report written to:", CASE_DIR / "report_v31.md")


if __name__ == "__main__":
    main()
