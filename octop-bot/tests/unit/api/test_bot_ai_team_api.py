"""HTTP router + auth integration tests for /api/octop-bot/ai-team/*."""

from __future__ import annotations

import pathlib
import tempfile
import time
from collections.abc import Iterator
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from octop.api.app import _install_exception_handlers
from octop.api.deps import current_user, get_server
from octop.api.routers import bot_ai_team
from octop.infra.bot_groups import ai_team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.users.identity import User


def _make_user(uid: int, username: str, role: str = "user") -> User:
    return User(
        id=uid,
        username=username,
        role=role,
        display_name=username,
        permissions=frozenset(),
        locale="zh-CN",
    )


@pytest.fixture()
def ai_team_api_env() -> Iterator[tuple[TestClient, dict[str, User], SqlitePool]]:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "api_test.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users_map = {u["username"]: u for u in ai_team.list_demo_users(pool)}
            state: dict[str, User] = {
                "current": _make_user(users_map["xiaoli"]["id"], "xiaoli", "admin"),
            }
            admin_user = state["current"]
            member_user = _make_user(users_map["xiaozhang_demo"]["id"], "xiaozhang_demo", "user")
            ext_user = _make_user(users_map["wang_external"]["id"], "wang_external", "user")

            app = FastAPI()
            _install_exception_handlers(app)
            app.include_router(bot_ai_team.router, prefix="/api/octop-bot")
            app.dependency_overrides[get_server] = lambda: SimpleNamespace(
                services=SimpleNamespace(db=pool)
            )
            app.dependency_overrides[current_user] = lambda: state["current"]

            with TestClient(app) as client:
                yield client, {"admin": admin_user, "member": member_user, "ext": ext_user, "state": state}, pool
        finally:
            pool.close()


