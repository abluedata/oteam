"""SOP nodes resolve one role in the task's own scope and use the selected engine."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.bot_groups.ai_team_domain import (
    events,
    pipeline,
    sop_dispatch,
    sop_runtime,
    sop_store,
)
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.deliverable_store import create_deliverable_version
from octop.infra.bot_groups.ai_team_domain.external_runner import ExternalStageResult
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from octop.infra.bot_groups.ai_team_domain.pipeline_context import assemble_pipeline_run_context
from octop.infra.bot_groups.ai_team_domain.pipeline_guards import ModelExecutionError
from octop.infra.bot_groups.ai_team_domain.role_engine_store import (
    RoleEngineSpec,
    save_scope_role_engine,
)
from octop.infra.bot_groups.ai_team_domain.sop_expert import run_sop_expert
from octop.infra.bot_groups.ai_team_domain.task_workspace_sync import workspaces_base_dir
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.settings import SettingsRepo

NODE = {"id": "work", "kind": "agent", "name": "撰写说明", "rule": "逐条标明依据"}


@pytest.fixture
def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SqlitePool]:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    for key in (
        "OCTOP_DESKTOP_MODE",
        "OCTOP_CLIENT_MODE",
        "OCTOP_ALLOW_MULTI_USER_EXTERNAL_AGENTS",
    ):
        monkeypatch.delenv(key, raising=False)
    pool = SqlitePool(tmp_path / "sop.db")
    try:
        run_migrations(pool)
        with pool.transaction() as conn:
            conn.executemany(
                "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, '', ?, 1)",
                [(1, "admin", "admin"), (2, "member", "user")],
            )
            conn.execute(
                "INSERT INTO user_group(user_group_id, name, created_at, updated_at) VALUES ('team', 'A', 1, 1)"
            )
            conn.executemany(
                "INSERT INTO user_group_member(user_group_id, user_id, created_at) VALUES ('team', ?, 1)",
                [(1,), (2,)],
            )
            conn.executemany(
                """INSERT INTO bot_groups(group_id, user_id, creator_user_id, approver_user_id,
                   name, admin_id, member_ids, reply_mode, goal, memory, created_at, group_kind, user_group_id)
                   VALUES (?, 1, 1, 1, '编写使用指南', 'ai', '[]', 'admin_first', ?, '输入资料正文', 1, 'task', ?)""",
                [
                    (group, json.dumps({"goal": "面向初学者", "criteria": "简明"}), team)
                    for group, team in [("personal", None), ("shared", "team")]
                ],
            )
        yield pool
    finally:
        pool.close()


async def test_unassigned_sop_expert_uses_global_codex_workspace_and_actual_output(
    db: SqlitePool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = SettingsRepo(db)
    ee.set_multi_user_external_agents_allowed(settings, True)
    ee.set_external_execution_engine(settings, "codex", model="chosen", thought_level="high")

    async def run(**kwargs: Any) -> ExternalStageResult:
        assert (kwargs["runner"], kwargs["stage"]) == ("codex", "executing")
        assert (kwargs["model"], kwargs["thought_level"]) == ("chosen", "high")
        assert kwargs["cwd"] == workspaces_base_dir() / "1" / "shared" / "documents"
        for piece in (
            "撰写说明",
            "逐条标明依据",
            "上游人工产出",
            "面向初学者",
            "简明",
            "输入资料正文",
        ):
            assert piece in kwargs["prompt"]
        path = kwargs["cwd"] / "deliverables" / "deliverable.md"
        path.write_text("# 实际交付正文", encoding="utf-8")
        return ExternalStageResult("文件已写入", True)

    external = AsyncMock(side_effect=run)
    local = AsyncMock(side_effect=AssertionError("unexpected model call"))
    monkeypatch.setattr(pipeline, "run_external_agent_stage", external)
    monkeypatch.setattr(pipeline, "call_llm_chat_async", local)
    text = await run_sop_expert(
        db, group_id="shared", user_id=2, node=NODE, state={}, context="上游人工产出"
    )
    assert text == "# 实际交付正文"
    external.assert_awaited_once()
    local.assert_not_awaited()


@pytest.mark.parametrize("external", [False, True])
async def test_sop_expert_reads_only_routed_input_not_latest_task_version(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch, external: bool
) -> None:
    previous = "并列甲的旧交付内容"
    upstream = "开发者确认的最新需求"
    create_deliverable_version(db, group_id="shared", title="甲", content_md=previous)
    ordinary = await assemble_pipeline_run_context(db, "shared", note="继续修订")
    assert previous in ordinary.prompt and "继续修订" in ordinary.prompt

    if external:
        settings = SettingsRepo(db)
        ee.set_multi_user_external_agents_allowed(settings, True)
        ee.set_external_execution_engine(settings, "codex")

    async def run(**kwargs: Any) -> ExternalStageResult:
        path = kwargs["cwd"] / "deliverables" / "deliverable.md"
        assert not path.exists() or previous not in path.read_text(encoding="utf-8")
        return ExternalStageResult("乙的独立输出", True)

    remote = AsyncMock(side_effect=run)
    model = AsyncMock(return_value=LLMCallResult("乙的独立输出", True, "live"))
    monkeypatch.setattr(pipeline, "run_external_agent_stage", remote)
    monkeypatch.setattr(pipeline, "call_llm_chat_async", model)
    text = await run_sop_expert(
        db, group_id="shared", user_id=2, node=NODE, state={}, context=upstream
    )
    assert text == "乙的独立输出"
    [call] = (remote if external else model).await_args_list
    prompt = call.kwargs["prompt"] if external else call.args[1][1]["content"]
    assert previous not in prompt
    assert prompt.count(upstream) == 1


async def test_personal_role_inherits_owner_engine_but_team_uses_model(
    db: SqlitePool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ee.set_multi_user_external_agents_allowed(SettingsRepo(db), True)
    save_scope_role_engine(
        db,
        agent_id="ai-executor",
        team_id=None,
        owner_user_id=1,
        spec=RoleEngineSpec(mode="external", runner="codex", model="personal"),
    )
    external = AsyncMock(return_value=ExternalStageResult("个人稿", True))
    local = AsyncMock(return_value=LLMCallResult("团队稿", True, "live"))
    monkeypatch.setattr(pipeline, "run_external_agent_stage", external)
    monkeypatch.setattr(pipeline, "call_llm_chat_async", local)
    state = {"agent_id": "ai-executor", "role": "主编"}
    assert (
        await run_sop_expert(
            db, group_id="personal", user_id=1, node=NODE, state=state, context="上游"
        )
        == "个人稿"
    )
    [external_call] = external.await_args_list
    assert external_call.kwargs["model"] == "personal"
    assert external_call.kwargs["strict_options"] is True
    caller, runtime = object(), object()
    assert (
        await run_sop_expert(
            db,
            group_id="shared",
            user_id=2,
            node=NODE,
            state=state,
            context="上游",
            runtime=runtime,
            caller_user=caller,
        )
        == "团队稿"
    )
    external.assert_awaited_once()
    [local_call] = local.await_args_list
    assert "主编" in local_call.args[1][0]["content"]
    kwargs = local_call.kwargs
    assert (kwargs["agent_id"], kwargs["caller_user_id"], kwargs["group_id"]) == (
        "ai-executor",
        2,
        "shared",
    )
    assert kwargs["runtime"] is runtime and kwargs["caller_user"] is caller


async def test_sop_expert_checks_scope_and_multiuser_policy_before_dispatch(
    db: SqlitePool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ee.set_external_execution_engine(SettingsRepo(db), "codex")
    external = AsyncMock(side_effect=AssertionError("unexpected external call"))
    local = AsyncMock(side_effect=AssertionError("unexpected model call"))
    monkeypatch.setattr(pipeline, "run_external_agent_stage", external)
    monkeypatch.setattr(pipeline, "call_llm_chat_async", local)
    with pytest.raises(AiTeamInputError, match="专家"):
        await run_sop_expert(
            db,
            group_id="shared",
            user_id=2,
            node=NODE,
            state={"agent_id": "unavailable"},
            context="",
        )
    with pytest.raises((AiTeamInputError, ModelExecutionError), match="多人服务器"):
        await run_sop_expert(db, group_id="shared", user_id=2, node=NODE, state={}, context="")
    external.assert_not_awaited()
    local.assert_not_awaited()


@pytest.mark.parametrize("external", [False, True])
async def test_failed_sop_expert_never_returns_empty_output_or_switches_engines(
    db: SqlitePool,
    monkeypatch: pytest.MonkeyPatch,
    external: bool,
) -> None:
    if external:
        ee.set_multi_user_external_agents_allowed(SettingsRepo(db), True)
        ee.set_external_execution_engine(SettingsRepo(db), "codex")
    runner = AsyncMock(
        return_value=ExternalStageResult("partial", False, error_message="外部执行失败")
    )
    local = AsyncMock(return_value=LLMCallResult(" \n", True, "live"))
    monkeypatch.setattr(pipeline, "run_external_agent_stage", runner)
    monkeypatch.setattr(pipeline, "call_llm_chat_async", local)
    with pytest.raises(ModelExecutionError, match="外部执行失败" if external else "空"):
        await run_sop_expert(db, group_id="shared", user_id=2, node=NODE, state={}, context="")
    assert (runner.await_count, local.await_count) == (int(external), int(not external))


async def test_external_completion_without_new_output_does_not_reuse_previous_node(
    db: SqlitePool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = SettingsRepo(db)
    ee.set_multi_user_external_agents_allowed(settings, True)
    ee.set_external_execution_engine(settings, "codex")
    path = workspaces_base_dir() / "1" / "shared" / "documents" / "deliverables" / "deliverable.md"
    path.parent.mkdir(parents=True)
    path.write_text("上一步旧稿", encoding="utf-8")
    runner = AsyncMock(return_value=ExternalStageResult("已完成工作区执行。", True))
    monkeypatch.setattr(pipeline, "run_external_agent_stage", runner)
    with pytest.raises(ModelExecutionError, match="交付物"):
        await run_sop_expert(db, group_id="shared", user_id=2, node=NODE, state={}, context="")
    assert path.read_text(encoding="utf-8") == "上一步旧稿"
    runner.assert_awaited_once()


@pytest.mark.parametrize("legacy", [False, True])
async def test_expired_sop_lease_never_replays_the_expert_or_legacy_pipeline(
    db: SqlitePool,
    monkeypatch: pytest.MonkeyPatch,
    legacy: bool,
) -> None:
    graph = {
        "nodes": [
            {"id": "input", "kind": "human", "decision_options": ["提供需求"]} if legacy else NODE
        ]
    }
    template = sop_store.create_sop_template(
        db, 1, name="工作流", graph=graph, team_id="team", publish=True
    )
    sop_runtime.init_task_sop_run(
        db, caller_user_id=1, group_id="shared", sop_id=template["sop_id"]
    )
    lease = events.acquire_task_lease(
        db, "shared", "task" if legacy else "sop", {} if legacy else {"node_id": "work"}
    )
    if legacy:
        with db.transaction() as conn:
            conn.execute("UPDATE bot_groups SET pipeline_stage='planning' WHERE group_id='shared'")
    else:
        run = sop_runtime.SopExecution(db, 1, "shared", None, lease=lease)
        run.flow.states["work"]["status"] = "running"
        run.save()
    retry = AsyncMock()
    model = AsyncMock(side_effect=AssertionError("automatic replay"))
    monkeypatch.setattr(pipeline, "retry_failed_task_async", retry)
    monkeypatch.setattr(pipeline, "call_llm_chat_async", model)
    turn = {"group_id": "shared", "request_id": lease[0]}
    events.recover_ai_team_turn(db, turn)
    assert events.has_active_task_lease(db, "shared")
    with db.transaction() as conn:
        conn.execute("UPDATE bot_group_turns SET lease_until=0 WHERE request_id=?", (lease[0],))
    events.recover_ai_team_turn(db, turn)
    events.recover_ai_team_turn(db, turn)
    await events.drain_background_tasks()
    retry.assert_not_awaited()
    model.assert_not_awaited()
    with db.connect() as conn:
        task = conn.execute(
            "SELECT pipeline_stage FROM bot_groups WHERE group_id='shared'"
        ).fetchone()
        assert task["pipeline_stage"] == "awaiting_human"
        assert conn.execute(
            "SELECT finished FROM bot_group_turns WHERE request_id=?", (lease[0],)
        ).fetchone()["finished"]
    snapshot = sop_store.get_task_sop_run(db, 1, "shared")
    assert snapshot is not None
    if legacy:
        assert snapshot["node_states"]["input"]["status"] == "waiting"
        assert snapshot["receipts_by_node"]["input"] == []
        return
    assert snapshot["status"] == "blocked" and not snapshot["signoff_gate"]["allowed"]
    state = snapshot["node_states"]["work"]
    assert state["status"] == "failed" and "中断" in state["summary"]
    [receipt] = snapshot["receipts_by_node"]["work"]
    assert not receipt["passed"] and receipt["exit_code"] is None
    assert state["last_receipt_id"] == receipt["receipt_id"]
    assert snapshot["transitions"][-1]["receipt_id"] == receipt["receipt_id"]
    retried = await sop_dispatch.rerun_sop_from_node(
        db, 1, "shared", "work", payload={"content": "已核对"}
    )
    assert retried["node_states"]["work"]["status"] == "done"
    assert [item["attempt"] for item in retried["receipts_by_node"]["work"]] == [1, 2]
