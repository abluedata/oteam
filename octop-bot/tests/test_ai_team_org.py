"""Intelligent Organization v031 domain behavior, migrations, and model integration."""

from __future__ import annotations

import asyncio
import io
import json
import pathlib
import tempfile
import time
import urllib.error
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from octop.infra.bot_groups import ai_team_domain as ai_team
from octop.infra.bot_groups.ai_team_domain import deliverables
from octop.infra.bot_groups.ai_team_domain.llm import _resolve_provider_endpoint
from octop.infra.db.migrate import _apply_sqlite_migration, _discover, run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import ErrorCode, OctopError


def _expect_error(fn, expected_status: int | None = None) -> None:
    try:
        fn()
    except OctopError as exc:
        if expected_status is not None:
            assert exc.status == expected_status, (
                f"Expected HTTP {expected_status}, got {exc.status}"
            )
        return
    except ValueError:
        if expected_status is None:
            return
        raise
    raise AssertionError("Expected exception was not raised")


def _seed_chat_thread(
    pool: SqlitePool,
    *,
    user_id: int,
    thread_id: str,
    title: str = "会话",
    project_id: str = "default",
    visibility: str = "private",
    content: str | None = None,
    agent_id: str = "test-chat-agent",
    team_id: str | None = None,
) -> tuple[str, int | None]:
    ts = int(time.time())
    msg_pk: int | None = None
    with pool.transaction() as conn:
        conn.execute(
            """
            INSERT OR IGNORE INTO agents(
              agent_id, user_id, name, description, system_prompt,
              enabled, config_json, kind, is_shared, created_at, updated_at
            ) VALUES (?, ?, '测试助手', 'desc', 'prompt', 1, '{}', 'expert', 0, ?, ?)
            """,
            (agent_id, user_id, ts, ts),
        )
        conn.execute(
            """
            INSERT INTO threads(
              thread_id, agent_id, user_id, channel_type, session_key,
              title, pinned, last_active, created_at, project_id, visibility, user_group_id
            ) VALUES (?, ?, ?, 'dashboard', ?, ?, 0, ?, ?, ?, ?, ?)
            """,
            (
                thread_id,
                agent_id,
                user_id,
                f"dash:{user_id}:{thread_id}",
                title,
                ts,
                ts,
                project_id,
                visibility,
                team_id,
            ),
        )
        if content is not None:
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
            msg_pk = int(cur.lastrowid or 0)
    return thread_id, msg_pk


def test_missing_thread_raises_not_found_not_attribute_error() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "missing_thread.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            with pytest.raises(OctopError) as ei1:
                ai_team.set_thread_visibility(
                    pool, caller_user_id=1, thread_id="nonexistent_tid", visibility="public"
                )
            assert ei1.value.code is ErrorCode.NOT_FOUND
            assert ei1.value.status == 404

            with pytest.raises(OctopError) as ei3:
                ai_team.confirm_project_requirement(
                    pool,
                    caller_user_id=1,
                    caller_name="小李",
                    thread_id="nonexistent_tid",
                    msg_pk=1,
                    title="t",
                    statement="s",
                )
            assert ei3.value.code is ErrorCode.NOT_FOUND
        finally:
            pool.close()


class _FakeResp:
    def __init__(self, payload: dict) -> None:
        self._raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeResp:
        return self

    def __exit__(self, *args: object) -> None:
        return None


def test_sealed_provider_decryption_and_auto_fallback_resolution() -> None:
    from octop.infra.crypto.sealed_repos import SealedProviderRepo
    from octop.infra.db.repos.providers import ProviderRepo
    from octop.infra.db.repos.secrets import SecretRepo

    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "sealed_prov.db")
        try:
            run_migrations(pool)
            sealed = SealedProviderRepo(ProviderRepo(pool), SecretRepo(pool))
            sealed.create(
                name="chiyi",
                kind="openai",
                base_url="https://api.example.com",
                api_key="sk-real-secret-value-9999",
                models_json=json.dumps(
                    [
                        {"id": "disabled-model", "enabled": False},
                        {"id": "gpt-6.1-sol", "enabled": True},
                    ]
                ),
                extra_json=json.dumps({"purpose": "chat"}),
            )
            # Even without active_model or ai_team:llm_config, Level 3.5 resolves decrypted key + enabled model
            resolved = _resolve_provider_endpoint(pool)
            assert resolved is not None
            base_url, api_key, model_name = resolved
            assert base_url == "https://api.example.com"
            assert api_key == "sk-real-secret-value-9999"
            assert model_name == "gpt-6.1-sol"
        finally:
            pool.close()


