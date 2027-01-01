"""Lifecycle controls (pause, resume, retry) for AI Team pipelines with preflight & TOCTOU checks."""

from __future__ import annotations

from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .common import AiTeamInputError, _insert_group_message, _task_row, _user_display_name
from .events import cancel_running_pipeline, task_event_hub
from .isolation import assert_group_team_access
from .pipeline_context import (
    latest_pipeline_input,
    load_updated_task_detail,
    prepare_pipeline_run,
)
from .pipeline_execution import launch_pipeline_task
from .pipeline_guards import DRAFT_STAGES, apply_pipeline_stage, assert_standard_pipeline
from .pipeline_launch import assert_group_unchanged_after_preflight, preflight_task_group_async


async def pause_task_pipeline_async(
    db: DatabasePool,
    group_id: str,
    *,
    caller_user_id: int,
) -> dict[str, Any]:
    """Pause an active drafting/revision pipeline and release its execution lease."""
    caller_name = _user_display_name(db, caller_user_id)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        assert_group_team_access(db, caller_user_id, group)
        assert_standard_pipeline(conn, group_id)
        if group["archived_at"] is not None:
            raise AiTeamInputError("已归档任务无法暂停")
        if str(group["pipeline_stage"]) not in DRAFT_STAGES:
            raise AiTeamInputError("当前任务未在运行中，无需暂停")
        conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
            "WHERE group_id = ? AND finished = 0 AND request_id LIKE ?",
            (group_id, "ai-team:%"),
        )
        apply_pipeline_stage(conn, group_id, "paused")
        _insert_group_message(
            conn,
            group_id,
            role="system",
            agent_id="ai-planner",
            slot="system:paused",
            text=f"{caller_name} 暂停了任务",
        )
    cancel_running_pipeline(db, group_id)
    task_event_hub.publish(
        group_id, "stage_changed", {"pipeline_stage": "paused", "paused_by": caller_name}
    )
    task_event_hub.publish(
        group_id, "message_appended", {"slot": "system:paused", "agent_id": "ai-planner"}
    )
    return load_updated_task_detail(db, group_id, caller_user_id, running=False, stage="paused")


async def resume_paused_task_async(
    db: DatabasePool,
    group_id: str,
    *,
    caller_user_id: int,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Preflight role engines, then resume a paused task pipeline."""
    caller_name = _user_display_name(db, caller_user_id)
    with db.connect() as conn:
        snap = _task_row(conn, db, group_id, caller_user_id)
        assert_group_team_access(db, caller_user_id, snap)
        if snap["archived_at"] is not None:
            raise AiTeamInputError("已归档任务请先恢复归档")
        if str(snap["pipeline_stage"]) != "paused":
            raise AiTeamInputError("仅已暂停的任务可以继续")
        if snap["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")

    plan = await preflight_task_group_async(db, snap, runtime=runtime)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        assert_group_team_access(db, caller_user_id, group)
        assert_group_unchanged_after_preflight(db, snap, group, plan)
        note, reviewer = latest_pipeline_input(conn, group_id)
        lease = prepare_pipeline_run(conn, db, group, note=note, reviewer_id=reviewer)
        _insert_group_message(
            conn,
            group_id,
            role="system",
            agent_id="ai-planner",
            slot="system:resumed",
            text=f"{caller_name} 继续了任务",
        )
    task_event_hub.publish(
        group_id, "message_appended", {"slot": "system:resumed", "agent_id": "ai-planner"}
    )
    launch_pipeline_task(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=note,
        reviewer_id=reviewer,
        frozen_plan=plan,
    )
    return load_updated_task_detail(db, group_id, caller_user_id, running=True)


async def retry_failed_task_async(
    db: DatabasePool,
    group_id: str,
    *,
    caller_user_id: int,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Preflight role engines, then retry a failed task pipeline."""
    with db.connect() as conn:
        snap = _task_row(conn, db, group_id, caller_user_id)
        assert_group_team_access(db, caller_user_id, snap)
        if caller_user_id not in (snap["creator_user_id"], snap["approver_user_id"]):
            raise OctopError(ErrorCode.FORBIDDEN, "仅创建人或验收人可以重试任务")
        if snap["pipeline_stage"] != "error":
            raise AiTeamInputError("仅失败任务可以重试")
        if snap["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")

    plan = await preflight_task_group_async(db, snap, runtime=runtime)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        assert_group_team_access(db, caller_user_id, group)
        assert_group_unchanged_after_preflight(db, snap, group, plan)
        note, reviewer = latest_pipeline_input(conn, group_id)
        lease = prepare_pipeline_run(conn, db, group, note=note, reviewer_id=reviewer)
    launch_pipeline_task(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=note,
        reviewer_id=reviewer,
        frozen_plan=plan,
    )
    return load_updated_task_detail(db, group_id, caller_user_id, running=True)


__all__ = [
    "pause_task_pipeline_async",
    "resume_paused_task_async",
    "retry_failed_task_async",
]
