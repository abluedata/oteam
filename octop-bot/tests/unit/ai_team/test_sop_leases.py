"""SOP execution must own the task lease and revoke stale evidence before reruns."""

from __future__ import annotations

import asyncio
import threading
from functools import partial
from typing import Any

import pytest
from tests.unit.ai_team.test_sop_expert import db as db

from octop.infra.bot_groups.ai_team_domain import (
    events,
    pipeline,
    sop_dispatch,
    sop_runtime,
    sop_store,
)
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from octop.infra.bot_groups.ai_team_domain.pipeline_guards import EXEC_STAGES
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import OctopError


def _start(pool: SqlitePool, *nodes: dict[str, Any]) -> None:
    template = sop_store.create_sop_template(
        pool, 1, team_id="team", name="主流程", graph={"nodes": list(nodes)}, publish=True
    )
    sop_runtime.init_task_sop_run(
        pool, caller_user_id=1, group_id="shared", sop_id=template["sop_id"]
    )


def test_archive_between_decision_and_save_prevents_all_sop_writes(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    _start(db, {"id": "choice", "kind": "human", "decision_options": ["通过"]})
    before = sop_store.get_task_sop_run(db, 1, "shared")
    save = sop_runtime.SopExecution.save

    def archive_then_save(run: sop_runtime.SopExecution) -> dict[str, Any]:
        assert run.flow.states["choice"]["status"] == "done"
        pipeline.archive_task(db, caller_user_id=1, group_id="shared")
        return save(run)

    with monkeypatch.context() as patch:
        patch.setattr(sop_runtime.SopExecution, "save", archive_then_save)
        with pytest.raises(OctopError) as conflict:
            sop_runtime.submit_sop_human_decision(db, 2, "shared", "choice", decision="通过")
        assert conflict.value.status == 409
    assert sop_store.get_task_sop_run(db, 1, "shared") == before
    with db.connect() as conn:
        task = conn.execute("SELECT archived_at FROM bot_groups WHERE group_id='shared'").fetchone()
        assert task["archived_at"] is not None
    pipeline.archive_task(db, caller_user_id=1, group_id="shared", archived=False)
    saved = sop_runtime.submit_sop_human_decision(db, 2, "shared", "choice", decision="通过")
    assert saved["node_states"]["choice"]["status"] == "done"
    assert len(saved["receipts_by_node"]["choice"]) == 1


@pytest.mark.parametrize(
    "kind, check_id", [("check", "deliverable_quality"), ("preview", "preview_build")]
)
async def test_first_manual_check_owns_lease_before_running(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch, kind: str, check_id: str
) -> None:
    _start(
        db,
        {
            "id": "blocked",
            "kind": "check",
            "check_id": "deliverable_quality",
            "check_params": {"required_keywords": ["缺失的关键词"]},
        },
        {"id": "other", "kind": kind, "check_id": check_id if kind == "check" else ""},
    )
    blocked = await sop_dispatch.execute_sop_node(db, 1, "shared", "blocked")
    assert blocked["status"] == "blocked"
    assert blocked["node_states"]["other"]["status"] == "waiting"
    assert not events.has_active_task_lease(db, "shared")
    entered = threading.Barrier(2, timeout=10)
    release = threading.Event()
    calls: list[str] = []
    original = sop_runtime.execute_registered_check

    def slow_check(name: str, *args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append(name)
        if len(calls) == 1:
            entered.wait()
            assert release.wait(10)
        return original(name, *args, **kwargs)

    monkeypatch.setattr(sop_runtime, "execute_registered_check", slow_check)
    first = asyncio.create_task(sop_dispatch.execute_sop_node(db, 1, "shared", "other"))
    try:
        await asyncio.to_thread(entered.wait)
        with pytest.raises(OctopError) as busy:
            await sop_dispatch.execute_sop_node(db, 2, "shared", "other")
        assert busy.value.status == 409
        assert events.has_active_task_lease(db, "shared")
    finally:
        release.set()
        finished = await first
    assert calls == [check_id]
    [receipt] = finished["receipts_by_node"]["other"]
    assert receipt["check_id"] == check_id and receipt["attempt"] == 1 and receipt["passed"]
    assert not events.has_active_task_lease(db, "shared")


async def test_invalid_first_check_releases_lease_and_remains_retryable(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET memory='' WHERE group_id='shared'")
    _start(
        db,
        {
            "id": "gate",
            "kind": "check",
            "check_id": "deliverable_quality",
            "check_params": {"min_length": -1},
        },
    )
    original = sop_runtime.execute_registered_check

    def invalid_check(*args: Any, **kwargs: Any) -> dict[str, Any]:
        assert events.has_active_task_lease(db, "shared")
        return original(*args, **kwargs)

    monkeypatch.setattr(sop_runtime, "execute_registered_check", invalid_check)
    with pytest.raises(AiTeamInputError, match="最短正文长度"):
        await sop_dispatch.execute_sop_node(db, 1, "shared", "gate", payload={"content": "初稿"})
    assert not events.has_active_task_lease(db, "shared")
    run = sop_store.get_task_sop_run(db, 1, "shared")
    assert run and run["node_states"]["gate"]["status"] == "waiting"
    assert run["deliverable_version"] == 0 and not run["receipts_by_node"]["gate"]


@pytest.mark.parametrize(
    "action", [sop_dispatch.execute_sop_node, sop_dispatch.rerun_sop_from_node]
)
async def test_slow_subflow_rerun_revokes_signoff_before_child_starts(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch, action: Any
) -> None:
    child = sop_store.create_sop_template(
        db,
        1,
        name="子流程",
        team_id="team",
        publish=True,
        graph={"nodes": [{"id": "review", "kind": "human"}]},
    )
    _start(db, {"id": "sub", "kind": "sub", "sub_sop_id": child["sop_id"]})
    payload = {"decisions": {"sub::review": "签收"}}
    first = await sop_dispatch.execute_sop_node(db, 1, "shared", "sub", payload=payload)
    assert first["signoff_gate"]["allowed"]
    entered, release = asyncio.Event(), asyncio.Event()
    original = sop_runtime.SopExecution.child

    async def slow_child(*args: Any, **kwargs: Any) -> dict[str, Any]:
        entered.set()
        await release.wait()
        return await original(*args, **kwargs)

    monkeypatch.setattr(sop_runtime.SopExecution, "child", slow_child)
    pending = asyncio.create_task(action(db, 1, "shared", "sub", payload=payload))
    try:
        await asyncio.wait_for(entered.wait(), timeout=5)
        assert events.has_active_task_lease(db, "shared")
        running = sop_store.get_task_sop_run(db, 1, "shared")
        assert running and not running["signoff_gate"]["allowed"]
        assert running["node_states"]["sub"]["status"] == "running"
        assert "last_receipt_id" not in running["node_states"]["sub"]
        with pytest.raises(OctopError) as busy:
            sop_runtime.signoff_task_sop_run(db, 1, "shared")
        assert busy.value.status == 409
    finally:
        release.set()
        completed = await pending
    assert completed["signoff_gate"]["allowed"]
    assert [r["attempt"] for r in completed["receipts_by_node"]["sub"]] == [1, 2]
    assert not events.has_active_task_lease(db, "shared")


async def test_rework_to_subflow_keeps_lease_through_automatic_recheck(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    child = sop_store.create_sop_template(
        db,
        1,
        name="起草",
        team_id="team",
        publish=True,
        graph={"nodes": [{"id": "author", "kind": "agent"}]},
    )
    template = sop_store.create_sop_template(
        db,
        1,
        name="复查",
        team_id="team",
        publish=True,
        graph={
            "nodes": [
                {"id": "sub", "kind": "sub", "sub_sop_id": child["sop_id"]},
                {
                    "id": "gate",
                    "kind": "check",
                    "check_id": "python_script_gate",
                    "check_params": {"required_keywords": ["已修订"]},
                },
            ],
            "edges": [
                {"id": "next", "from": "sub", "to": "gate"},
                {"id": "back", "from": "gate", "to": "sub", "type": "rework"},
            ],
        },
    )
    sop_runtime.init_task_sop_run(
        db, caller_user_id=1, group_id="shared", sop_id=template["sop_id"]
    )
    active = []

    async def draft(*args: Any, **kwargs: Any) -> LLMCallResult:
        active.append(events.has_active_task_lease(db, "shared"))
        return LLMCallResult("初稿" if len(active) == 1 else "已修订", True, "live")

    monkeypatch.setattr(pipeline, "call_llm_chat_async", draft)
    await sop_dispatch.execute_sop_node(db, 1, "shared", "sub")
    failed = await sop_dispatch.execute_sop_node(db, 1, "shared", "gate")
    assert failed["status"] == "blocked"
    fixed = await sop_dispatch.trigger_sop_rework(db, 1, "shared", "gate")
    assert active == [True, True]
    assert fixed["signoff_gate"]["allowed"]
    assert [r["passed"] for r in fixed["receipts_by_node"]["gate"]] == [False, True]
    assert not events.has_active_task_lease(db, "shared")


@pytest.mark.parametrize("stage", sorted(EXEC_STAGES))
async def test_reservation_checks_stage_after_loading_snapshot(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch, stage: str
) -> None:
    _start(db, {"id": "work", "kind": "agent"})

    def load_then_change_stage(*args: Any, **kwargs: Any) -> sop_runtime.SopExecution:
        run = sop_runtime.SopExecution(*args, **kwargs)
        with db.transaction() as conn:
            conn.execute("UPDATE bot_groups SET pipeline_stage=? WHERE group_id='shared'", (stage,))
        return run

    monkeypatch.setattr(sop_dispatch, "SopExecution", load_then_change_stage)
    with pytest.raises(AiTeamInputError, match="执行流程"):
        await sop_dispatch.rerun_sop_from_node(db, 1, "shared", "work")
    assert not events.has_active_task_lease(db, "shared")
    run = sop_store.get_task_sop_run(db, 1, "shared")
    assert run and run["node_states"]["work"]["status"] == "waiting"
    assert [item["action"] for item in run["transitions"]] == ["start"]


@pytest.mark.parametrize("finished", [False, True])
async def test_lost_sop_lease_cancels_engine_and_clears_running_in_stopped_stage(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch, finished: bool
) -> None:
    _start(db, {"id": "work", "kind": "agent"})
    started, cancelled = asyncio.Event(), asyncio.Event()
    monkeypatch.setattr(
        sop_dispatch, "task_lease_heartbeat", partial(events.task_lease_heartbeat, interval=0.01)
    )

    async def wait_for_cancel(*args: Any, **kwargs: Any) -> None:
        kwargs["register_cancel_hook"](cancelled.set)
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            assert kwargs["cancel_event"].is_set()

    monkeypatch.setattr(pipeline, "call_llm_chat_async", wait_for_cancel)
    await sop_dispatch.execute_sop_node(db, 1, "shared", "work")
    await asyncio.wait_for(started.wait(), timeout=5)
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET pipeline_stage='exec_stopped' WHERE group_id='shared'")
        conn.execute(
            "UPDATE bot_group_turns SET lease_until=0,finished=? WHERE group_id='shared'",
            (int(finished),),
        )
    await events.drain_background_tasks()
    assert cancelled.is_set()
    assert not events.has_active_task_lease(db, "shared")
    run = sop_store.get_task_sop_run(db, 1, "shared")
    assert run and run["status"] == "blocked"
    assert run["node_states"]["work"]["status"] == "failed"
    assert run["transitions"][-1]["action"] == "interrupted"
    with db.connect() as conn:
        row = conn.execute(
            "SELECT pipeline_stage FROM bot_groups WHERE group_id='shared'"
        ).fetchone()
        assert row["pipeline_stage"] == "exec_stopped"
