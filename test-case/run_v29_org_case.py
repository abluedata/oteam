#!/usr/bin/env python3
"""End-to-end verification of v29 Intelligent Organization features on oteam.

Non-destructive: clones ``../.octop-data/octop.db`` via SQLite online backup into a
temporary directory, verifies migration v29 schema columns, exercises both
``bot_ai_team.router`` and ``bot_groups.router`` against live configured LLM
(chiyi / gpt-6.1-sol), and validates:
  1. Encrypted llm-config storage at rest (Fernet) + cleanup back to native provider
  2. Default private my-ai threads, explicit visibility switch, and requirement confirmation
  3. Cross-team bridge isolation (multi-team user in Team B cannot leak into Team A)
     and external user 403 isolation across all split endpoints & SSE stream
  4. 4-role async task pipeline + split endpoints (/tasks, /tasks/{id}, /overview?include_threads=false,
     /tasks/{id}/events SSE snapshot) + bot_groups guardrails + usage_log ledger
  5. Follow-up message -> Reject -> Executor-role auto-revision -> Candidate experience
     extraction & team-scoped publish -> Approval -> Requirement revise stale-alert -> Halted budget gate

Writes sanitized (redacted) outputs under ``test-case/``. Never modifies source code or real DB.
"""

from __future__ import annotations

import contextlib
import json
import pathlib
import sqlite3
import sys
import tempfile
import time
from types import SimpleNamespace
from typing import Any

CASE_DIR = pathlib.Path(__file__).resolve().parent
OTEAM_ROOT = CASE_DIR.parent
OCTOP_BOT_ROOT = OTEAM_ROOT / "octop-bot"
SRC_DIR = OCTOP_BOT_ROOT / "src"
SOURCE_DB = OTEAM_ROOT / ".octop-data" / "octop.db"
ARTIFACTS_DIR = CASE_DIR / "artifacts"

if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from octop.api.app import _install_exception_handlers  # noqa: E402
from octop.api.deps import current_user, get_server  # noqa: E402
from octop.api.routers import bot_ai_team, bot_groups  # noqa: E402
from octop.infra.bot_groups import ai_team  # noqa: E402
from octop.infra.crypto.sealed_repos import SealedProviderRepo  # noqa: E402
from octop.infra.db.migrate import run_migrations  # noqa: E402
from octop.infra.db.pool import SqlitePool  # noqa: E402
from octop.infra.db.repos.providers import ProviderRepo  # noqa: E402
from octop.infra.db.repos.secrets import SecretRepo  # noqa: E402
from octop.infra.db.services import RepoBundle  # noqa: E402
from octop.infra.users.identity import User  # noqa: E402


def _make_user(uid: int, username: str, display_name: str, role: str = "user") -> User:
    return User(
        id=uid,
        username=username,
        role=role,
        display_name=display_name,
        permissions=frozenset(),
        locale="zh-CN",
    )


