#!/usr/bin/env python3
"""End-to-end verification of a 4-role CRUD organization collaboration case on oteam.

Non-destructive: clones ``../.octop-data/octop.db`` into a temporary directory via
SQLite online backup, exercises the unmodified ``bot_ai_team`` FastAPI router and
``ai_team`` domain service, and writes sanitized transcripts + report under
``test-case/``. Never modifies any oteam source file or real database.
"""

from __future__ import annotations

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
from octop.api.routers import bot_ai_team  # noqa: E402
from octop.infra.bot_groups import ai_team  # noqa: E402
from octop.infra.crypto.sealed_repos import SealedProviderRepo  # noqa: E402
from octop.infra.db.migrate import run_migrations  # noqa: E402
from octop.infra.db.pool import SqlitePool  # noqa: E402
from octop.infra.db.repos.providers import ProviderRepo  # noqa: E402
from octop.infra.db.repos.secrets import SecretRepo  # noqa: E402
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
    app = FastAPI()
    _install_exception_handlers(app)
    app.include_router(bot_ai_team.router, prefix="/api/octop-bot")
    app.dependency_overrides[get_server] = lambda: SimpleNamespace(
        services=SimpleNamespace(db=pool)
    )
    app.dependency_overrides[current_user] = lambda: state["current"]
    return TestClient(app), state