async def test_multi_team_bridge_isolation() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "bridge.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            ts = int(time.time())
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO users(id, username, display_name, password_hash, role, created_at)
                    VALUES
                      (101, 'mem_x', 'X成员', 'h', 'user', ?),
                      (102, 'mem_y', 'Y成员', 'h', 'user', ?)
                    """,
                    (ts, ts),
                )
                conn.execute(
                    """
                    INSERT INTO user_group(user_group_id, name, description, enabled, created_at, updated_at)
                    VALUES
                      ('ug_x', '团队X', 'X团队', 1, ?, ?),
                      ('ug_y', '团队Y', 'Y团队', 1, ?, ?)
                    """,
                    (ts, ts, ts, ts),
                )
                # user 1 (小李) is a bridge member in BOTH ug_x and ug_y
                conn.execute(
                    """
                    INSERT INTO user_group_member(user_group_id, user_id, created_at)
                    VALUES
                      ('ug_x', 1, ?), ('ug_x', 101, ?),
                      ('ug_y', 1, ?), ('ug_y', 102, ?)
                    """,
                    (ts, ts, ts, ts),
                )
                conn.execute(
                    """
                    INSERT INTO agents(agent_id, user_id, name, description, system_prompt, enabled, config_json, kind, is_shared, created_at, updated_at)
                    VALUES ('role_x_only', 101, 'X团队专属AI', 'desc', 'x-prompt', 1, '{}', 'expert', 1, ?, ?)
                    """,
                    (ts, ts),
                )

            # Work created strictly inside ug_x by mem_x
            th_x_id, msg_x_pk = _seed_chat_thread(
                pool,
                user_id=101,
                thread_id="th_x_public",
                title="X团队公开背景",
                project_id="px",
                visibility="public",
                content="X团队核心约束：禁止跨团队读取",
                team_id="ug_x",
            )
            assert msg_x_pk is not None
            req_x = ai_team.confirm_project_requirement(
                pool,
                caller_user_id=101,
                caller_name="X成员",
                thread_id=th_x_id,
                msg_pk=msg_x_pk,
                title="X要求",
                statement="仅限X团队",
                project_id="px",
                team_id="ug_x",
            )
            task_x = await ai_team.create_task_and_run_pipeline_async(
                pool,
                caller_user_id=101,
                name="X团队机密任务",
                project_id="px",
                goal="输出X团队方案",
                input_content="内部数据",
                team_id="ug_x",
            )
            gid_x = task_x["group"]["group_id"]
            await ai_team.drain_background_tasks()
            exp_x = ai_team.extract_experience_candidate(
                pool,
                project_id="px",
                source_group_id=gid_x,
                source_revision_note="X团队修订",
                title="X团队经验卡",
                applicable_when="X",
                not_applicable_when="Y",
                action_steps="步骤",
            )

            # mem_y (in ug_y only) must NOT see any ug_x artifacts despite bridge user 1
            tasks_y = ai_team.list_team_tasks(pool, caller_user_id=102, team_id="ug_y")
            assert all(t["group_id"] != gid_x for t in tasks_y["tasks"])
            assert all(r["group_id"] != gid_x for r in tasks_y["human_requests"])
            assert all(t["group_id"] != gid_x for t in tasks_y["pending_collaborations"])
            # Bridge user 1 querying ug_x via list_team_tasks receives human_requests & pending_collaborations
            ai_team.create_human_request(
                pool,
                caller_user_id=101,
                group_id=gid_x,
                target_user_id=1,
                question="X团队待确认事项",
            )
            tasks_x_for_bridge = ai_team.list_team_tasks(pool, caller_user_id=1, team_id="ug_x")
            assert any(r["group_id"] == gid_x for r in tasks_x_for_bridge["human_requests"])
            # Bridge user 1 querying ug_y must still NOT receive ug_x's human_requests or pending_collaborations
            tasks_y_for_bridge = ai_team.list_team_tasks(pool, caller_user_id=1, team_id="ug_y")
            assert all(r["group_id"] != gid_x for r in tasks_y_for_bridge["human_requests"])
            assert all(t["group_id"] != gid_x for t in tasks_y_for_bridge["pending_collaborations"])
            _expect_error(
                lambda: ai_team.get_task_detail(pool, caller_user_id=102, group_id=gid_x),
                expected_status=403,
            )
            assert all(
                m["thread_id"] != th_x_id
                for m in ai_team.list_team_public_threads(pool, caller_user_id=102, team_id="ug_y")
            )
            assert all(
                r["req_id"] != req_x["req_id"]
                for r in ai_team.list_team_requirements(pool, caller_user_id=102, team_id="ug_y")
            )
            assert all(
                e["exp_id"] != exp_x["exp_id"]
                for e in ai_team.list_team_experiences(pool, caller_user_id=102, team_id="ug_y")
            )
            assert all(
                r["agent_id"] != "role_x_only"
                for r in ai_team.list_available_roles(pool, caller_user_id=102, team_id="ug_y")
            )
        finally:
            pool.close()


def test_orphan_experience_fails_closed_and_concurrent_ids_unique() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "exp_safe.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            ts = int(time.time())
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO team_experiences(
                      exp_id, project_id, user_group_id, title, applicable_when, not_applicable_when,
                      action_steps, source_group_id, reviewed_by, status, version, created_at, updated_at
                    ) VALUES ('E-ORPHAN', 'default', NULL, '孤立经验', 'a', 'b', 'c', NULL, NULL, 'candidate', 1, ?, ?)
                    """,
                    (ts, ts),
                )
            _expect_error(
                lambda: ai_team.publish_experience(
                    pool, caller_user_id=1, caller_name="小李", exp_id="E-ORPHAN"
                ),
                expected_status=403,
            )
            _expect_error(
                lambda: ai_team.disable_experience(pool, caller_user_id=1, exp_id="E-ORPHAN"),
                expected_status=403,
            )

            created_ids = [
                ai_team.extract_experience_candidate(
                    pool,
                    project_id="default",
                    source_group_id="group_customer_a_spec",
                    source_revision_note=f"note {i}",
                    title=f"并发经验 {i}",
                    applicable_when="a",
                    not_applicable_when="b",
                    action_steps="step",
                )["exp_id"]
                for i in range(5)
            ]
            assert len(set(created_ids)) == 5
        finally:
            pool.close()


def test_llm_config_encrypted_at_rest_and_usage_recorded() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "enc_usage.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            secret_key = "sk-secret-fernet-test-9999"
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="enc-model",
                api_key=secret_key,
                enabled=True,
            )
            with pool.connect() as conn:
                row = conn.execute(
                    "SELECT value FROM settings WHERE key = ?", (ai_team.LLM_CONFIG_KEY,)
                ).fetchone()
            assert row is not None
            raw_json = str(row["value"])
            assert secret_key not in raw_json, "API key must be encrypted at rest"
            opened = ai_team.get_llm_config(pool, mask_key=False)
            assert opened["api_key"] == secret_key

            fake = _FakeResp(
                {
                    "choices": [{"message": {"content": "ok"}}],
                    "usage": {"prompt_tokens": 120, "completion_tokens": 40, "total_tokens": 160},
                }
            )
            with patch("urllib.request.urlopen", return_value=fake):
                result = ai_team.call_llm_chat_detailed(
                    pool,
                    [{"role": "user", "content": "hi"}],
                    record_usage={"agent_id": "ai-planner", "user_id": 1, "group_id": "g_usage"},
                )
            assert result.error is None and result.text == "ok" and result.used_real_llm
            with pool.connect() as conn:
                u_row = conn.execute(
                    "SELECT agent_id, input_tokens, output_tokens, model, source FROM usage_log WHERE source = 'ai_team'"
                ).fetchone()
            assert u_row is not None
            assert u_row["input_tokens"] == 120 and u_row["output_tokens"] == 40
            assert u_row["model"] == "enc-model"
        finally:
            pool.close()