def _clone_db(src: pathlib.Path, dst: pathlib.Path) -> None:
    if not src.exists():
        raise FileNotFoundError(f"Source DB not found: {src}")
    src_conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    dst_conn = sqlite3.connect(dst)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()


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
    """Create Team A (4 org roles + bridge lead) and Team B (bridge lead + outsider)."""
    ts = int(time.time())
    team_a = "ug_alpha_ticket"
    team_b = "ug_beta_audit"

    users_spec = [
        ("pm_alpha", "产品经理-苏", "user", [team_a]),
        ("be_alpha", "后端研发-陆", "user", [team_a]),
        ("fe_alpha", "前端研发-沈", "user", [team_a]),
        ("qa_alpha", "测试架构-顾", "user", [team_a]),
        ("bridge_lead", "跨组总监-许", "user", [team_a, team_b]),
        ("outsider_bob", "外部合规-马", "user", [team_b]),
    ]
    users_by_key: dict[str, User] = {}

    with pool.transaction() as conn:
        admin_row = conn.execute(
            "SELECT id, username, display_name FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1"
        ).fetchone()
        if admin_row is None:
            raise RuntimeError("No admin user found in cloned DB")
        users_by_key["admin"] = _make_user(
            int(admin_row["id"]),
            str(admin_row["username"]),
            str(admin_row["display_name"] or admin_row["username"]),
            "admin",
        )

        conn.execute(
            """
            INSERT INTO user_group(user_group_id, name, description, enabled, created_at, updated_at)
            VALUES (?, '工单审批研发组', 'v29 Team A 测试团队', 1, ?, ?)
            ON CONFLICT(user_group_id) DO UPDATE SET name = excluded.name, enabled = 1
            """,
            (team_a, ts, ts),
        )
        conn.execute(
            """
            INSERT INTO user_group(user_group_id, name, description, enabled, created_at, updated_at)
            VALUES (?, '合规审计独立组', 'v29 Team B 隔离验证团队', 1, ?, ?)
            ON CONFLICT(user_group_id) DO UPDATE SET name = excluded.name, enabled = 1
            """,
            (team_b, ts, ts),
        )

        for uname, dname, urole, team_ids in users_spec:
            existing = conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()
            if existing is None:
                conn.execute(
                    "INSERT INTO users(username, password_hash, role, display_name, created_at) "
                    "VALUES (?, 'sandbox_nologin', ?, ?, ?)",
                    (uname, urole, dname, ts),
                )
                uid = int(conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()["id"])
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
                "role_tkt_req",
                users_by_key["pm_alpha"].id,
                "工单需求规划 AI",
                "梳理多级审批工单状态机与权限规则",
                "你是精简高效的需求规划 AI。请严格用不超过 300 字要点大纲总结：多级审批工单状态流转（draft/pending/approved/rejected）、审批权限与幂等键要求，不要写代码。",
            ),
            (
                "role_tkt_be",
                users_by_key["be_alpha"].id,
                "工单后端研发 AI",
                "实现审批工单 SQLite 表结构与 FastAPI 幂等审批接口",
                "你是精简高效的 Python/FastAPI 后端研发 AI。请只输出精简 SQLite 建表 SQL（tickets、approval_logs，含 idempotency_key 唯一约束）及 FastAPI POST/approve/reject 路由核心代码，控制篇幅精炼。",
            ),
            (
                "role_tkt_fe",
                users_by_key["fe_alpha"].id,
                "工单前端研发 AI",
                "实现 Ant Design 审批工单工作台与驳回理由弹窗",
                "你是精简高效的 React + Ant Design 前端研发 AI。请保留精简 SQL 与 FastAPI 核心代码，补充 Antd 工单列表/审批驳回 TSX 核心代码（带 X-Idempotency-Key 请求头与驳回理由必填弹窗）及 4 条冒烟测试。",
            ),
            (
                "role_tkt_qa",
                users_by_key["qa_alpha"].id,
                "质量审查 AI",
                "核验多级审批状态机一致性、幂等性、权限控制与冒烟测试完整性",
                "你是质量审查 AI。请用不超过 200 字的 3 条要点核验：建表 SQL、FastAPI 幂等接口、React TSX 与 4 条冒烟用例是否齐备并提出终审意见。",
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

    return {"users": users_by_key, "team_a": team_a, "team_b": team_b}


def _poll_task_until_done(
    client: TestClient,
    group_id: str,
    team_id: str,
    *,
    min_version: int = 1,
    timeout_sec: int = 600,
    label: str = "poll",
) -> dict[str, Any]:
    deadline = time.time() + timeout_sec
    last_marker = ""
    detail: dict[str, Any] = {}
    while time.time() < deadline:
        res = client.get(f"/api/octop-bot/ai-team/tasks/{group_id}?team_id={team_id}")
        assert res.status_code == 200, res.text
        detail = res.json()
        grp = detail["group"]
        stage = grp["pipeline_stage"]
        ver = int(grp["current_version"] or 0)
        mcnt = len(detail.get("group_messages") or [])
        marker = f"{stage}:v{ver}:m{mcnt}"
        if marker != last_marker:
            print(f"[{label}] {marker}", flush=True)
            last_marker = marker
        if stage == "halted" or (stage in ("awaiting_human", "approved") and ver >= min_version):
            return detail
        time.sleep(2.0)
    return detail


def main() -> None:
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    secrets_to_mask: list[str] = []
    checks: list[dict[str, Any]] = []
    summary: dict[str, Any] = {"checks": checks}

    def record_check(name: str, passed: bool, detail: Any = None) -> None:
        checks.append({"name": name, "passed": bool(passed), "detail": detail})
        status = "PASS" if passed else "FAIL"
        print(f"[CHECK {status}] {name}: {detail}", flush=True)
        if not passed:
            raise AssertionError(f"Check failed [{name}]: {detail}")

    with tempfile.TemporaryDirectory(prefix="oteam_v29_case_") as tmpdir:
        tmp = pathlib.Path(tmpdir)
        db_path = tmp / "v29_sandbox.db"
        _clone_db(SOURCE_DB, db_path)
        pool = SqlitePool(db_path)
        client_stack = contextlib.ExitStack()

        try:
            run_migrations(pool)

            # Collect chiyi key only so we can redact any accidental occurrence
            sealed_repo = SealedProviderRepo(ProviderRepo(pool), SecretRepo(pool))
            chiyi_row = sealed_repo.get_by_name("chiyi")
            if chiyi_row and chiyi_row.api_key:
                secrets_to_mask.append(str(chiyi_row.api_key))

            # 1. Verify v29 migration schema columns
            with pool.connect() as conn:
                ver_row = conn.execute("SELECT version FROM _schema_version").fetchone()
                schema_ver = int(ver_row["version"]) if ver_row else 0
                cols_by_tbl = {}
                for tbl in ("threads", "project_requirements", "team_experiences", "bot_groups"):
                    cols = [
                        str(r["name"])
                        for r in conn.execute(f"PRAGMA table_info({tbl})").fetchall()
                    ]
                    cols_by_tbl[tbl] = cols
            record_check(
                "migration_v29_schema",
                schema_ver >= 29
                and all("user_group_id" in cols_by_tbl[t] for t in ("threads", "project_requirements", "team_experiences", "bot_groups")),
                {"schema_version": schema_ver, "has_user_group_id": {k: ("user_group_id" in v) for k, v in cols_by_tbl.items()}},
            )

            ctx = _setup_teams_users_roles(pool)
            users: dict[str, User] = ctx["users"]
            team_a: str = ctx["team_a"]
            team_b: str = ctx["team_b"]
            client_raw, state = _build_client(pool, users["admin"])
            client = client_stack.enter_context(client_raw)

            # 2. Verify Fernet encryption at rest for PUT /llm-config, then remove override so native chiyi is used
            dummy_secret = "dummy-fernet-check-secret-987654"
            r_put_cfg = client.put(
                "/api/octop-bot/ai-team/llm-config",
                json={
                    "provider_name": "TempEncCheck",
                    "base_url": "https://example.invalid/v1",
                    "model": "test-model",
                    "api_key": dummy_secret,
                    "enabled": True,
                },
            )
            assert r_put_cfg.status_code == 200, r_put_cfg.text
            with pool.connect() as conn:
                raw_cfg = conn.execute(
                    "SELECT value FROM settings WHERE key = ?", (ai_team.LLM_CONFIG_KEY,)
                ).fetchone()
                raw_val = str(raw_cfg["value"]) if raw_cfg else ""
            with pool.transaction() as conn:
                conn.execute("DELETE FROM settings WHERE key = ?", (ai_team.LLM_CONFIG_KEY,))
            record_check(
                "llm_config_encrypted_at_rest",
                dummy_secret not in raw_val and "gAAAAA" in raw_val,
                {"plaintext_hidden": dummy_secret not in raw_val, "fernet_prefix_present": "gAAAAA" in raw_val},
            )

            resolved_ep = ai_team._resolve_provider_endpoint(pool)
            record_check(
                "native_provider_decrypted",
                resolved_ep is not None and not str(resolved_ep[1]).startswith("gAAAAA"),
                {
                    "base_url": resolved_ep[0] if resolved_ep else None,
                    "model": resolved_ep[2] if resolved_ep else None,
                },
            )
            summary["resolved_endpoint"] = {
                "base_url": resolved_ep[0] if resolved_ep else None,
                "model": resolved_ep[2] if resolved_ep else None,
            }

            # 3. Default private thread + explicit public publish + 4 live personal bot chats + req confirm
            state["current"] = users["pm_alpha"]
            r_priv = client.post(
                "/api/octop-bot/ai-team/my-ai/threads",
                json={"title": "PM 默认私密线程", "project_id": "ticket-center", "team_id": team_a},
            )
            assert r_priv.status_code == 200, r_priv.text
            priv_tid = r_priv.json()["thread_id"]
            assert r_priv.json()["visibility"] == "private"

            r_priv_msg = client.post(
                f"/api/octop-bot/ai-team/my-ai/threads/{priv_tid}/messages",
                json={
                    "content": "我们需要构建「多级审批工单中心」，工单状态固定为 draft/pending/approved/rejected，必须支持幂等审批且保留审批审计记录。"
                },
            )
            assert r_priv_msg.status_code == 200, r_priv_msg.text
            pm_msg_body = r_priv_msg.json()

            # Private message must NOT be in Team A public threads yet
            r_pub_before = client.get(
                f"/api/octop-bot/ai-team/public-threads?project_id=ticket-center&team_id={team_a}"
            )
            assert r_pub_before.status_code == 200
            pub_tids_before = {item["thread_id"] for item in r_pub_before.json()}
            assert priv_tid not in pub_tids_before

            # Explicitly switch to public
            r_vis = client.patch(
                f"/api/octop-bot/ai-team/threads/{priv_tid}/visibility",
                json={"visibility": "public", "project_id": "ticket-center", "team_id": team_a},
            )
            assert r_vis.status_code == 200, r_vis.text
            r_pub_after = client.get(
                f"/api/octop-bot/ai-team/public-threads?project_id=ticket-center&team_id={team_a}"
            )
            assert r_pub_after.status_code == 200
            assert priv_tid in {item["thread_id"] for item in r_pub_after.json()}
            record_check(
                "default_private_thread_and_publish",
                priv_tid not in pub_tids_before and priv_tid in {item["thread_id"] for item in r_pub_after.json()},
                {"thread_id": priv_tid},
            )

            # Confirm PM requirement
            r_pm_req = client.post(
                "/api/octop-bot/ai-team/requirements",
                json={
                    "thread_id": priv_tid,
                    "msg_pk": int(pm_msg_body["user_message"]["msg_pk"]),
                    "title": "多级审批工单状态机与审计约束",
                    "statement": "工单状态固定为 draft/pending/approved/rejected，每次审批与驳回必须落库审计且支持幂等。",
                    "project_id": "ticket-center",
                    "team_id": team_a,
                },
            )
            assert r_pm_req.status_code == 200, r_pm_req.text
            confirmed_reqs: list[dict[str, Any]] = [r_pm_req.json()]
            my_ai_sessions: list[dict[str, Any]] = [
                {
                    "member": users["pm_alpha"].display_name,
                    "thread_id": priv_tid,
                    "user_msg_pk": int(pm_msg_body["user_message"]["msg_pk"]),
                    "llm_mode": pm_msg_body.get("llm_mode"),
                    "llm_error": pm_msg_body.get("llm_error"),
                    "req_id": confirmed_reqs[0]["req_id"],
                }
            ]

            other_member_inputs = [
                (
                    "be_alpha",
                    "后端 · 幂等审批 API 与数据库",
                    "后端使用 SQLite + FastAPI：tickets 表和 approval_logs 表通过 idempotency_key 唯一约束防重复审批，接口包括创建工单、提交审批、approve 与 reject。",
                    "后端幂等审批接口与审计表",
                    "FastAPI 提供提交/审批/驳回接口，使用 idempotency_key 唯一索引保证并发幂等并记录 approval_logs。",
                ),
                (
                    "fe_alpha",
                    "前端 · Ant Design 审批工作台",
                    "前端采用 React + Ant Design：工单表格按状态筛选，审批按钮携带 X-Idempotency-Key 请求头防连点，驳回必须弹出模态框强制填写非空原因。",
                    "前端 Antd 工作台与驳回原因弹窗",
                    "React Antd 页面支持按状态筛选、防连点幂等头与驳回原因必填 Modal。",
                ),
                (
                    "qa_alpha",
                    "测试 · 状态机逆向与重复审批用例",
                    "请确保交付物提供 SQLite 建表、FastAPI 核心接口、React 前端 TSX 及至少 4 条可测试冒烟用例（含重复审批幂等、驳回空原因拦截）。",
                    "工单中心 4 条冒烟测试与验收基线",
                    "交付物必须包含完整 SQL DDL、FastAPI 后端、React TSX 与 4 条冒烟测试用例。",
                ),
            ]
            for ukey, ttitle, content, rtitle, rstmt in other_member_inputs:
                state["current"] = users[ukey]
                r_th = client.post(
                    "/api/octop-bot/ai-team/my-ai/threads",
                    json={
                        "title": ttitle,
                        "project_id": "ticket-center",
                        "visibility": "public",
                        "team_id": team_a,
                    },
                )
                assert r_th.status_code == 200, r_th.text
                tid = r_th.json()["thread_id"]
                r_m = client.post(
                    f"/api/octop-bot/ai-team/my-ai/threads/{tid}/messages",
                    json={"content": content},
                )
                assert r_m.status_code == 200, r_m.text
                mb = r_m.json()
                upk = int(mb["user_message"]["msg_pk"])
                r_rq = client.post(
                    "/api/octop-bot/ai-team/requirements",
                    json={
                        "thread_id": tid,
                        "msg_pk": upk,
                        "title": rtitle,
                        "statement": rstmt,
                        "project_id": "ticket-center",
                        "team_id": team_a,
                    },
                )
                assert r_rq.status_code == 200, r_rq.text
                ro = r_rq.json()
                confirmed_reqs.append(ro)
                my_ai_sessions.append(
                    {
                        "member": users[ukey].display_name,
                        "thread_id": tid,
                        "user_msg_pk": upk,
                        "llm_mode": mb.get("llm_mode"),
                        "llm_error": mb.get("llm_error"),
                        "req_id": ro["req_id"],
                    }
                )

            summary["my_ai_sessions"] = my_ai_sessions
            record_check(
                "my_ai_live_4_roles",
                all(s["llm_mode"] == "live" and not s["llm_error"] for s in my_ai_sessions),
                {"modes": [s["llm_mode"] for s in my_ai_sessions]},
            )

            # 4. Multi-team bridge isolation & outsider 403 checks
            state["current"] = users["bridge_lead"]
            r_b_th = client.post(
                "/api/octop-bot/ai-team/my-ai/threads",
                json={
                    "title": "TeamB 绝密审计讨论",
                    "project_id": "ticket-center",
                    "visibility": "public",
                    "team_id": team_b,
                },
            )
            assert r_b_th.status_code == 200, r_b_th.text
            b_tid = r_b_th.json()["thread_id"]
            r_b_msg = client.post(
                f"/api/octop-bot/ai-team/my-ai/threads/{b_tid}/messages",
                json={"content": "TEAM_B_SECRET_AUDIT_MARKER 仅 Team B 可见"},
            )
            assert r_b_msg.status_code == 200, r_b_msg.text
            b_msg_pk = int(r_b_msg.json()["user_message"]["msg_pk"])
            r_b_req = client.post(
                "/api/octop-bot/ai-team/requirements",
                json={
                    "thread_id": b_tid,
                    "msg_pk": b_msg_pk,
                    "title": "TeamB 私有审计条款",
                    "statement": "TEAM_B_ONLY_REQ",
                    "project_id": "ticket-center",
                    "team_id": team_b,
                },
            )
            assert r_b_req.status_code == 200, r_b_req.text
            b_req_id = r_b_req.json()["req_id"]

            # Team A member (pm_alpha) must NEVER see Team B thread/req via bridge_lead
            state["current"] = users["pm_alpha"]
            pub_a = client.get(f"/api/octop-bot/ai-team/public-threads?team_id={team_a}").json()
            reqs_a = client.get(f"/api/octop-bot/ai-team/requirements?team_id={team_a}").json()
            hijack_req = client.post(
                "/api/octop-bot/ai-team/requirements",
                json={
                    "thread_id": priv_tid,
                    "msg_pk": int(pm_msg_body["user_message"]["msg_pk"]),
                    "title": "越权覆盖",
                    "statement": "越权覆盖",
                    "project_id": "ticket-center",
                    "req_id": b_req_id,
                    "team_id": team_a,
                },
            )
            no_bridge_leak = (
                b_tid not in {p["thread_id"] for p in pub_a}
                and b_req_id not in {r["req_id"] for r in reqs_a}
                and hijack_req.status_code == 403
            )

            # Outsider (outsider_bob, Team B only) must get 403 on Team A endpoints
            state["current"] = users["outsider_bob"]
            out_statuses = {
                "overview": client.get(f"/api/octop-bot/ai-team/overview?team_id={team_a}").status_code,
                "tasks": client.get(f"/api/octop-bot/ai-team/tasks?team_id={team_a}").status_code,
                "requirements": client.get(f"/api/octop-bot/ai-team/requirements?team_id={team_a}").status_code,
                "experiences": client.get(f"/api/octop-bot/ai-team/experiences?team_id={team_a}").status_code,
                "public_threads": client.get(f"/api/octop-bot/ai-team/public-threads?team_id={team_a}").status_code,
                "citation_ctx": client.get(
                    f"/api/octop-bot/ai-team/citations/{confirmed_reqs[0]['source_msg_pk']}/context"
                ).status_code,
            }
            record_check(
                "multi_team_bridge_and_outsider_isolation",
                no_bridge_leak and all(code == 403 for code in out_statuses.values()),
                {"no_bridge_leak": no_bridge_leak, "outsider_403s": out_statuses},
            )

            # 5. Live 4-role async task pipeline + split endpoints + SSE + bot_groups guardrails
            state["current"] = users["pm_alpha"]
            r_create = client.post(
                "/api/octop-bot/ai-team/tasks",
                json={
                    "name": "多级审批工单中心全栈方案",
                    "project_id": "ticket-center",
                    "goal": "产出覆盖状态机、幂等审批 API、Ant Design 工作台和 4 条冒烟测试的完整可落地方案。",
                    "input_doc_name": "工单中心需求输入.md",
                    "input_content": (
                        "核心要求：tickets(id, title, state, requester, current_approver, version) 与 "
                        "approval_logs(id, ticket_id, actor, action, reason, idempotency_key UNIQUE)。"
                    ),
                    "acceptance_criteria": "含 SQL DDL、FastAPI 幂等接口、React Antd 页面、4 条冒烟测试用例",
                    "budget_limit_cents": 2500,
                    "team_id": team_a,
                    "member_agent_ids": ["role_tkt_req", "role_tkt_be", "role_tkt_fe", "role_tkt_qa"],
                    "async_run": True,
                },
            )
            assert r_create.status_code == 200, r_create.text
            create_body = r_create.json()
            gid = create_body["group"]["group_id"]
            assert create_body.get("async_running") is True

            # Verify split endpoints & SSE stream immediately
            r_list = client.get(f"/api/octop-bot/ai-team/tasks?team_id={team_a}")
            r_light = client.get(f"/api/octop-bot/ai-team/overview?team_id={team_a}&include_threads=false")
            sse_ok = False
            with client.stream(
                "GET", f"/api/octop-bot/ai-team/tasks/{gid}/events?once=1&team_id={team_a}"
            ) as sse_resp:
                assert sse_resp.status_code == 200
                for line in sse_resp.iter_lines():
                    if line.startswith("data:"):
                        payload = json.loads(line[5:].strip())
                        if payload.get("type") == "snapshot" and payload.get("group_id") == gid:
                            sse_ok = True
                            break

            # Verify outsider blocked on /tasks/{gid} and /events, and same-team user allowed on detail
            state["current"] = users["outsider_bob"]
            out_task_403 = client.get(f"/api/octop-bot/ai-team/tasks/{gid}").status_code
            out_sse_403 = client.get(f"/api/octop-bot/ai-team/tasks/{gid}/events?once=1").status_code

            # Verify bot_groups.py guardrails on task groups
            state["current"] = users["be_alpha"]
            bg_post_403 = client.post(
                f"/api/octop-bot/groups/{gid}/messages",
                json={"request_id": "req-bg-block-1", "text": "bypass test"},
            ).status_code
            bg_goal_403 = client.put(
                f"/api/octop-bot/groups/{gid}/goal",
                json={"title": "hijack goal", "criteria": "", "stages": [], "status": "draft"},
            ).status_code
            bg_mem_403 = client.put(
                f"/api/octop-bot/groups/{gid}/memory",
                json={"text": "hijack mem"},
            ).status_code

            record_check(
                "split_endpoints_sse_and_bot_groups_guardrails",
                r_list.status_code == 200
                and any(t["group_id"] == gid for t in r_list.json()["tasks"])
                and r_light.status_code == 200
                and sse_ok
                and out_task_403 == 403
                and out_sse_403 == 403
                and bg_post_403 == 403
                and bg_goal_403 == 403
                and bg_mem_403 == 403,
                {
                    "sse_snapshot": sse_ok,
                    "outsider_task_403": out_task_403,
                    "outsider_sse_403": out_sse_403,
                    "bot_groups_guard_403s": [bg_post_403, bg_goal_403, bg_mem_403],
                },
            )

            # Poll v1 pipeline completion
            state["current"] = users["pm_alpha"]
            v1_detail = _poll_task_until_done(client, gid, team_a, min_version=1, timeout_sec=600, label="v1")
            v1_stage = v1_detail["group"]["pipeline_stage"]
            v1_vers = v1_detail.get("deliverable_versions") or []
            v1_doc = str(v1_vers[0]["content_md"]) if v1_vers else ""
            v1_llm_errs = [
                m for m in v1_detail.get("group_messages", [])
                if str(m.get("slot", "")).startswith("system:llm_error")
            ]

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

            record_check(
                "v1_async_pipeline_and_usage_log",
                v1_stage == "awaiting_human"
                and len(v1_doc) > 200
                and len(v1_llm_errs) == 0
                and usage_stats["rows"] >= 4
                and usage_stats["output_tokens"] > 0,
                {
                    "group_id": gid,
                    "stage": v1_stage,
                    "v1_len": len(v1_doc),
                    "budget_cents": v1_detail["group"]["budget_used_cents"],
                    "usage_log": usage_stats,
                },
            )

            # Ensure all 4 confirmed requirements are cited on task
            existing_cites = {c["msg_pk"] for c in v1_detail.get("group_citations", [])}
            for req in confirmed_reqs:
                if req["source_msg_pk"] not in existing_cites:
                    r_c = client.post(
                        f"/api/octop-bot/ai-team/groups/{gid}/citations",
                        json={"msg_pk": req["source_msg_pk"]},
                    )
                    assert r_c.status_code == 200, r_c.text

            # 6. Same-team member task message -> PM reject v1 -> executor auto-revise v2 -> experience isolation -> approve
            state["current"] = users["be_alpha"]
            r_follow = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/messages",
                json={"text": "@后端 补充说明：请务必确认 approval_logs.idempotency_key 使用 UNIQUE NOT NULL 约束。"},
            )
            assert r_follow.status_code == 200, r_follow.text
            follow_body = r_follow.json()

            state["current"] = users["pm_alpha"]
            r_rej = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/deliverables/1/reject",
                json={
                    "comment": "请明确补全 approval_logs 的 UNIQUE(idempotency_key) 建表语句、FastAPI 重复键返回 200 幂等结果代码以及前端驳回弹窗非空校验代码。",
                    "auto_revise": True,
                    "async_run": True,
                },
            )
            assert r_rej.status_code == 200, r_rej.text
            assert r_rej.json().get("async_running") is True

            v2_detail = _poll_task_until_done(client, gid, team_a, min_version=2, timeout_sec=600, label="v2")
            v2_stage = v2_detail["group"]["pipeline_stage"]
            v2_ver = int(v2_detail["group"]["current_version"])
            v2_doc = next(
                (str(v["content_md"]) for v in v2_detail.get("deliverable_versions", []) if int(v["version"]) == v2_ver),
                "",
            )
            v2_llm_errs = [
                m for m in v2_detail.get("group_messages", [])
                if str(m.get("slot", "")).startswith("system:llm_error")
            ]
            exps_a = client.get(f"/api/octop-bot/ai-team/experiences?team_id={team_a}").json()
            cand_exps = [e for e in exps_a if e["source_group_id"] == gid and e["status"] == "candidate"]

            # Test outsider 403 on experience publish, then PM publishes, then verify Team B cannot see it
            exp_id = cand_exps[0]["exp_id"]
            state["current"] = users["outsider_bob"]
            exp_pub_403 = client.post(f"/api/octop-bot/ai-team/experiences/{exp_id}/publish", json={}).status_code

            state["current"] = users["pm_alpha"]
            r_pub_exp = client.post(f"/api/octop-bot/ai-team/experiences/{exp_id}/publish", json={})
            assert r_pub_exp.status_code == 200, r_pub_exp.text
            pub_exp = r_pub_exp.json()

            state["current"] = users["bridge_lead"]
            exps_b = client.get(f"/api/octop-bot/ai-team/experiences?team_id={team_b}").json()
            exp_isolated_from_b = exp_id not in {e["exp_id"] for e in exps_b}

            state["current"] = users["pm_alpha"]
            r_app = client.post(f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{v2_ver}/approve")
            assert r_app.status_code == 200, r_app.text
            app_body = r_app.json()

            record_check(
                "followup_reject_revise_experience_and_approve",
                follow_body.get("llm_mode") == "live"
                and not follow_body.get("llm_error")
                and v2_stage == "awaiting_human"
                and v2_ver >= 2
                and len(v2_doc) > 300
                and len(v2_llm_errs) == 0
                and len(cand_exps) >= 1
                and cand_exps[0].get("user_group_id") == team_a
                and exp_pub_403 == 403
                and exp_isolated_from_b
                and app_body.get("pipeline_stage") == "approved",
                {
                    "follow_llm_mode": follow_body.get("llm_mode"),
                    "v2_version": v2_ver,
                    "v2_len": len(v2_doc),
                    "exp_id": exp_id,
                    "exp_team_id": cand_exps[0].get("user_group_id"),
                    "outsider_exp_pub_403": exp_pub_403,
                    "exp_isolated_from_team_b": exp_isolated_from_b,
                    "final_stage": app_body.get("pipeline_stage"),
                },
            )

            # 7. Preflight budget circuit breaker + requirement stale alert propagation on active task
            state["current"] = users["pm_alpha"]
            r_halted_task = client.post(
                "/api/octop-bot/ai-team/tasks",
                json={
                    "name": "熔断与依据变更提醒测试任务",
                    "project_id": "ticket-center",
                    "goal": "验证预算熔断拦截与依据变更提醒",
                    "input_content": "测试任务",
                    "budget_limit_cents": 500,
                    "team_id": team_a,
                    "member_agent_ids": ["role_tkt_qa"],
                    "async_run": False,
                },
            )
            assert r_halted_task.status_code == 200, r_halted_task.text
            gid2 = r_halted_task.json()["group"]["group_id"]
            client.post(
                f"/api/octop-bot/ai-team/groups/{gid2}/citations",
                json={"msg_pk": confirmed_reqs[0]["source_msg_pk"]},
            )
            # Patch requirement -> triggers stale alert on non-approved task gid2
            r_req_upd = client.patch(
                f"/api/octop-bot/ai-team/requirements/{confirmed_reqs[0]['req_id']}",
                json={"statement": "工单状态新增 archived 终态（v2 变更），每次审批与驳回必须落库审计且支持幂等。"},
            )
            assert r_req_upd.status_code == 200, r_req_upd.text
            alerted_groups = r_req_upd.json().get("alerted_groups", [])

            # Simulate reached budget limit & verify post_task_message preflight blocks LLM call
            with pool.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET budget_used_cents = 500 WHERE group_id = ?",
                    (gid2,),
                )
            r_guard = client.post(
                f"/api/octop-bot/ai-team/groups/{gid2}/messages",
                json={"text": "预算用尽后尝试继续触发 AI"},
            )
            assert r_guard.status_code == 200, r_guard.text
            guard_body = r_guard.json()
            r_gid2_detail = client.get(f"/api/octop-bot/ai-team/tasks/{gid2}?team_id={team_a}").json()

            record_check(
                "req_stale_alert_and_budget_breaker",
                gid2 in alerted_groups
                and r_gid2_detail["group"]["pipeline_stage"] == "halted"
                and guard_body.get("llm_mode") == "halted_budget_guard"
                and guard_body.get("used_real_llm") is False,
                {
                    "alerted_groups": alerted_groups,
                    "gid2_stage": r_gid2_detail["group"]["pipeline_stage"],
                    "guard_llm_mode": guard_body.get("llm_mode"),
                },
            )

            # Final snapshot for artifacts
            final_detail = client.get(f"/api/octop-bot/ai-team/tasks/{gid}?team_id={team_a}").json()
            summary.update(
                {
                    "group_id": gid,
                    "team_a": team_a,
                    "team_b": team_b,
                    "v1_length": len(v1_doc),
                    "v1_content_md": v1_doc,
                    "v2_length": len(v2_doc),
                    "v2_content_md": v2_doc,
                    "final_pipeline_stage": final_detail["group"]["pipeline_stage"],
                    "final_version": final_detail["group"]["current_version"],
                    "final_budget_used_cents": final_detail["group"]["budget_used_cents"],
                    "published_experience": pub_exp,
                    "usage_log": usage_stats,
                    "messages_count": len(final_detail.get("group_messages", [])),
                    }
            )
        finally:
            client_stack.close()
            pool.close()

    safe_summary = _redact(summary, secrets_to_mask)
    (ARTIFACTS_DIR / "v29_deliverable_v1.md").write_text(safe_summary.get("v1_content_md", ""), encoding="utf-8")
    (ARTIFACTS_DIR / "v29_deliverable_v2.md").write_text(safe_summary.get("v2_content_md", ""), encoding="utf-8")

    # Strip large markdown strings from JSON transcript after saving .md files
    transcript_json = {k: v for k, v in safe_summary.items() if k not in ("v1_content_md", "v2_content_md")}
    (ARTIFACTS_DIR / "v29_transcript.json").write_text(
        json.dumps(transcript_json, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    all_passed = all(c["passed"] for c in safe_summary["checks"])
    ep = safe_summary.get("resolved_endpoint") or {}
    report_lines = [
        "# Oteam v29 智能组织功能端到端验证报告（真实模型实测）",
        "",
        f"- **总体验证结果**：**{'✅ 全部检查项通过' if all_passed else '❌ 存在失败项'}**（共 `{len(safe_summary['checks'])}` 项）",
        f"- **真实模型解析**：`base_url = {ep.get('base_url')}` · `model = {ep.get('model')}`",
        f"- **业务场景**：多级审批工单中心（Team A `{team_a}` 4 角色协同 vs Team B `{team_b}` 跨团队物理隔离）",
        "",
        "## 一、分项验收清单",
        "",
        "| 检查项 | 结果 | 关键观测值 |",
        "|---|---|---|",
    ]
    for c in safe_summary["checks"]:
        mark = "✅ PASS" if c["passed"] else "❌ FAIL"
        detail_s = json.dumps(c["detail"], ensure_ascii=False).replace("|", "\\|")
        report_lines.append(f"| `{c['name']}` | {mark} | `{detail_s}` |")

    pub_exp = safe_summary.get("published_experience") or {}
    report_lines.extend(
        [
            "",
            "## 二、协同产物与用量统计",
            "",
            f"- **v1 交付初稿**：`{safe_summary['v1_length']}` 字符（[v29_deliverable_v1.md](artifacts/v29_deliverable_v1.md)）",
            f"- **v2 退回修订稿**：`{safe_summary['v2_length']}` 字符，终审状态 `{safe_summary['final_pipeline_stage']}`，`budget_used_cents = {safe_summary['final_budget_used_cents']}`（[v29_deliverable_v2.md](artifacts/v29_deliverable_v2.md)）",
            f"- **`usage_log` 计费台账**：共 `{safe_summary['usage_log']['rows']}` 条，输入 `{safe_summary['usage_log']['input_tokens']}` tokens，输出 `{safe_summary['usage_log']['output_tokens']}` tokens",
            f"- **自动提炼并发布的团队经验**：`#{pub_exp.get('exp_id')}` — **{pub_exp.get('title')}**",
            "- **结构化流水记录**：[v29_transcript.json](artifacts/v29_transcript.json)",
        ]
    )
    (CASE_DIR / "report_v29.md").write_text("\n".join(report_lines), encoding="utf-8")

    print("=== V29 CASE SUMMARY ===")
    print("checks_passed:", sum(1 for c in checks if c["passed"]), "/", len(checks))
    print("v1_len:", summary["v1_length"], "v2_len:", summary["v2_length"], "final_stage:", summary["final_pipeline_stage"])
    print("usage_log:", summary["usage_log"])
    print("Report written to:", CASE_DIR / "report_v29.md")


if __name__ == "__main__":
    main()