def _setup_org_members_and_roles(pool: SqlitePool) -> dict[str, User]:
    """Create 4 organization members, their team, and 4 custom AI roles in the sandbox DB."""
    ts = int(time.time())
    team_id = "ug_crud_case"
    member_specs = [
        ("req_analyst", "需求分析师-林", "user"),
        ("fe_engineer", "前端工程师-陈", "user"),
        ("be_engineer", "后端工程师-周", "user"),
        ("pm_reviewer", "项目经理-赵", "user"),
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
            VALUES (?, '员工通讯录CRUD协同组', '4角色需求/前端/后端/项目经理测试团队', 1, ?, ?)
            ON CONFLICT(user_group_id) DO NOTHING
            """,
            (team_id, ts, ts),
        )

        for uname, dname, urole in member_specs:
            existing = conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()
            if existing is None:
                conn.execute(
                    "INSERT INTO users(username, password_hash, role, display_name, created_at) VALUES (?, 'sandbox_nologin', ?, ?, ?)",
                    (uname, urole, dname, ts),
                )
                uid = int(conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()["id"])
            else:
                uid = int(existing["id"])
            conn.execute(
                """
                INSERT INTO user_group_member(user_group_id, user_id, created_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_group_id, user_id) DO NOTHING
                """,
                (team_id, uid, ts),
            )
            users_by_key[uname] = _make_user(uid, uname, dname, urole)

        # 4 custom AI roles for the oteam collaboration pipeline
        custom_roles = [
            (
                "role_crud_req",
                users_by_key["req_analyst"].id,
                "需求分析 AI",
                "负责梳理员工通讯录 CRUD 业务规则、字段校验与异常边界",
                "你是精简高效的需求分析 AI。请严格用不超过 400 字的要点大纲列出员工通讯录 5 个字段、唯一性/软删除规则与验收检查项，不要写代码。",
            ),
            (
                "role_crud_be",
                users_by_key["be_engineer"].id,
                "后端研发 AI",
                "负责 FastAPI + SQLite CRUD 接口、分页搜索、软删除与 409 唯一性校验",
                "你是精简高效的 Python/FastAPI 后端研发 AI。请只输出精简可运行的 SQLite 建表 SQL 与 FastAPI CRUD 路由核心代码（含 GET 分页搜索、POST 工号唯一返回 409、PUT、DELETE 软删除），控制篇幅精炼。",
            ),
            (
                "role_crud_fe",
                users_by_key["fe_engineer"].id,
                "前端研发 AI",
                "负责 React + Ant Design 通讯录 CRUD 页面、表单校验、409 提示与删除二次确认",
                "你是精简高效的 React + Ant Design 前端研发 AI。请保留前序建表 SQL 与 FastAPI 后端代码（精简版），补充 React Antd 核心页面 TSX（含 300ms 搜索防抖、409 工号冲突提示、Popconfirm 删除二次确认）以及 5 条冒烟测试用例。",
            ),
            (
                "role_crud_pm",
                users_by_key["pm_reviewer"].id,
                "项目经理审核 AI",
                "负责对照四方约束逐项核验交付物完整性、前后端接口一致性并给出审核意见",
                "你是项目经理审核 AI。请用不超过 200 字的 3 条要点总结：SQL、FastAPI、React TSX 与 5 条冒烟用例是否齐备及是否可提交人工终审。",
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

    return users_by_key


def _run_org_workflow(
    *,
    label: str,
    pool: SqlitePool,
    users: dict[str, User],
    client: TestClient,
    state: dict[str, User],
    async_mode: bool,
) -> dict[str, Any]:
    """Run the full 4-member -> personal bots -> oteam unified pipeline -> PM reject/approve cycle."""
    record: dict[str, Any] = {"label": label, "steps": [], "errors": []}
    team_id = "ug_crud_case"

    # Step 1: 4 members each chat with their own personal Bot & confirm Tier-2 requirements
    member_inputs = [
        (
            "req_analyst",
            "需求分析师 · 通讯录字段与规则",
            "我们需要做一个员工通讯录增删改查页面，包含姓名、工号、部门、邮箱、在职状态（在职/离职）五个字段，工号必须全公司唯一，列表支持按姓名或工号关键词搜索并分页。",
            "通讯录核心字段、唯一性及搜索分页约束",
            "员工通讯录包含姓名、工号(唯一)、部门、邮箱、在职状态；列表支持姓名/工号关键词搜索与分页。",
        ),
        (
            "be_engineer",
            "后端工程师 · 接口与软删除契约",
            "后端接口采用 RESTful CRUD：GET /api/employees?q=&page=&page_size=；POST /api/employees 工号重复时必须返回 HTTP 409；PUT /api/employees/{id} 更新信息；DELETE /api/employees/{id} 做软删除（标记 is_deleted=1，不物理删库）。",
            "后端 REST CRUD 契约、409 冲突码与软删除",
            "提供 GET/POST/PUT/DELETE /api/employees 接口；POST 工号重复返回 HTTP 409；DELETE 执行 is_deleted=1 软删除。",
        ),
        (
            "fe_engineer",
            "前端工程师 · 交互与防误删确认",
            "前端页面用 React + Ant Design Table/Modal 实现：顶部搜索框带 300ms 防抖，新增/编辑共用表单校验邮箱格式，遇到后端 409 冲突时在工号字段下明确提示“工号已存在”，点击删除必须弹出二次确认弹窗防误删。",
            "前端交互表单校验、409 字段提示与删除二次确认",
            "前端使用搜索防抖+表单邮箱校验；收到 409 明确提示工号已存在；删除操作必须经过二次确认弹窗。",
        ),
        (
            "pm_reviewer",
            "项目经理 · 交付验收硬标准",
            "作为项目经理，我要求最终交付物必须同时包含数据库建表 SQL、FastAPI 后端路由代码、React 前端页面代码，以及 5 条可直接执行的 CRUD 冒烟验收测试用例，且所有约束必须可溯源。",
            "交付物完整度与可测试冒烟清单要求",
            "交付物须包含 SQLite 建表 SQL、FastAPI 后端 CRUD 代码、React 前端代码及 5 条可测试验收用例。",
        ),
    ]

    confirmed_reqs: list[dict[str, Any]] = []
    my_ai_sessions: list[dict[str, Any]] = []
    for ukey, th_title, msg_text, req_title, req_stmt in member_inputs:
        state["current"] = users[ukey]
        r_th = client.post(
            "/api/octop-bot/ai-team/my-ai/threads",
            json={"title": th_title, "project_id": "emp-directory", "visibility": "public"},
        )
        assert r_th.status_code == 200, r_th.text
        tid = r_th.json()["thread_id"]

        r_msg = client.post(
            f"/api/octop-bot/ai-team/my-ai/threads/{tid}/messages",
            json={"content": msg_text},
        )
        assert r_msg.status_code == 200, r_msg.text
        msg_body = r_msg.json()
        user_pk = msg_body["user_message"]["msg_pk"]

        r_req = client.post(
            "/api/octop-bot/ai-team/requirements",
            json={
                "thread_id": tid,
                "msg_pk": msg_pk_val(user_pk),
                "title": req_title,
                "statement": req_stmt,
                "project_id": "emp-directory",
            },
        )
        assert r_req.status_code == 200, r_req.text
        req_obj = r_req.json()
        confirmed_reqs.append(req_obj)
        my_ai_sessions.append(
            {
                "member": users[ukey].display_name,
                "thread_id": tid,
                "user_msg_pk": user_pk,
                "user_text": msg_text,
                "bot_reply": msg_body["assistant_message"]["text"],
                "llm_mode": msg_body.get("llm_mode"),
                "llm_error": msg_body.get("llm_error"),
                "req_id": req_obj["req_id"],
            }
        )
    record["my_ai_sessions"] = my_ai_sessions

    # Step 2: Cross-member observer check & bystander write lock (403)
    state["current"] = users["pm_reviewer"]
    r_pub = client.get(
        f"/api/octop-bot/ai-team/public-threads?project_id=emp-directory&team_id={team_id}"
    )
    assert r_pub.status_code == 200, r_pub.text
    pub_list = r_pub.json()
    first_req_pk = confirmed_reqs[0]["source_msg_pk"]
    r_ctx = client.get(f"/api/octop-bot/ai-team/citations/{first_req_pk}/context")
    assert r_ctx.status_code == 200, r_ctx.text
    ctx_body = r_ctx.json()
    assert ctx_body["observer_readonly"] is True

    # PM tries to alter req_analyst's confirmed requirement -> must be 403
    r_forbid_req = client.patch(
        f"/api/octop-bot/ai-team/requirements/{confirmed_reqs[0]['req_id']}",
        json={"statement": "越权篡改需求"},
    )
    assert r_forbid_req.status_code == 403, r_forbid_req.text
    record["steps"].append(
        {
            "step": "cross_member_readonly_and_403_lock",
            "public_thread_msg_count": len(pub_list),
            "observer_readonly": ctx_body["observer_readonly"],
            "bystander_edit_status": r_forbid_req.status_code,
        }
    )

    # Step 3: PM creates unified oteam deliverable task with the 4 custom AI roles
    state["current"] = users["pm_reviewer"]
    r_task = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={
            "name": "员工通讯录管理（CRUD）全栈开发与验收方案",
            "project_id": "emp-directory",
            "goal": "整合需求分析、后端 REST 接口、前端页面交互与项目经理验收标准，产出可直接落地的员工通讯录 CRUD 方案与代码。",
            "input_doc_name": "员工通讯录需求汇总.md",
            "input_content": (
                "核心表 employees(id, emp_no UNIQUE, name, department, email, status, is_deleted, created_at, updated_at)。\n"
                "要求前后端接口字段完全一致，并覆盖新增、分页搜索、编辑、软删除和工号重复 409 处理。"
            ),
            "acceptance_criteria": "包含 SQL 建表、FastAPI 接口、React Antd 页面及 5 条冒烟测试用例",
            "budget_limit_cents": 2500,
            "team_id": team_id,
            "member_agent_ids": ["role_crud_req", "role_crud_be", "role_crud_fe", "role_crud_pm"],
            "async_run": async_mode,
        },
    )
    assert r_task.status_code == 200, r_task.text
    task_body = r_task.json()
    gid = task_body["group"]["group_id"]

    # If async, poll GET /overview until pipeline reaches awaiting_human or halted
    if async_mode and task_body.get("async_running"):
        deadline = time.time() + 600
        last_seen = ""
        while time.time() < deadline:
            r_ov = client.get(f"/api/octop-bot/ai-team/overview?group_id={gid}&team_id={team_id}")
            assert r_ov.status_code == 200, r_ov.text
            task_body = r_ov.json()
            st = task_body["group"]["pipeline_stage"]
            mcnt = len(task_body.get("group_messages") or [])
            marker = f"{st}:{mcnt}"
            if marker != last_seen:
                print(f"[v1 poll] stage={st} msgs={mcnt}", flush=True)
                last_seen = marker
            if st in ("awaiting_human", "halted", "approved"):
                break
            time.sleep(1.0)
    assert task_body["group"]["pipeline_stage"] == "awaiting_human", (
        f"Task v1 did not reach awaiting_human (stage={task_body['group']['pipeline_stage']})"
    )
    assert len(task_body.get("deliverable_versions") or []) >= 1, "v1 deliverable missing"

    # Ensure all 4 members' confirmed requirements are explicitly cited on the task
    existing_pks = {c["msg_pk"] for c in task_body.get("group_citations", [])}
    for req_obj in confirmed_reqs:
        if req_obj["source_msg_pk"] not in existing_pks:
            r_att = client.post(
                f"/api/octop-bot/ai-team/groups/{gid}/citations",
                json={"msg_pk": req_obj["source_msg_pk"]},
            )
            assert r_att.status_code == 200, r_att.text

    r_ov1 = client.get(f"/api/octop-bot/ai-team/overview?group_id={gid}&team_id={team_id}")
    assert r_ov1.status_code == 200
    ov1 = r_ov1.json()
    v1_doc = ov1["deliverable_versions"][0]["content_md"] if ov1["deliverable_versions"] else ""
    record["v1_overview"] = {
        "group_id": gid,
        "pipeline_stage": ov1["group"]["pipeline_stage"],
        "current_version": ov1["group"]["current_version"],
        "budget_used_cents": ov1["group"]["budget_used_cents"],
        "citation_count": len(ov1["group_citations"]),
        "pipeline_roles": [r["name"] for r in ov1["group"]["pipeline_roles"]],
        "messages": ov1["group_messages"],
        "v1_length": len(v1_doc),
        "v1_content_md": v1_doc,
    }

    # Step 4: Non-owner (fe_engineer) attempts human_only approve -> must be 403
    state["current"] = users["fe_engineer"]
    r_forbid_app = client.post(
        f"/api/octop-bot/ai-team/groups/{gid}/deliverables/1/approve"
    )
    assert r_forbid_app.status_code == 403, r_forbid_app.text

    # Step 5: PM rejects v1 -> auto-revise v2 + extract team experience candidate
    state["current"] = users["pm_reviewer"]
    r_rej = client.post(
        f"/api/octop-bot/ai-team/groups/{gid}/deliverables/1/reject",
        json={
            "comment": "请补齐后端 POST 工号唯一性返回 409 的具体异常响应体 {"
            '"detail": "工号已存在"} 与前端删除 Popconfirm 二次确认的完整 TSX 代码片段，并列出 5 条可测试验收用例。',
            "auto_revise": True,
            "async_run": async_mode,
        },
    )
    assert r_rej.status_code == 200, r_rej.text
    rej_body = r_rej.json()

    if async_mode and rej_body.get("async_running"):
        deadline = time.time() + 600
        last_seen2 = ""
        while time.time() < deadline:
            r_ov2 = client.get(f"/api/octop-bot/ai-team/overview?group_id={gid}&team_id={team_id}")
            assert r_ov2.status_code == 200
            ov2_tmp = r_ov2.json()
            st2 = ov2_tmp["group"]["pipeline_stage"]
            cv2 = ov2_tmp["group"]["current_version"]
            marker2 = f"{st2}:v{cv2}"
            if marker2 != last_seen2:
                print(f"[v2 poll] stage={st2} ver={cv2}", flush=True)
                last_seen2 = marker2
            if st2 in ("awaiting_human", "halted") and cv2 >= 2:
                break
            time.sleep(1.0)

    r_ov2 = client.get(f"/api/octop-bot/ai-team/overview?group_id={gid}&team_id={team_id}")
    assert r_ov2.status_code == 200
    ov2 = r_ov2.json()
    assert ov2["group"]["pipeline_stage"] == "awaiting_human", (
        f"Task v2 did not reach awaiting_human (stage={ov2['group']['pipeline_stage']})"
    )
    v2_ver = ov2["group"]["current_version"]
    v2_doc = next(
        (v["content_md"] for v in ov2["deliverable_versions"] if v["version"] == v2_ver),
        "",
    )
    cand_exps = [
        e for e in ov2["team_experiences"] if e["source_group_id"] == gid and e["status"] == "candidate"
    ]

    # Step 6: PM approves v2 & publishes candidate experience
    r_app = client.post(
        f"/api/octop-bot/ai-team/groups/{gid}/deliverables/{v2_ver}/approve"
    )
    assert r_app.status_code == 200, r_app.text
    app_body = r_app.json()

    published_exp = None
    if cand_exps:
        r_pub_exp = client.post(
            f"/api/octop-bot/ai-team/experiences/{cand_exps[0]['exp_id']}/publish",
            json={},
        )
        assert r_pub_exp.status_code == 200, r_pub_exp.text
        published_exp = r_pub_exp.json()

    r_final = client.get(f"/api/octop-bot/ai-team/overview?group_id={gid}&team_id={team_id}")
    assert r_final.status_code == 200
    final_ov = r_final.json()

    record["v2_and_closure"] = {
        "non_owner_approve_status": r_forbid_app.status_code,
        "final_pipeline_stage": final_ov["group"]["pipeline_stage"],
        "final_version": final_ov["group"]["current_version"],
        "final_budget_used_cents": final_ov["group"]["budget_used_cents"],
        "approved_response": app_body,
        "candidate_experiences": cand_exps,
        "published_experience": published_exp,
        "messages": final_ov["group_messages"],
        "v2_length": len(v2_doc),
        "v2_content_md": v2_doc,
    }
    return record


def msg_pk_val(v: Any) -> int:
    return int(v)


def main() -> None:
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    secrets_to_mask: list[str] = []

    with tempfile.TemporaryDirectory(prefix="oteam_crud_case_") as tmpdir:
        tmp = pathlib.Path(tmpdir)

        # ── Single End-to-End Pass on Untouched .octop-data/octop.db Clone ────
        # No SSL_CERT_FILE override, no PUT /llm-config workaround.
        db_a_path = tmp / "pass_a.db"
        _clone_db(SOURCE_DB, db_a_path)
        pool_a = SqlitePool(db_a_path)
        try:
            run_migrations(pool_a)
            # Collect plain key only for output redaction check
            sealed_repo = SealedProviderRepo(ProviderRepo(pool_a), SecretRepo(pool_a))
            chiyi_row = sealed_repo.get_by_name("chiyi")
            if chiyi_row and chiyi_row.api_key:
                secrets_to_mask.append(str(chiyi_row.api_key))

            resolved_ep = ai_team._resolve_provider_endpoint(pool_a)
            users_a = _setup_org_members_and_roles(pool_a)
            client_a, state_a = _build_client(pool_a, users_a["admin"])

            as_is_llm_cfg = client_a.get("/api/octop-bot/ai-team/llm-config").json()
            with pool_a.connect() as conn:
                prov_rows = [
                    {
                        "name": str(r["name"]),
                        "kind": str(r["kind"]),
                        "base_url": str(r["base_url"]),
                        "api_key_prefix": str(r["api_key"] or "")[:6],
                        "enabled": int(r["enabled"]),
                    }
                    for r in conn.execute("SELECT name, kind, base_url, api_key, enabled FROM providers").fetchall()
                ]
                active_setting = conn.execute(
                    "SELECT key, value FROM settings WHERE key IN ('active_model', 'default_model', 'ai_team:llm_config')"
                ).fetchall()
                active_setting_list = [{"key": str(r["key"]), "value": str(r["value"])} for r in active_setting]

            pass_a = _run_org_workflow(
                label="默认原样环境直跑（自动解密原生 providers.chiyi + 内置 certifi SSL + 异步 4 角色协同）",
                pool=pool_a,
                users=users_a,
                client=client_a,
                state=state_a,
                async_mode=True,
            )
            pass_a["initial_env"] = {
                "ai_team_llm_config": as_is_llm_cfg,
                "providers": prov_rows,
                "active_model_settings": active_setting_list,
                "resolved_endpoint": (
                    {
                        "base_url": resolved_ep[0],
                        "model": resolved_ep[2],
                        "api_key_decrypted": not str(resolved_ep[1]).startswith("gAAAAA"),
                    }
                    if resolved_ep
                    else None
                ),
            }
        finally:
            pool_a.close()

    safe_a = _redact(pass_a, secrets_to_mask)
    (ARTIFACTS_DIR / "pass_a_as_is_transcript.json").write_text(
        json.dumps(safe_a, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    stale_b = ARTIFACTS_DIR / "pass_b_live_llm_transcript.json"
    if stale_b.exists():
        stale_b.unlink()

    v1_ov = safe_a.get("v1_overview", {})
    v2_ov = safe_a.get("v2_and_closure", {})
    (ARTIFACTS_DIR / "deliverable_v1.md").write_text(
        v1_ov.get("v1_content_md", ""), encoding="utf-8"
    )
    (ARTIFACTS_DIR / "deliverable_v2.md").write_text(
        v2_ov.get("v2_content_md", ""), encoding="utf-8"
    )

    myai_modes = [s.get("llm_mode") for s in safe_a.get("my_ai_sessions", [])]
    llm_err_msgs = [
        m for m in v2_ov.get("messages", []) if str(m.get("slot", "")).startswith("system:llm_error")
    ]
    resolved_info = safe_a["initial_env"].get("resolved_endpoint") or {}
    all_live = (
        all(m == "live" for m in myai_modes)
        and len(llm_err_msgs) == 0
        and v2_ov.get("final_pipeline_stage") == "approved"
    )

    report_lines = [
        "# Oteam 4 角色组织协同 CRUD 需求端到端验证报告（修复后实测）",
        "",
        "> **测试环境**：直接克隆 `.octop-data/octop.db` 原样配置在临时沙箱运行，**不传 `SSL_CERT_FILE`、不额外调用 `/llm-config`**，完整验证修复后的开箱即用效果。",
        "",
        "## 一、核心验证结论",
        "",
        f"- **整条链路真实模型闭环**：**{'✅ 全部一次跑通（零报错、零降级）' if all_live else '⚠️ 存在降级或异常，请核对明细'}**",
        f"- **自动识别原生加密模型**：`base_url = {resolved_info.get('base_url')}` · `model = {resolved_info.get('model')}` · `api_key_decrypted = {resolved_info.get('api_key_decrypted')}`",
        f"- **模型降级告警条数（`system:llm_error`）**：`{len(llm_err_msgs)}` 条",
        "",
        "## 二、4 角色各自 Bot 对话 → 项目要求确认（`我的 AI`）",
        "",
        "| 成员 | 个人会话线程 | LLM 模式 | 已确认要求 ID |",
        "|---|---|---|---|",
    ]
    for s in safe_a.get("my_ai_sessions", []):
        report_lines.append(
            f"| {s['member']} | `{s['thread_id']}` (`#M-{s['user_msg_pk']}`) | `{s['llm_mode']}` | `{s['req_id']}` |"
        )

    b_steps = safe_a.get("steps") or [{}]
    pub_exp = v2_ov.get("published_experience")
    report_lines.extend(
        [
            "",
            "## 三、oteam 统一 4 角色任务协同与验收闭环",
            "",
            f"- **参与协同角色**：{' → '.join(v1_ov.get('pipeline_roles', []))}",
            f"- **权限门控验证**：旁观者修改他人要求 HTTP `{b_steps[0].get('bystander_edit_status')}`；非负责人审批交付物 HTTP `{v2_ov.get('non_owner_approve_status')}`。",
            f"- **v1 初稿产出**：状态 `{v1_ov.get('pipeline_stage')}`，正文 `{v1_ov.get('v1_length')}` 字符，自动+手动关联依据 `{v1_ov.get('citation_count')}` 条，累计费用 `{v1_ov.get('budget_used_cents')}` 分（见 [deliverable_v1.md](artifacts/deliverable_v1.md)）。",
            f"- **退回 v1 → 执行角色修订 v2 → 负责人批准**：最终状态 `{v2_ov.get('final_pipeline_stage')}`，当前版本 `v{v2_ov.get('final_version')}`，正文 `{v2_ov.get('v2_length')}` 字符，累计费用 `{v2_ov.get('final_budget_used_cents')}` 分（见 [deliverable_v2.md](artifacts/deliverable_v2.md)）。",
        ]
    )
    if pub_exp:
        report_lines.extend(
            [
                f"- **LLM 自动提炼并发布团队经验**：`#{pub_exp['exp_id']} v{pub_exp['version']}` — **{pub_exp['title']}**",
                f"  - 适用条件：{pub_exp['applicable_when']}",
                f"  - 不适用情况：{pub_exp['not_applicable_when']}",
            ]
        )

    report_lines.extend(
        [
            "",
            "## 四、产出一览",
            "",
            "- [pass_a_as_is_transcript.json](artifacts/pass_a_as_is_transcript.json)",
            "- [deliverable_v1.md](artifacts/deliverable_v1.md)",
            "- [deliverable_v2.md](artifacts/deliverable_v2.md)",
        ]
    )
    (CASE_DIR / "report.md").write_text("\n".join(report_lines), encoding="utf-8")

    print("=== VERIFICATION SUMMARY ===")
    print("resolved_endpoint:", resolved_info)
    print("my_ai llm_modes:", myai_modes)
    print("llm_error_count:", len(llm_err_msgs))
    print("v1 len:", v1_ov.get("v1_length"), "citations:", v1_ov.get("citation_count"))
    print("v2 len:", v2_ov.get("v2_length"), "final stage:", v2_ov.get("final_pipeline_stage"))
    print("budget cents:", v2_ov.get("final_budget_used_cents"))
    print("Report written to:", CASE_DIR / "report.md")


if __name__ == "__main__":
    main()