def test_admin_endpoints_reject_non_admin_with_403(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, _ = ai_team_api_env
    ctx["state"]["current"] = ctx["member"]

    res_put = client.put(
        "/api/octop-bot/ai-team/llm-config",
        json={
            "provider_name": "Test",
            "base_url": "https://api.example.com/v1",
            "model": "m1",
            "enabled": True,
        },
    )
    assert res_put.status_code == 403

    res_seed = client.post("/api/octop-bot/ai-team/seed-demo")
    assert res_seed.status_code == 403


def test_missing_thread_returns_404_not_500(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, _ = ai_team_api_env
    ctx["state"]["current"] = ctx["admin"]

    r1 = client.patch(
        "/api/octop-bot/ai-team/threads/no-such-thread/visibility",
        json={"visibility": "public", "project_id": "default"},
    )
    assert r1.status_code == 404

    r2 = client.post(
        "/api/octop-bot/ai-team/my-ai/threads/no-such-thread/messages",
        json={"content": "hello"},
    )
    assert r2.status_code == 404


def test_cross_team_overview_returns_403_and_public_threads_paginates(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, _ = ai_team_api_env
    ctx["state"]["current"] = ctx["ext"]

    r_cross = client.get("/api/octop-bot/ai-team/overview?team_id=ug_ai_team_default")
    assert r_cross.status_code == 403

    ctx["state"]["current"] = ctx["admin"]
    r_p1 = client.get("/api/octop-bot/ai-team/public-threads?limit=1&offset=0")
    r_p2 = client.get("/api/octop-bot/ai-team/public-threads?limit=1&offset=1")
    assert r_p1.status_code == 200 and r_p2.status_code == 200
    assert len(r_p1.json()) == 1 and len(r_p2.json()) == 1
    assert r_p1.json()[0]["msg_pk"] != r_p2.json()[0]["msg_pk"]


def test_async_task_creation_and_completion_over_http(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, _ = ai_team_api_env
    ctx["state"]["current"] = ctx["admin"]

    res = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={
            "name": "HTTP 异步任务测试",
            "project_id": "default",
            "goal": "验证 async_run 通过 HTTP 正常流转",
            "input_content": "输入材料内容",
            "async_run": True,
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["async_running"] is True
    gid = body["group"]["group_id"]

    final_stage = ""
    for _ in range(30):
        ov = client.get(f"/api/octop-bot/ai-team/overview?group_id={gid}")
        assert ov.status_code == 200
        final_stage = ov.json()["group"]["pipeline_stage"]
        if final_stage == "awaiting_human":
            break
        time.sleep(0.1)
    assert final_stage == "awaiting_human"


def test_split_endpoints_and_sse_events_enforce_isolation(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    import json as _json

    client, ctx, _ = ai_team_api_env
    ctx["state"]["current"] = ctx["admin"]

    created = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={
            "name": "拆分端点与SSE隔离测试",
            "project_id": "default",
            "goal": "验证 split endpoints 和 SSE 事件隔离",
            "input_content": "材料",
        },
    )
    assert created.status_code == 200
    gid = created.json()["group"]["group_id"]

    # Same-team member & admin can access split endpoints and light overview
    assert client.get("/api/octop-bot/ai-team/overview?include_threads=false").status_code == 200
    r_tasks = client.get("/api/octop-bot/ai-team/tasks")
    assert r_tasks.status_code == 200 and any(t["group_id"] == gid for t in r_tasks.json()["tasks"])
    r_detail = client.get(f"/api/octop-bot/ai-team/tasks/{gid}")
    assert r_detail.status_code == 200 and r_detail.json()["group"]["group_id"] == gid
    assert client.get("/api/octop-bot/ai-team/experiences").status_code == 200
    assert client.get("/api/octop-bot/ai-team/requirements").status_code == 200

    # SSE initial snapshot streams cleanly
    with client.stream("GET", f"/api/octop-bot/ai-team/tasks/{gid}/events?once=1") as sse_resp:
        assert sse_resp.status_code == 200
        seen_snapshot = False
        for line in sse_resp.iter_lines():
            if line.startswith("data:"):
                payload = _json.loads(line[5:].strip())
                if payload.get("type") == "snapshot":
                    assert payload["group_id"] == gid
                    seen_snapshot = True
                    break
        assert seen_snapshot

    # Confirming with foreign req_id M-402 on own thread is rejected with 403
    th_res = client.post("/api/octop-bot/ai-team/my-ai/threads", json={"title": "自测会话"})
    assert th_res.status_code == 200 and th_res.json()["visibility"] == "private"
    msg_res = client.post(
        f"/api/octop-bot/ai-team/my-ai/threads/{th_res.json()['thread_id']}/messages",
        json={"content": "需求说明"},
    )
    assert msg_res.status_code == 200
    own_msg_pk = msg_res.json()["user_message"]["msg_pk"]
    hijack = client.post(
        "/api/octop-bot/ai-team/requirements",
        json={
            "thread_id": th_res.json()["thread_id"],
            "msg_pk": own_msg_pk,
            "title": "越权覆盖",
            "statement": "越权覆盖",
            "req_id": "M-402",
        },
    )
    assert hijack.status_code == 403

    # External user gets 403 across task detail, SSE stream, and team-scoped split lists
    ctx["state"]["current"] = ctx["ext"]
    assert client.get(f"/api/octop-bot/ai-team/tasks/{gid}").status_code == 403
    assert client.get(f"/api/octop-bot/ai-team/tasks/{gid}/events").status_code == 403
    assert client.get("/api/octop-bot/ai-team/tasks?team_id=ug_ai_team_default").status_code == 403
    assert client.get("/api/octop-bot/ai-team/experiences?team_id=ug_ai_team_default").status_code == 403
    assert client.get("/api/octop-bot/ai-team/requirements?team_id=ug_ai_team_default").status_code == 403


def test_http_archive_resume_and_bot_groups_delete_guard(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    from octop.api.routers import bot_groups
    from octop.infra.db.repos.bot_groups import BotGroupRepo
    from octop.infra.errors import OctopError

    client, ctx, pool = ai_team_api_env
    ctx["state"]["current"] = ctx["admin"]

    created = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={
            "name": "HTTP 归档与恢复测试",
            "project_id": "default",
            "goal": "测试软归档与熔断恢复接口",
            "input_content": "背景材料",
        },
    )
    assert created.status_code == 200
    gid = created.json()["group"]["group_id"]

    # Hard delete via bot_groups.delete must be forbidden for task groups
    with pytest.raises(OctopError) as exc_info:
        bot_groups.delete(
            gid,
            SimpleNamespace(
                db=pool,
                repos=SimpleNamespace(bot_group_repo=BotGroupRepo(pool)),
            ),
            ctx["admin"],
        )
    assert exc_info.value.status == 403

    # Archive -> omitted from default list, present with include_archived=true
    r_arch = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/archive", json={"archived": True})
    assert r_arch.status_code == 200 and r_arch.json()["archived"] is True
    assert all(t["group_id"] != gid for t in client.get("/api/octop-bot/ai-team/tasks").json()["tasks"])
    assert any(
        t["group_id"] == gid
        for t in client.get("/api/octop-bot/ai-team/tasks?include_archived=true").json()["tasks"]
    )

    # Unarchive & test halted resume
    r_unarch = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/archive", json={"archived": False})
    assert r_unarch.status_code == 200 and r_unarch.json()["archived"] is False

    with pool.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'llm_error' WHERE group_id = ?",
            (gid,),
        )
    r_res = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/resume", json={"async_run": False})
    assert r_res.status_code == 200
    assert r_res.json()["group"]["pipeline_stage"] == "awaiting_human"
