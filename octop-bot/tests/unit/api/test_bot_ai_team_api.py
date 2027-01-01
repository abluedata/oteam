"""HTTP router + auth integration tests for /api/octop-bot/ai-team/*."""

from __future__ import annotations

import io
import json
import pathlib
import tempfile
import time
from collections.abc import Iterable, Iterator
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from octop.api.app import _install_exception_handlers
from octop.api.deps import current_user, get_server
from octop.api.routers import bot_ai_team
from octop.infra.bot_groups import ai_team_domain as ai_team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.users import UserRepo
from octop.infra.users.identity import User
from octop.infra.users.permissions import BASELINE_PERMISSIONS


def _make_user(
    uid: int,
    username: str,
    role: str = "user",
    permissions: Iterable[str] | None = None,
) -> User:
    return User(
        id=uid,
        username=username,
        role=role,
        display_name=username,
        permissions=frozenset(BASELINE_PERMISSIONS if permissions is None else permissions),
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
            UserRepo(pool).set_permissions(member_user.id, list(member_user.permissions))
            ext_user = _make_user(users_map["wang_external"]["id"], "wang_external", "user")

            app = FastAPI()
            _install_exception_handlers(app)
            app.include_router(bot_ai_team.router, prefix="/api/octop-bot")
            app.dependency_overrides[get_server] = lambda: SimpleNamespace(
                services=SimpleNamespace(db=pool)
            )
            app.dependency_overrides[current_user] = lambda: state["current"]

            with TestClient(app) as client:
                yield (
                    client,
                    {"admin": admin_user, "member": member_user, "ext": ext_user, "state": state},
                    pool,
                )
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

    res_test = client.post(
        "/api/octop-bot/ai-team/llm-config/test",
        json={
            "provider_name": "Test",
            "base_url": "https://api.example.com/v1",
            "model": "m1",
            "enabled": True,
        },
    )
    assert res_test.status_code == 403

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
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, pool = ai_team_api_env
    ai_team.save_llm_config(
        pool,
        base_url="https://unit.example/v1",
        model="test",
        api_key="unit-key",
        enabled=True,
    )
    monkeypatch.setattr(
        "urllib.request.urlopen",
        lambda *a, **kw: io.BytesIO(
            json.dumps({"choices": [{"message": {"content": "# 测试方案"}}]}).encode()
        ),
    )
    res = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={"goal": "验证通过 HTTP 提交任务后由后台流水线异步生成交付物"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["async_running"] and body["group"]["pipeline_stage"] == "planning"
    gid = body["group"]["group_id"]

    assert client.portal is not None
    client.portal.call(ai_team.drain_background_tasks)
    detail = client.get(f"/api/octop-bot/ai-team/tasks/{gid}").json()
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert detail["deliverable_versions"][0]["version"] == 1


def _insert_chat_message(
    pool: SqlitePool,
    *,
    user_id: int,
    thread_id: str,
    content: str,
    title: str = "自测会话",
    visibility: str = "private",
) -> int:
    ts = int(time.time())
    with pool.transaction() as conn:
        conn.execute(
            """
            INSERT OR IGNORE INTO agents(
              agent_id, user_id, name, description, system_prompt,
              enabled, config_json, kind, is_shared, created_at, updated_at
            ) VALUES ('test-chat-agent', ?, '测试助手', 'desc', 'prompt', 1, '{}', 'expert', 0, ?, ?)
            """,
            (user_id, ts, ts),
        )
        conn.execute(
            """
            INSERT INTO threads(
              thread_id, agent_id, user_id, channel_type, session_key,
              title, pinned, last_active, created_at, project_id, visibility
            ) VALUES (?, 'test-chat-agent', ?, 'dashboard', ?, ?, 0, ?, ?, 'default', ?)
            """,
            (thread_id, user_id, f"dash:{user_id}:{thread_id}", title, ts, ts, visibility),
        )
        cur = conn.execute(
            """
            INSERT INTO thread_messages(thread_id, seq, message_id, role, message_json, created_at)
            VALUES (?, 1, ?, 'user', ?, ?)
            """,
            (
                thread_id,
                f"m_{thread_id}_1",
                json.dumps({"role": "user", "content": content}, ensure_ascii=False),
                ts,
            ),
        )
        return int(cur.lastrowid or 0)


def test_split_endpoints_and_sse_events_enforce_isolation(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, pool = ai_team_api_env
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

    assert client.portal is not None
    client.portal.call(ai_team.drain_background_tasks)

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
                payload = json.loads(line[5:].strip())
                if payload.get("type") == "snapshot":
                    assert payload["group_id"] == gid
                    seen_snapshot = True
                    break
        assert seen_snapshot

    # Confirming with foreign requirement ID on own thread is rejected with 403
    own_msg_pk = _insert_chat_message(
        pool,
        user_id=ctx["admin"].id,
        thread_id="th_own_hijack_test",
        content="需求说明",
    )
    hijack = client.post(
        "/api/octop-bot/ai-team/requirements",
        json={
            "thread_id": "th_own_hijack_test",
            "msg_pk": own_msg_pk,
            "title": "越权覆盖",
            "statement": "越权覆盖",
            "req_id": "R-POINTS-IDEMPOTENCY",
        },
    )
    assert hijack.status_code == 403

    # External user gets 403 across task detail, SSE stream, and team-scoped split lists
    ctx["state"]["current"] = ctx["ext"]
    assert client.get(f"/api/octop-bot/ai-team/tasks/{gid}").status_code == 403
    assert client.get(f"/api/octop-bot/ai-team/tasks/{gid}/events").status_code == 403
    assert client.get("/api/octop-bot/ai-team/tasks?team_id=ug_ai_team_default").status_code == 403
    assert (
        client.get("/api/octop-bot/ai-team/experiences?team_id=ug_ai_team_default").status_code
        == 403
    )
    assert (
        client.get("/api/octop-bot/ai-team/requirements?team_id=ug_ai_team_default").status_code
        == 403
    )


def test_http_archive_retry_delete_and_native_delete_guard(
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
            "goal": "测试软归档和失败任务重试接口",
            "input_content": "背景材料",
        },
    )
    assert created.status_code == 200
    gid = created.json()["group"]["group_id"]

    assert client.portal is not None
    client.portal.call(ai_team.drain_background_tasks)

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
    assert all(
        t["group_id"] != gid for t in client.get("/api/octop-bot/ai-team/tasks").json()["tasks"]
    )
    assert any(
        t["group_id"] == gid
        for t in client.get("/api/octop-bot/ai-team/tasks?include_archived=true").json()["tasks"]
    )

    unarchived = client.post(
        f"/api/octop-bot/ai-team/tasks/{gid}/archive", json={"archived": False}
    )
    assert unarchived.status_code == 200 and unarchived.json()["archived"] is False
    detail = client.get(f"/api/octop-bot/ai-team/tasks/{gid}").json()
    assert detail["group"]["pipeline_stage"] == "error"
    assert detail["deliverable_versions"] == []
    retry = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/retry")
    assert retry.status_code == 200 and retry.json()["async_running"]
    client.portal.call(ai_team.drain_background_tasks)
    ctx["state"]["current"] = ctx["member"]
    assert client.delete(f"/api/octop-bot/ai-team/tasks/{gid}").status_code == 403
    ctx["state"]["current"] = ctx["admin"]
    assert client.delete(f"/api/octop-bot/ai-team/tasks/{gid}").json()["deleted"] is True


def test_v031_members_handoff_requests_and_private_rule_promotion(ai_team_api_env) -> None:
    client, ctx, pool = ai_team_api_env
    root = "/api/octop-bot/ai-team"
    team = "ug_ai_team_default"
    admin, member, external = (ctx[key] for key in ("admin", "member", "ext"))
    overview = client.get(f"{root}/overview?team_id={team}").json()
    assert {u["display_name"] for u in overview["users"]} == {"小李", "小张", "陈敏"}
    assert len(overview["tasks"]) == 3 and len(overview["human_requests"]) == 2
    assert len(overview["pending_collaborations"]) == 1
    assert overview["current_user"]["role_title"] == "产品负责人"
    member_patch = client.patch(
        f"{root}/teams/{team}/members/{member.id}",
        json={"role_title": "账务负责人", "responsibility": "确认账本一致性"},
    )
    assert member_patch.status_code == 200
    assert client.post(f"{root}/tasks", json={"approver_user_id": external.id}).status_code == 403

    created = client.post(f"{root}/tasks", json={"name": "账务", "approver_user_id": member.id})
    assert created.status_code == 200
    group = created.json()["group"]
    gid = group["group_id"]
    task_url = f"{root}/tasks/{gid}"
    assert group["creator_user_id"] == admin.id
    assert group["owner_user_id"] == group["approver_user_id"] == member.id
    assert group["pipeline_stage"] == "need_info"
    assert {c["user_id"]: c["status"] for c in group["collaborators"]}[admin.id] == "confirmed"
    changed = client.post(f"{task_url}/set-approver", json={"approver_user_id": admin.id})
    assert changed.status_code == 200 and changed.json()["approver_user_id"] == admin.id
    collaborators = {item["user_id"]: item for item in changed.json()["collaborators"]}
    assert collaborators[member.id]["role_title"] == "账务负责人"
    assert collaborators[member.id]["status"] == "pending"
    assert admin.id not in collaborators

    request = client.post(
        f"{root}/human-requests",
        json={"group_id": gid, "target_user_id": member.id, "question": "如何核对账本？"},
    )
    assert request.status_code == 200
    assert request.json()["target_role_title"] == "账务负责人"
    reply_url = f"{root}/human-requests/{request.json()['request_id']}/reply"
    assert client.post(reply_url, json={"answer": "对照流水号"}).status_code == 403
    ctx["state"]["current"] = member
    response = client.post(reply_url, json={"answer": "对照流水号"})
    assert response.status_code == 200 and response.json()["status"] == "answered"
    assert response.json()["saved_req_id"] and not response.json()["async_running"]

    thread_id = "th_private_draft_v031"
    msg_pk = _insert_chat_message(
        pool,
        user_id=member.id,
        thread_id=thread_id,
        title="私人草稿",
        content="账本以流水号关联",
    )
    promoted = client.post(
        f"{root}/promote-rule",
        json={
            "thread_id": thread_id,
            "msg_pk": msg_pk,
            "statement": "账本以流水号关联",
        },
    )
    assert promoted.status_code == 200 and promoted.json()["status"] == "active"
    with pool.connect() as conn:
        vis_row = conn.execute(
            "SELECT visibility FROM threads WHERE thread_id = ?", (thread_id,)
        ).fetchone()
    assert vis_row is not None and vis_row["visibility"] == "private"
    req_id = promoted.json()["req_id"]
    assert (
        client.post(
            f"{task_url}/requirement-refs", json={"action": "attach", "req_id": req_id}
        ).status_code
        == 200
    )
    assert (
        next(r for r in client.get(f"{root}/requirements").json() if r["req_id"] == req_id)[
            "used_task_count"
        ]
        == 1
    )
    assert (
        client.post(
            f"{task_url}/requirement-refs", json={"action": "detach", "req_id": req_id}
        ).status_code
        == 200
    )
    req_url = f"{root}/requirements/{req_id}"
    assert client.patch(req_url, json={"revoke": True}).json()["status"] == "revoked"
    assert client.patch(req_url, json={"enable": True}).json()["status"] == "active"

    ctx["state"]["current"] = external
    assert client.get(task_url).status_code == 403
    assert client.get(f"{root}/overview").json()["human_requests"] == []


def test_archived_task_requests_hidden_from_board_and_explicit_detail_no_fallback(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, _ = ai_team_api_env
    root = "/api/octop-bot/ai-team"
    admin, member = ctx["admin"], ctx["member"]
    ctx["state"]["current"] = admin

    created = client.post(
        f"{root}/tasks",
        json={"name": "归档待办测试任务", "goal": "验证归档任务不污染看板待办"},
    )
    assert created.status_code == 200
    gid = created.json()["group"]["group_id"]
    assert client.portal is not None
    client.portal.call(ai_team.drain_background_tasks)

    req_res = client.post(
        f"{root}/human-requests",
        json={"group_id": gid, "target_user_id": member.id, "question": "归档前待确认问题"},
    )
    assert req_res.status_code == 200
    req_id = req_res.json()["request_id"]

    # Before archiving, member sees the pending request on /tasks board
    ctx["state"]["current"] = member
    before_tasks = client.get(f"{root}/tasks").json()
    assert any(r["request_id"] == req_id for r in before_tasks["human_requests"])

    # Archive the task
    ctx["state"]["current"] = admin
    assert client.post(f"{root}/tasks/{gid}/archive", json={"archived": True}).status_code == 200

    # After archiving, /tasks board excludes archived task's human_request
    ctx["state"]["current"] = member
    after_tasks = client.get(f"{root}/tasks").json()
    assert not any(r["request_id"] == req_id for r in after_tasks["human_requests"])

    # Explicit overview?group_id=<archived> returns that exact archived task instead of tasks[0]
    ov_archived = client.get(f"{root}/overview?group_id={gid}").json()
    assert ov_archived["group"] is not None
    assert ov_archived["group"]["group_id"] == gid
    assert any(r["request_id"] == req_id for r in ov_archived["human_requests"])

    # Explicit overview?group_id=nonexistent returns group=None instead of falling back to tasks[0]
    ov_missing = client.get(f"{root}/overview?group_id=no_such_group_999").json()
    assert ov_missing["group"] is None


def test_sse_stream_stops_after_team_membership_revoked(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    import asyncio

    from octop.infra.bot_groups.ai_team_domain import task_event_hub

    client, ctx, pool = ai_team_api_env
    root = "/api/octop-bot/ai-team"
    admin, member = ctx["admin"], ctx["member"]
    ctx["state"]["current"] = admin

    created = client.post(
        f"{root}/tasks",
        json={"name": "SSE 撤权隔离测试", "goal": "验证被移出团队后不再收到后续事件"},
    )
    assert created.status_code == 200
    gid = created.json()["group"]["group_id"]
    assert client.portal is not None
    client.portal.call(ai_team.drain_background_tasks)

    ctx["state"]["current"] = member

    async def _run_sse_revocation() -> list[dict[str, object]]:
        class _FakeReq:
            async def is_disconnected(self) -> bool:
                return False

        resp = await bot_ai_team.task_events(
            group_id=gid,
            request=_FakeReq(),  # type: ignore[arg-type]
            team_id=None,
            once=False,
            user=member,
            server=SimpleNamespace(services=SimpleNamespace(db=pool)),
        )
        received: list[dict[str, object]] = []

        async def _consume() -> None:
            async for chunk in resp.body_iterator:
                text = (
                    chunk.decode("utf-8") if isinstance(chunk, (bytes, bytearray)) else str(chunk)
                )
                for line in text.splitlines():
                    if line.startswith("data:"):
                        received.append(json.loads(line[5:].strip()))

        consumer = asyncio.create_task(_consume())
        for _ in range(50):
            if received:
                break
            await asyncio.sleep(0.02)
        assert len(received) == 1 and received[0]["type"] == "snapshot"

        # Revoke member's team membership while SSE is still open
        with pool.transaction() as conn:
            conn.execute("DELETE FROM user_group_member WHERE user_id = ?", (member.id,))

        # Publish a sensitive event; stream must close without delivering it
        task_event_hub.publish(gid, {"type": "collaborators_updated", "secret": "should-not-leak"})
        await asyncio.wait_for(consumer, timeout=3.0)
        return received

    events = asyncio.run(_run_sse_revocation())
    assert [e["type"] for e in events] == ["snapshot"]


def test_ai_team_write_routes_enforce_space_permissions(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    client, ctx, pool = ai_team_api_env
    member: User = ctx["member"]
    legacy_myai_only = _make_user(
        member.id,
        member.username,
        "user",
        permissions=("octop_bot_myai",),
    )
    ctx["state"]["current"] = legacy_myai_only

    # Legacy octop_bot_myai maps to chat only — team workspace endpoints stay 403
    assert client.get("/api/octop-bot/ai-team/overview").status_code == 403
    assert client.get("/api/octop-bot/ai-team/tasks").status_code == 403
    assert client.get("/api/octop-bot/ai-team/experiences").status_code == 403
    assert client.get("/api/octop-bot/ai-team/requirements").status_code == 403
    assert (
        client.post(
            "/api/octop-bot/ai-team/promote-rule",
            json={"title": "越权要求", "statement": "无团队要求权限不应沉淀"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/octop-bot/ai-team/tasks",
            json={"name": "越权任务", "goal": "无团队任务权限不应创建成功"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/octop-bot/ai-team/experiences",
            json={"title": "越权经验", "statement": "无团队要求权限不应写入"},
        ).status_code
        == 403
    )

    # Pure chat user also cannot access team overview or promote without octop_bot_exp
    chat_only = _make_user(
        member.id,
        member.username,
        "user",
        permissions=("chat", "experts"),
    )
    ctx["state"]["current"] = chat_only
    assert client.get("/api/octop-bot/ai-team/overview").status_code == 403
    assert (
        client.post(
            "/api/octop-bot/ai-team/promote-rule",
            json={"title": "越权要求", "statement": "纯对话用户不应写入团队要求"},
        ).status_code
        == 403
    )

    # Chat + octop_bot_exp user (or legacy octop_bot_myai + octop_bot_exp) can promote rules from chat
    tid = "th_perm_promote"
    msg_pk = _insert_chat_message(
        pool,
        user_id=member.id,
        thread_id=tid,
        content="统一接口错误码",
    )
    chat_and_exp = _make_user(
        member.id,
        member.username,
        "user",
        permissions=("octop_bot_myai", "octop_bot_exp"),
    )
    ctx["state"]["current"] = chat_and_exp
    ov_resp = client.get("/api/octop-bot/ai-team/overview")
    assert ov_resp.status_code == 200
    assert ov_resp.json()["tasks"] == []
    assert ov_resp.json()["group"] is None
    promoted = client.post(
        "/api/octop-bot/ai-team/promote-rule",
        json={"thread_id": tid, "msg_pk": msg_pk, "statement": "统一接口错误码"},
    )
    assert promoted.status_code == 200 and promoted.json()["status"] == "active"


def test_http_pause_and_resume_task_endpoints_and_isolation(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio as _asyncio

    client, ctx, pool = ai_team_api_env
    ctx["state"]["current"] = ctx["admin"]
    ai_team.save_llm_config(
        pool,
        base_url="https://unit.example/v1",
        model="test",
        api_key="unit-key",
        enabled=True,
    )

    gate = _asyncio.Event()

    async def stalled(*args, **kwargs):
        await gate.wait()
        return ai_team.LLMCallResult("# 被暂停的旧结果", True, "live")

    monkeypatch.setattr(
        "octop.infra.bot_groups.ai_team_domain.pipeline.call_llm_chat_async", stalled
    )

    created = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={"goal": "测试通过 HTTP 暂停正在运行的新建任务并随后继续或删除"},
    )
    assert created.status_code == 200
    gid = created.json()["group"]["group_id"]
    assert created.json()["group"]["pipeline_stage"] == "planning"

    # External user cannot pause
    ctx["state"]["current"] = ctx["ext"]
    assert client.post(f"/api/octop-bot/ai-team/tasks/{gid}/pause").status_code == 403

    # Same-team user can pause
    ctx["state"]["current"] = ctx["member"]
    paused = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/pause")
    assert paused.status_code == 200, paused.text
    assert paused.json()["group"]["pipeline_stage"] == "paused"
    assert paused.json()["async_running"] is False

    # Pausing again returns 400
    assert client.post(f"/api/octop-bot/ai-team/tasks/{gid}/pause").status_code == 400

    # External user cannot resume
    ctx["state"]["current"] = ctx["ext"]
    assert client.post(f"/api/octop-bot/ai-team/tasks/{gid}/resume").status_code == 403

    # Restore real LLM call + fake HTTP response and resume
    from octop.infra.bot_groups.ai_team_domain.llm import call_llm_chat_async

    monkeypatch.setattr(
        "octop.infra.bot_groups.ai_team_domain.pipeline.call_llm_chat_async",
        call_llm_chat_async,
    )
    monkeypatch.setattr(
        "urllib.request.urlopen",
        lambda *a, **kw: io.BytesIO(
            json.dumps({"choices": [{"message": {"content": "# 恢复完成方案"}}]}).encode()
        ),
    )

    ctx["state"]["current"] = ctx["admin"]
    resumed = client.post(f"/api/octop-bot/ai-team/tasks/{gid}/resume")
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["async_running"] is True
    assert client.portal is not None
    client.portal.call(ai_team.drain_background_tasks)

    detail = client.get(f"/api/octop-bot/ai-team/tasks/{gid}").json()
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert detail["deliverable_versions"][0]["version"] == 1

    # Resuming a non-paused task returns 400
    assert client.post(f"/api/octop-bot/ai-team/tasks/{gid}/resume").status_code == 400


def test_create_deliverable_maps_domain_validation_to_400(
    ai_team_api_env: tuple[TestClient, dict, SqlitePool],
) -> None:
    """Ensure routes without ad-hoc try/except still map AiTeamInputError to HTTP 400."""
    client, _ctx, pool = ai_team_api_env
    overview = client.get("/api/octop-bot/ai-team/overview").json()
    gid = overview["tasks"][0]["group_id"]
    with pool.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET conflict_json = ? WHERE group_id = ?",
            ('{"topic": "积分冲突"}', gid),
        )
    resp = client.post(
        f"/api/octop-bot/ai-team/groups/{gid}/deliverables",
        json={"title": "新版方案", "content_md": "# 正文"},
    )
    assert resp.status_code == 400
    assert "冲突" in resp.json()["error"]["message"]
