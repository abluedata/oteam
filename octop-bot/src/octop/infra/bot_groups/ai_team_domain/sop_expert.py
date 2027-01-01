"""Run the current SOP expert using the same engine and workspace as a task role."""

from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.utils.ulid import new_ulid

from .common import AiTeamInputError
from .events import PipelineRunHandle, task_event_hub
from .isolation import list_available_roles, parse_pipeline_roles
from .pipeline_context import assemble_pipeline_run_context
from .pipeline_guards import ModelExecutionError, check_pipeline_lease
from .pipeline_launch import assert_group_unchanged_after_preflight, preflight_roles_plan_async
from .pipeline_stage import RoleStageRunner
from .sop_store import require_sop_task
from .task_workspace import (
    collect_workspace_outcome,
    lock_task_workspace_scope,
    persist_workspace_outcome,
    stat_deliverable_file,
    sync_workspace_deliverable_draft,
    task_workspace_lock,
)


def _expert_context(
    db: DatabasePool, group_id: str, user_id: int, node: dict[str, Any], state: dict[str, Any]
) -> tuple[dict[str, Any], str | None, dict[str, Any]]:
    with db.connect() as conn:
        group = require_sop_task(conn, user_id, group_id)
    owner = int(group["user_id"])
    team = group["user_group_id"]
    if team == f"user:{group['creator_user_id'] or owner}":
        team = None
    aid = str(state.get("agent_id", node.get("agent_id", ""))).strip()
    name = state.get("role") or node["name"]
    role: dict[str, Any] = {"agent_id": aid, "name": name}
    if aid:
        available = list_available_roles(db, user_id, team_id=team, exact_scope_owner_id=owner)
        expert = next((item for item in available if item["agent_id"] == aid), None)
        if expert is None:
            raise AiTeamInputError("该专家不在当前任务的可用范围内")
        role = {**expert, **role}
        for stored in parse_pipeline_roles(group):
            if stored["agent_id"] == aid and "task_engine" in stored:
                role["task_engine"] = stored["task_engine"]
                break

    return group, team, role


async def run_sop_expert(
    db: DatabasePool,
    *,
    group_id: str,
    user_id: int,
    node: dict[str, Any],
    state: dict[str, Any],
    context: str,
    runtime: Any | None = None,
    caller_user: Any | None = None,
    lease: tuple[str, str] | None = None,
    handle: PipelineRunHandle | None = None,
) -> str:
    group, team, role = await asyncio.to_thread(_expert_context, db, group_id, user_id, node, state)
    owner = int(group["user_id"])
    name = role["name"]
    plan = await preflight_roles_plan_async(
        db,
        roles=[role],
        team_id=team,
        owner_user_id=owner,
        runtime=runtime,
        check_eligibility=bool(role["agent_id"] and user_id != owner),
    )
    async with AsyncExitStack() as stack:
        if plan.has_external or group["code_source_id"]:
            await stack.enter_async_context(lock_task_workspace_scope(group))

        def verify_scope() -> None:
            with db.connect() as conn:
                current = require_sop_task(conn, user_id, group_id)
                assert_group_unchanged_after_preflight(db, group, current, plan)
                if lease:
                    check_pipeline_lease(conn, group_id, lease)

        await asyncio.to_thread(verify_scope)
        run = await assemble_pipeline_run_context(
            db, group_id, sop_input=context, has_external=plan.has_external, lease=lease
        )
        workspace = run.task_workspace
        if workspace:
            await stack.enter_async_context(task_workspace_lock(workspace))
        runner = RoleStageRunner(
            db=db,
            group_id=group_id,
            request_id=lease[0] if lease else new_ulid(),
            caller_user_id=user_id,
            runtime=runtime,
            caller_user=caller_user,
            plan=plan,
            task_ws=workspace,
            cancel_event=handle.cancel_event if handle else None,
            register_cancel_hook=handle.add_cancel_hook if handle else None,
        )
        before = await asyncio.to_thread(stat_deliverable_file, workspace) if workspace else None
        text, engine = await runner.ask(
            role,
            f"当前 SOP 节点「{node['name']}」，由「{name}」执行。\n{node['rule']}",
            run.prompt,
            node_key=node["id"],
            stream=True,
        )
        if workspace is None:
            return text
        await asyncio.to_thread(verify_scope)
        # The ACP runner supplies this acknowledgement when it has no text.
        if text.strip() == "已完成工作区执行。":
            if (
                workspace.mode == "documents"
                and await asyncio.to_thread(stat_deliverable_file, workspace) == before
            ):
                raise ModelExecutionError("专家未返回新的交付物")
            text = ""
        draft = await asyncio.to_thread(
            sync_workspace_deliverable_draft,
            workspace,
            stage_text=text,
            engine_kind=engine.kind,
            before_stat=before,
        )
        outcome = await collect_workspace_outcome(workspace, fallback_text=draft)
        if not outcome.deliverable_markdown and not draft.strip():
            raise ModelExecutionError("专家未返回新的交付物")
        await asyncio.to_thread(persist_workspace_outcome, db, group_id, outcome, lease=lease)
        task_event_hub.publish(group_id, "artifact_ready", outcome.to_metadata())
        return outcome.deliverable_markdown or draft