def test_reset_demo_data_preserves_real_web_threads(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OCTOP_DEMO_MODE", "1")
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "reset_threads.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            ts = int(time.time())
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO agents(
                      agent_id, user_id, name, description, system_prompt,
                      enabled, config_json, kind, is_shared, created_at, updated_at
                    ) VALUES ('test-chat-agent', 1, '测试助手', 'desc', 'prompt', 1, '{}', 'expert', 0, ?, ?)
                    """,
                    (ts, ts),
                )
                conn.execute(
                    """
                    INSERT INTO threads(
                      thread_id, agent_id, user_id, channel_type, session_key,
                      title, pinned, last_active, created_at, project_id, visibility
                    ) VALUES ('thread_real_prod_user_1', 'test-chat-agent', 1, 'web', 'web:1:real', '真实生产会话', 0, 1700000100, 1700000100, 'prod', 'private')
                    """,
                )
                conn.execute(
                    """
                    INSERT INTO thread_messages(thread_id, seq, message_id, role, message_json, created_at)
                    VALUES ('thread_real_prod_user_1', 1, 'real_msg_1', 'user', '{"content":"真实记录"}', 1700000100)
                    """
                )
            ai_team.reset_demo_data(pool, force=False)
            with pool.connect() as conn:
                th = conn.execute(
                    "SELECT thread_id FROM threads WHERE thread_id = 'thread_real_prod_user_1'"
                ).fetchone()
                msg = conn.execute(
                    "SELECT message_id FROM thread_messages WHERE thread_id = 'thread_real_prod_user_1'"
                ).fetchone()
            assert th is not None and msg is not None
        finally:
            pool.close()


def test_promote_chat_rule_keeps_thread_private() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "priv_def.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            tid, msg_pk = _seed_chat_thread(
                pool,
                user_id=1,
                thread_id="th_priv_check",
                title="默认隐私会话",
                content="敏感内部约定：不要外传",
            )
            req = ai_team.promote_my_ai_rule(
                pool,
                caller_user_id=1,
                title="敏感约定",
                statement="对外输出前必须脱敏",
                thread_id=tid,
                msg_pk=msg_pk,
            )
            assert req["status"] == "active"
            with pool.connect() as conn:
                row = conn.execute(
                    "SELECT visibility FROM threads WHERE thread_id = ?", (tid,)
                ).fetchone()
            assert row is not None and row["visibility"] == "private"
        finally:
            pool.close()


@pytest.fixture
def workspace(tmp_path):
    pool = SqlitePool(tmp_path / "org.db")
    try:
        run_migrations(pool)
        bundle = ai_team.ensure_demo_seeded(pool)
        yield pool, {user["username"]: user["id"] for user in bundle["users"]}
    finally:
        pool.close()


def _detail(pool, uid, gid):
    return ai_team.get_task_detail(pool, uid, gid)


def _configure(pool):
    ai_team.save_llm_config(
        pool,
        base_url="https://unit.example/v1",
        model="mock-model",
        api_key="test-key",
        enabled=True,
    )


def _reply(text):
    return _FakeResp({"choices": [{"message": {"content": text}}]})


async def test_background_streaming_planner_requests_and_self_fix(workspace, monkeypatch):
    pool, users = workspace
    li, zhang = users["xiaoli"], users["xiaozhang_demo"]
    _configure(pool)
    planned = (
        "先核对兑换要求。<human_requests>"
        + json.dumps(
            [
                {
                    "target_user_id": zhang,
                    "question": "幂等键约束？",
                    "options": ["会员级", "系统级"],
                }
            ],
            ensure_ascii=False,
        )
        + "</human_requests>"
    )
    responses = iter(
        [
            planned,
            "# 积分方案\n草稿",
            '{"verdict":"needs_fix","fixed_gap":"记账失败退回","attention":"核对重放结果"}',
            "# 积分方案\n补齐记账失败退回",
        ]
    )
    calls = []

    def fake_open(request, **kwargs):
        calls.append(json.loads(request.data))
        return _reply(next(responses))

    monkeypatch.setattr("urllib.request.urlopen", fake_open)
    created = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        goal="请帮我生成积分兑换幂等与退款核验方案。附上可测试的交付验收标准。",
        project_id="customer-a",
    )
    gid = created["group_id"]
    assert created["async_running"] and created["pipeline_stage"] == "planning"
    assert len(created["group"]["name"]) <= 22 and "请帮我" not in created["group"]["name"]
    assert created["group"]["referenced_rules_count"] == 1
    assert zhang in {x["user_id"] for x in created["group"]["collaborators"]}
    async with ai_team.task_event_hub.subscribe(gid) as events:
        await ai_team.drain_background_tasks()
        received = []
        while not events.empty():
            received.append(events.get_nowait())
    assert [e["delta"] for e in received if e["type"] == "draft_delta"] == [
        "# 积分方案\n草稿",
        "# 积分方案\n补齐记账失败退回",
    ]
    assert [call["stream"] for call in calls] == [False, True, False, True]
    assert "后端负责人" in calls[0]["messages"][1]["content"]
    assert "相同请求不得重复扣减积分" in calls[0]["messages"][1]["content"]
    detail = _detail(pool, li, gid)
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert detail["human_requests"][0]["question"] == "幂等键约束？"
    assert "<human_requests>" not in "".join(x["text"] for x in detail["group_messages"])
    version = detail["deliverable_versions"][0]
    assert version["checker_verdict"] == "self_fixed"
    assert version["check_fixed"] == "已自动补齐：记账失败退回"
    assert version["check_attention"] == "核对重放结果"
    with pool.connect() as conn:
        assert (
            conn.execute(
                "SELECT checker_verdict FROM deliverable_versions WHERE group_id = ?", (gid,)
            ).fetchone()[0]
            == "passed"
        )


async def test_unconfigured_http_error_and_retry_leave_no_fake_drafts(workspace, monkeypatch):
    pool, users = workspace
    li = users["xiaoli"]
    initial = await ai_team.create_task_and_run_pipeline_async(
        pool, caller_user_id=li, goal="请生成一份可以讨论的交付方案"
    )
    gid = initial["group_id"]
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, gid)
    assert detail["group"]["pipeline_stage"] == "error"
    assert "尚未连接可用模型" in detail["group"]["error_message"]
    assert detail["deliverable_versions"] == []
    assert detail["group_messages"][-1]["slot"] == "system:llm_error"

    _configure(pool)

    def fail(*args, **kwargs):
        raise urllib.error.HTTPError("https://unit.example", 401, "unauthorized", {}, io.BytesIO())

    monkeypatch.setattr("urllib.request.urlopen", fail)
    retry = await ai_team.retry_failed_task_async(pool, gid, caller_user_id=li)
    assert retry["async_running"]
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, gid)
    assert detail["deliverable_versions"] == []
    assert "HTTP 401" in detail["group"]["error_message"]

    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: _reply("# 验收与回归方案"))
    await ai_team.retry_failed_task_async(pool, gid, caller_user_id=li)
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, gid)
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert detail["group"]["error_message"] == ""
    assert detail["deliverable_versions"][0]["version"] == 1


async def test_lease_recovery_requeues_and_expired_worker_cannot_publish(workspace, monkeypatch):
    pool, users = workspace
    li = users["xiaoli"]
    _configure(pool)
    started, resume = asyncio.Event(), asyncio.Event()

    async def stalled(*args, **kwargs):
        started.set()
        await resume.wait()
        return ai_team.LLMCallResult("# 旧执行结果", True, "live")

    monkeypatch.setattr(
        "octop.infra.bot_groups.ai_team_domain.pipeline.call_llm_chat_async", stalled
    )
    result = await ai_team.create_task_and_run_pipeline_async(
        pool, caller_user_id=li, goal="验证任务恢复后的租约独占能力"
    )
    gid = result["group_id"]
    await started.wait()
    with pytest.raises(OctopError) as blocked:
        await ai_team.post_task_message_async(
            pool, caller_user_id=li, group_id=gid, text="追加需要处理的意见"
        )
    assert blocked.value.code == ErrorCode.THREAD_TURN_ACTIVE
    with pool.transaction() as conn:
        conn.execute(
            "UPDATE bot_group_turns SET lease_until = 0 WHERE group_id = ? AND finished = 0", (gid,)
        )
        turn = conn.execute(
            "SELECT * FROM bot_group_turns WHERE group_id = ? AND finished = 0", (gid,)
        ).fetchone()
        conn.execute(
            "UPDATE bot_group_turns SET finished = 1 WHERE group_id = ? AND finished = 0", (gid,)
        )
    resume.set()
    await ai_team.drain_background_tasks()
    with pool.transaction() as conn:
        conn.execute(
            "UPDATE bot_group_turns SET finished = 0 WHERE group_id = ? AND request_id = ?",
            (gid, turn["request_id"]),
        )
        conn.execute("UPDATE bot_groups SET pipeline_stage = 'checking' WHERE group_id = ?", (gid,))
    from octop.infra.bot_groups.ai_team_domain.llm import call_llm_chat_async

    monkeypatch.setattr(
        "octop.infra.bot_groups.ai_team_domain.pipeline.call_llm_chat_async", call_llm_chat_async
    )
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: _reply("# 恢复后的结果"))
    ai_team.recover_ai_team_turn(pool, dict(turn))
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, gid)
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert [v["content_md"] for v in detail["deliverable_versions"]] == ["# 恢复后的结果"]


async def test_conflict_and_reply_rule_launch_revision(workspace, monkeypatch):
    pool, users = workspace
    li, zhang, chen = (users[key] for key in ("xiaoli", "xiaozhang_demo", "chenmin_demo"))
    gid = "group_customer_a_spec"
    _configure(pool)
    monkeypatch.setattr(
        "urllib.request.urlopen", lambda *a, **kw: _reply("# 统一口径\n余额不能为负。")
    )
    result = await ai_team.reject_deliverable_version_async(
        pool,
        caller_user_id=zhang,
        group_id=gid,
        version=2,
        comment="允许记负，先兑后扣。",
    )
    assert result["conflict"]["topic"] == "积分是否允许为负"
    assert result["async_running"] is False
    assert _detail(pool, li, gid)["deliverable_versions"][0]["version"] == 2
    await ai_team.resolve_task_conflict_async(
        pool,
        caller_user_id=zhang,
        group_id=gid,
        chosen_option=result["conflict"]["options"][0],
    )
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, gid)
    assert detail["group"]["conflict"] is None and detail["group"]["current_version"] == 3
    assert {c["user_id"]: c["status"] for c in detail["group"]["collaborators"]} == {
        zhang: "confirmed",
        chen: "pending",
    }
    req = detail["human_requests"][0]
    with pytest.raises(OctopError) as exc:
        await ai_team.reply_human_request_async(
            pool, caller_user_id=chen, request_id=req["request_id"], answer="会员级"
        )
    assert exc.value.status == 403
    reply = await ai_team.reply_human_request_async(
        pool,
        caller_user_id=zhang,
        request_id=req["request_id"],
        answer="每个会员的兑换请求编号唯一",
    )
    assert reply["async_running"] and reply["saved_req_id"]
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, gid)
    assert detail["group"]["current_version"] == 4
    assert detail["human_requests"][0]["status"] == "answered"
    rule = next(
        r for r in ai_team.list_team_requirements(pool, li) if r["req_id"] == reply["saved_req_id"]
    )
    assert rule["used_task_count"] == 1
    edited = ai_team.update_or_revoke_requirement(
        pool, caller_user_id=zhang, req_id=rule["req_id"], title="新的幂等规则"
    )
    assert edited["version"] == 2
    assert rule["req_id"] in _detail(pool, li, gid)["stale_requirement_ids"]
    assert (
        await ai_team.sync_task_requirement_async(
            pool, caller_user_id=li, group_id=gid, req_id=rule["req_id"]
        )
    )["async_running"]
    await ai_team.drain_background_tasks()
    assert _detail(pool, li, gid)["group"]["current_version"] == 5
    assert not _detail(pool, li, gid)["stale_requirement_ids"]


async def test_execution_countdown_stop_rollback_and_finish(workspace, monkeypatch):
    pool, users = workspace
    li, zhang = users["xiaoli"], users["xiaozhang_demo"]
    result = await ai_team.create_task_and_run_pipeline_async(pool, caller_user_id=li)
    gid = result["group_id"]
    assert result["pipeline_stage"] == "need_info"
    version = ai_team.create_deliverable_version(
        pool,
        caller_user_id=li,
        group_id=gid,
        title="交付方案",
        content_md="# 交付方案\n将最终报告发送给客户，属于高风险不可撤回动作。",
    )["version"]

    async def approve(**kwargs):
        return await ai_team.approve_deliverable_version_async(
            pool, caller_user_id=li, group_id=gid, version=version, **kwargs
        )

    with pytest.raises(ValueError, match="小张"):
        await approve()
    for member in _detail(pool, li, gid)["group"]["collaborators"]:
        ai_team.manage_task_collaborator(
            pool, caller_user_id=member["user_id"], group_id=gid, action="confirm"
        )
    with pytest.raises(ValueError, match="高风险"):
        await approve()
    with pytest.raises(OctopError) as exc:
        await ai_team.approve_deliverable_version_async(
            pool, caller_user_id=zhang, group_id=gid, version=version
        )
    assert exc.value.status == 403
    approved = await approve(confirmed_high_risk=True)
    assert approved["pipeline_stage"] == "exec_countdown"
    assert approved["execution"]["countdown_seconds"] == 8
    assert all(s["status"] == "pending" for s in approved["execution"]["steps"])
    await ai_team.drain_background_tasks(timeout=0.1)
    changed = await ai_team.change_task_execution(
        pool, caller_user_id=li, group_id=gid, action="cancel"
    )
    assert changed["execution"] is None and changed["pipeline_stage"] == "awaiting_human"
    await ai_team.drain_execution_timers(timeout=0.1)

    monkeypatch.setattr(deliverables, "_EXEC_STEP_SECONDS", 0.02)
    await approve(confirmed_high_risk=True)
    async with ai_team.task_event_hub.subscribe(gid) as queue:
        changed = await ai_team.change_task_execution(
            pool, caller_user_id=li, group_id=gid, action="start-now"
        )
        assert changed["pipeline_stage"] == "executing_actions"
        async with asyncio.timeout(3):
            while True:
                event = await queue.get()
                execution = event.get("execution") or {}
                if any(s["status"] == "done" for s in execution.get("steps", [])):
                    break
        stopped = await ai_team.change_task_execution(
            pool, caller_user_id=li, group_id=gid, action="stop"
        )
    assert stopped["pipeline_stage"] == "exec_stopped"
    assert stopped["execution"]["stopped_by_user_id"] == li
    assert {s["status"] for s in stopped["execution"]["steps"]} == {"done", "cancelled"}
    rolled = await ai_team.change_task_execution(
        pool, caller_user_id=li, group_id=gid, action="rollback"
    )
    assert rolled["pipeline_stage"] == "awaiting_human"
    assert rolled["reverted_count"] >= 1 and rolled["irreversible_count"] == 0
    assert rolled["execution"]["rolled_back"]

    await approve(confirmed_high_risk=True)
    async with ai_team.task_event_hub.subscribe(gid) as queue:
        changed = await ai_team.change_task_execution(
            pool, caller_user_id=li, group_id=gid, action="start-now"
        )
        assert changed["execution"]["steps"][0]["status"] == "running"
        async with asyncio.timeout(3):
            while True:
                event = await queue.get()
                execution = event.get("execution") or {}
                if any(
                    s["status"] == "done" and not s["reversible"]
                    for s in execution.get("steps", [])
                ):
                    break
        await ai_team.change_task_execution(pool, caller_user_id=li, group_id=gid, action="stop")
    rolled = await ai_team.change_task_execution(
        pool, caller_user_id=li, group_id=gid, action="rollback"
    )
    assert rolled["irreversible_count"] == 1
    assert any(s["status"] == "done" and not s["reversible"] for s in rolled["execution"]["steps"])

    monkeypatch.setattr(deliverables, "_EXEC_COUNTDOWN_SECONDS", 0.02)
    await approve(confirmed_high_risk=True)
    await ai_team.drain_execution_timers()
    detail = _detail(pool, li, gid)
    assert detail["group"]["pipeline_stage"] == "approved"
    assert all(s["status"] == "done" for s in detail["group"]["execution"]["steps"])
    assert detail["deliverable_versions"][0]["human_status"] == "approved"


@pytest.mark.parametrize("raw_sql", [False, True])
def test_v30_sqlite_check_and_data_migrate_to_v31(tmp_path, raw_sql):
    pool = SqlitePool(tmp_path / "v30.db")
    try:
        for version, path in _discover():
            if version > 30:
                break
            if version == 27:
                with pool.connect() as conn:
                    conn.executescript(path.read_text(encoding="utf-8"))
            else:
                _apply_sqlite_migration(pool, version, path)
        with pool.transaction() as conn:
            conn.execute(
                "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (1, 'member', 'h', 'user', 10)"
            )
            conn.execute(
                """
                INSERT INTO bot_groups(group_id, user_id, name, admin_id, member_ids, reply_mode,
                    created_at, group_kind, pipeline_stage, halt_reason)
                VALUES ('old', 1, '原任务', 'agent', '[]', 'admin_first', 10, 'task', 'halted', '模型连接失败')
                """
            )
            conn.execute(
                "INSERT INTO deliverable_versions(group_id, version, title, content_md, content_hash, author_agent_id, created_at) "
                "VALUES ('old', 1, '旧交付物', '原文', 'hash', 'agent', 10)"
            )
            conn.execute(
                """
                INSERT INTO team_experiences(exp_id, title, applicable_when, not_applicable_when,
                    action_steps, reviewed_by, status, created_at, updated_at)
                VALUES ('E-OLD', '旧经验', '旧场景', '', '核对记录', 1, 'published', 10, 10)
                """
            )
            conn.execute(
                "UPDATE deliverable_versions SET experiences_json = ? WHERE group_id = 'old'",
                (json.dumps([{"exp_id": "E-OLD"}]),),
            )
            conn.execute("UPDATE bot_groups SET current_version = 1 WHERE group_id = 'old'")
        if raw_sql:
            migration = next(path for version, path in _discover() if version == 31)
            with pool.connect() as conn:
                conn.executescript(migration.read_text(encoding="utf-8"))
        for _ in range(2):
            run_migrations(pool)
        with pool.transaction() as conn:
            assert conn.execute("SELECT version FROM _schema_version").fetchone()[0] == max(
                version for version, _ in _discover()
            )
            task = conn.execute("SELECT * FROM bot_groups WHERE group_id = 'old'").fetchone()
            assert tuple(
                task[k]
                for k in ("creator_user_id", "approver_user_id", "pipeline_stage", "error_message")
            ) == (
                1,
                1,
                "error",
                "模型连接失败",
            )
            assert not {
                "halt_reason",
                "budget_limit_cents",
                "budget_used_cents",
                "max_revisions",
            } & set(task.keys())
            assert (
                conn.execute(
                    "SELECT content_md FROM deliverable_versions WHERE group_id = 'old'"
                ).fetchone()[0]
                == "原文"
            )
            conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'exec_countdown' WHERE group_id = 'old'"
            )
            assert (
                conn.execute(
                    "SELECT author_user_id FROM team_experiences WHERE exp_id = 'E-OLD'"
                ).fetchone()[0]
                == 1
            )
        assert _detail(pool, 1, "old")["group"]["applied_author_ids"] == [1]
    finally:
        pool.close()


async def test_native_model_stream_passes_actual_chunks(workspace):
    pool, users = workspace
    zhang = users["xiaozhang_demo"]

    async def stream(_):
        yield {"type": "token", "content": "一"}
        yield {"type": "delta", "text": "二"}

    async def thread(**kwargs):
        return "unit-native-thread"

    native = SimpleNamespace(
        gateway=SimpleNamespace(
            processor=SimpleNamespace(iter_turn_chunks=stream),
            thread_registry=SimpleNamespace(get_or_create_by_key=thread),
        )
    )
    pieces = []
    result = await ai_team.call_llm_chat_async(
        pool,
        [{"role": "user", "content": "开始"}],
        runtime=native,
        caller_user_id=zhang,
        group_id="unit-native",
        agent_id=f"agent_assistant_u{zhang}",
        on_delta=pieces.append,
    )
    assert result.text == "一二" and result.used_real_llm
    assert pieces == ["一", "二"]


def test_http_sse_and_json_with_sse_header(workspace, monkeypatch):
    pool, _ = workspace
    _configure(pool)
    chunks = io.BytesIO(
        b'data: {"choices":[{"delta":{"content":"A"}}]}\n\ndata: {"choices":[{"delta":{"content":"B"}}]}\n\ndata: [DONE]\n'
    )
    chunks.headers = {"Content-Type": "text/event-stream"}
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: chunks)
    seen = []
    result = ai_team.call_llm_chat_detailed(
        pool, [{"role": "user", "content": "draft"}], on_delta=seen.append
    )
    assert result.text == "AB" and seen == ["A", "B"]
    response = io.BytesIO(b'{"choices":[{"message":{"content":"C"}}]}')
    response.headers = {"Content-Type": "text/event-stream"}
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: response)
    result = ai_team.call_llm_chat_detailed(pool, [], on_delta=seen.append)
    assert result.text == "C" and seen == ["A", "B", "C"]


def test_extract_task_attachment_text_supports_docx_xlsx_gbk_and_rejects_empty():
    from docx import Document
    from openpyxl import Workbook

    from octop.infra.bot_groups.ai_team_domain import extract_task_attachment_text

    doc = Document()
    doc.add_paragraph("采购招标技术要求：支持私有化部署")
    docx_buf = io.BytesIO()
    doc.save(docx_buf)
    parsed_docx = extract_task_attachment_text("技术要求.docx", docx_buf.getvalue())
    assert parsed_docx["name"] == "技术要求.docx"
    assert "支持私有化部署" in parsed_docx["content"]
    assert parsed_docx["truncated"] is False

    wb = Workbook()
    ws = wb.active
    ws.append(["模块", "预算(万)"])
    for idx in range(25):
        ws.append([f"智能审核模块-{idx}", 120 + idx])
    xlsx_buf = io.BytesIO()
    wb.save(xlsx_buf)
    parsed_xlsx = extract_task_attachment_text("预算明细.xlsx", xlsx_buf.getvalue(), max_chars=80)
    assert "智能审核模块-0" in parsed_xlsx["content"]
    assert parsed_xlsx["truncated"] is True
    assert parsed_xlsx["char_count"] <= 80

    gbk_bytes = "客户访谈纪要：需要保留审计日志".encode("gb18030")
    parsed_gbk = extract_task_attachment_text("访谈纪要.txt", gbk_bytes)
    assert "需要保留审计日志" in parsed_gbk["content"]

    with pytest.raises(ValueError, match="内容为空"):
        extract_task_attachment_text("empty.md", b"")

    with pytest.raises(ValueError, match="is empty"):
        extract_task_attachment_text("empty.md", b"", locale="en")


async def test_pause_and_resume_drafting_pipeline_cancels_active_stream_and_allows_actions(
    workspace, monkeypatch
):
    pool, users = workspace
    li, zhang = users["xiaoli"], users["xiaozhang_demo"]
    _configure(pool)

    started = asyncio.Event()
    cancelled_streams: list[tuple[str, str]] = []

    async def slow_stream(inbound):
        started.set()
        yield {"type": "token", "content": "# 部分草稿"}
        await asyncio.sleep(30)
        yield {"type": "token", "content": "\n绝不应在暂停后落库"}

    async def fake_thread(**kwargs):
        return "unit-pause-thread"

    native = SimpleNamespace(
        gateway=SimpleNamespace(
            processor=SimpleNamespace(
                iter_turn_chunks=slow_stream,
                cancel_agent_stream=lambda agent_id, thread_id: cancelled_streams.append(
                    (agent_id, thread_id)
                ),
            ),
            thread_registry=SimpleNamespace(get_or_create_by_key=fake_thread),
        )
    )
    # Seed planner agent so native runtime path is exercised
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO agents(agent_id, name, enabled, created_at, updated_at) "
            "VALUES ('ai-planner', '规划 AI', 1, 1, 1) ON CONFLICT(agent_id) DO UPDATE SET enabled = 1"
        )

    created = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        goal="新建任务后测试运行中一键暂停和恢复生成能力",
        runtime=native,
    )
    gid = created["group_id"]
    assert created["pipeline_stage"] == "planning"
    await asyncio.wait_for(started.wait(), timeout=3.0)

    paused = await ai_team.pause_task_pipeline_async(pool, gid, caller_user_id=zhang)
    assert paused["pipeline_stage"] == "paused"
    assert paused["group"]["pipeline_stage"] == "paused"
    assert paused["async_running"] is False
    assert cancelled_streams == [("ai-planner", "unit-pause-thread")]
    assert ai_team.has_active_task_lease(pool, gid) is False

    await ai_team.drain_background_tasks()
    after_pause = _detail(pool, li, gid)
    assert after_pause["group"]["pipeline_stage"] == "paused"
    assert after_pause["group"]["error_message"] == ""
    assert after_pause["deliverable_versions"] == []
    assert any(
        m["slot"] == "system:paused" and m["text"] == "小张 暂停了任务"
        for m in after_pause["group_messages"]
    )

    # Pausing an already paused task raises a clear ValueError
    with pytest.raises(ValueError, match="未在运行中"):
        await ai_team.pause_task_pipeline_async(pool, gid, caller_user_id=li)

    # Restart recovery must NOT auto-restart a manually paused task
    with pool.connect() as conn:
        last_turn = conn.execute(
            "SELECT * FROM bot_group_turns WHERE group_id = ? AND request_id LIKE 'ai-team:%' ORDER BY rowid DESC LIMIT 1",
            (gid,),
        ).fetchone()
    assert last_turn is not None and last_turn["finished"] == 1
    ai_team.recover_ai_team_turn(pool, dict(last_turn))
    assert _detail(pool, li, gid)["group"]["pipeline_stage"] == "paused"

    # Paused task can be archived and unarchived cleanly
    assert (
        ai_team.archive_task(pool, caller_user_id=li, group_id=gid, archived=True)["archived"]
        is True
    )
    assert (
        ai_team.archive_task(pool, caller_user_id=li, group_id=gid, archived=False)["archived"]
        is False
    )

    # Resume with normal HTTP reply finishes cleanly
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: _reply("# 恢复后的正式交付方案"))
    resumed = await ai_team.resume_paused_task_async(pool, gid, caller_user_id=li)
    assert resumed["async_running"] is True
    assert resumed["pipeline_stage"] == "planning"
    await ai_team.drain_background_tasks()
    final = _detail(pool, li, gid)
    assert final["group"]["pipeline_stage"] == "awaiting_human"
    assert any(
        m["slot"] == "system:resumed" and m["text"] == "小李 继续了任务"
        for m in final["group_messages"]
    )
    assert final["deliverable_versions"][0]["version"] == 1
    assert "恢复后的正式交付方案" in final["deliverable_versions"][0]["content_md"]


def test_inspect_team_deliverable_flags_placeholders_empty_tables_and_unclosed_fences():
    from octop.infra.bot_groups.ai_team_domain.pipeline import _inspect_team_deliverable

    assert any("为空" in item for item in _inspect_team_deliverable("   "))
    assert any("占位内容" in item for item in _inspect_team_deliverable("# 方案\n预算：待填写"))
    assert any(
        "占位内容" in item for item in _inspect_team_deliverable("# 方案\n客户：{{client_name}}")
    )
    assert any(
        "章节标题" in item
        for item in _inspect_team_deliverable(
            "一段没有标题的正文。",
            plan="# 一、背景\n## 二、实施步骤\n",
        )
    )
    assert any(
        "空表格" in item
        for item in _inspect_team_deliverable("# 报价表\n\n| 模块 | 费用 |\n| --- | --- |\n")
    )
    assert any(
        "未闭合的代码块" in item
        for item in _inspect_team_deliverable("# 配置\n```yaml\nport: 8088\n")
    )
    assert (
        _inspect_team_deliverable(
            "# 实施计划\n\n| 阶段 | 负责人 |\n| --- | --- |\n| 一期 | 小张 |\n\n```yaml\nok: true\n```\n",
            plan="# 实施计划\n## 排期",
        )
        == []
    )


async def test_team_pipeline_auto_check_forces_fix_even_when_checker_says_passed(
    workspace, monkeypatch
):
    pool, users = workspace
    li = users["xiaoli"]
    _configure(pool)

    # 1: planner outline, 2: executor draft with leftover placeholder,
    # 3: checker mistakenly says passed, 4: executor auto-fix fills the placeholder.
    replies = iter(
        [
            "# 一、目标\n## 二、实施方案\n",
            "# 一、目标\n\n预算：待填写\n\n| 模块 | 负责人 |\n| --- | --- |\n",
            '{"verdict":"passed","fixed_gap":"","attention":"请确认排期"}',
            "# 一、目标\n\n预算：120 万\n\n| 模块 | 负责人 |\n| --- | --- |\n| 后端 | 小张 |\n",
        ]
    )
    prompts_seen: list[str] = []

    def fake_urlopen(req, *args, **kwargs):
        prompts_seen.append(req.data.decode("utf-8"))
        return _reply(next(replies))

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    created = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        name="自动体检闭环验证",
        goal="产出一份可评审的完整方案",
        acceptance_criteria="不可包含待填写占位符或空表格",
    )
    await ai_team.drain_background_tasks()
    detail = _detail(pool, li, created["group_id"])
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert len(prompts_seen) == 4
    # Checker prompt received the programmatic findings
    assert "程序自动体检发现以下硬性问题" in prompts_seen[2]
    v1 = detail["deliverable_versions"][0]
    assert v1["checker_verdict"] == "self_fixed"
    assert "占位内容" in v1["check_fixed"]
    assert "待填写" not in v1["content_md"]
    assert "120 万" in v1["content_md"]


async def test_pause_update_task_roles_and_preset_role_instructions_apply_on_resume(
    workspace, monkeypatch
):
    pool, users = workspace
    li = users["xiaoli"]
    _configure(pool)

    # 1. Update built-in preset role instructions & name (scoped to current team)
    updated_preset = ai_team.update_preset_role(
        pool,
        caller_user_id=li,
        agent_id="ai-planner",
        name="方案总控 AI",
        description="专注拆解风险与验收清单",
        system_prompt="必须以【总控清单】开头并标注高风险边界。",
    )
    assert updated_preset["agent_id"] == "ai-planner"
    assert updated_preset["name"] == "方案总控 AI"
    assert "总控清单" in updated_preset["system_prompt"]

    # Preset update persists in list_available_roles
    avail = {r["agent_id"]: r for r in ai_team.list_available_roles(pool, li)}
    assert avail["ai-planner"]["name"] == "方案总控 AI"
    assert "总控清单" in avail["ai-planner"]["system_prompt"]

    # Non-preset agent_id is rejected by update_preset_role
    with pytest.raises(ai_team.AiTeamInputError, match="内置默认"):
        ai_team.update_preset_role(
            pool,
            caller_user_id=li,
            agent_id="custom-nonexistent",
            name="非法",
        )

    # 2. Start a task whose LLM blocks until paused
    import threading

    started = threading.Event()
    unblock = threading.Event()

    def blocking_urlopen(req, *args, **kwargs):
        started.set()
        unblock.wait(timeout=5)
        return _reply("# 迟到的响应")

    monkeypatch.setattr("urllib.request.urlopen", blocking_urlopen)
    created = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        name="运行中调整 AI 分工测试",
        goal="验证运行中拦截、暂停后改分工并继续生效",
    )
    gid = created["group_id"]
    assert await asyncio.to_thread(started.wait, 2.0)

    # While running, changing member_agent_ids must be rejected with clear pause guidance
    with pytest.raises(ai_team.AiTeamInputError, match="先暂停任务"):
        ai_team.update_task_settings(
            pool,
            caller_user_id=li,
            group_id=gid,
            member_agent_ids=["ai-executor", "ai-checker"],
        )

    # Pause task
    paused = await ai_team.pause_task_pipeline_async(pool, gid, caller_user_id=li)
    unblock.set()
    await ai_team.drain_background_tasks()
    assert paused["pipeline_stage"] == "paused"

    # Empty role list must be rejected
    with pytest.raises(ai_team.AiTeamInputError, match="至少需要保留 1 位"):
        ai_team.update_task_settings(
            pool,
            caller_user_id=li,
            group_id=gid,
            member_agent_ids=[],
        )

    # Update task roles while paused: swap to [ai-planner, ai-executor] (2-role pipeline)
    updated_bundle = ai_team.update_task_settings(
        pool,
        caller_user_id=li,
        group_id=gid,
        member_agent_ids=["ai-planner", "ai-executor"],
    )
    assert [r["agent_id"] for r in updated_bundle["group"]["pipeline_roles"]] == [
        "ai-planner",
        "ai-executor",
    ]
    assert updated_bundle["group"]["pipeline_roles"][0]["name"] == "方案总控 AI"
    assert any(
        m["slot"].startswith("system:roles:") and "方案总控 AI → 执行 AI" in m["text"]
        for m in updated_bundle["group_messages"]
    )

    # Update preset prompt again AFTER update_task_settings to verify _run_pipeline refreshes latest instructions
    ai_team.update_preset_role(
        pool,
        caller_user_id=li,
        agent_id="ai-executor",
        system_prompt="正文必须包含【最新执行约束-v2】。",
    )

    captured_payloads: list[str] = []

    def capture_urlopen(req, *args, **kwargs):
        captured_payloads.append(req.data.decode("utf-8"))
        return _reply("# 调整分工后的交付物\n\n## 要点\n已完成全部要求。")

    monkeypatch.setattr("urllib.request.urlopen", capture_urlopen)
    resumed = await ai_team.resume_paused_task_async(pool, gid, caller_user_id=li)
    assert resumed["async_running"] is True
    await ai_team.drain_background_tasks()

    # 2-role pipeline: planner + executor (no checker call)
    assert len(captured_payloads) == 2
    assert "总控清单" in captured_payloads[0]
    assert "最新执行约束-v2" in captured_payloads[1]
    final = _detail(pool, li, gid)
    assert final["group"]["pipeline_stage"] == "awaiting_human"
    assert final["deliverable_versions"][0]["version"] == 1
