"""Task metadata, role assignments and per-task execution engine settings."""

from __future__ import annotations

import json
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.transaction import RunPool

from .common import AiTeamInputError, _insert_group_message, _now, _task_row, _user_display_name
from .events import task_event_hub
from .isolation import assert_group_team_access, parse_pipeline_roles, resolve_pipeline_roles
from .pipeline_guards import DRAFT_STAGES, EXEC_STAGES
from .role_engine_store import apply_task_engine_overrides, parse_role_engines_map


def resolve_task_assignees(
    db: DatabasePool, task: Any, caller_user_id: int, agent_ids: list[str] | None
) -> list[dict[str, Any]] | None:
    owner = int(task["user_id"])
    creator = task["creator_user_id"] or owner
    if caller_user_id not in (creator, task["approver_user_id"]):
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务发起人或验收人可修改任务设置与参与角色")
    if agent_ids is None:
        return None
    cleaned = [aid.strip() for aid in agent_ids if aid and aid.strip()]
    if not cleaned:
        raise AiTeamInputError("至少需要保留 1 位 AI 成员参与任务")
    team = task["user_group_id"]
    if team == f"user:{creator}":
        team = None
    # The assigning user must see the expert and the task owner must be able to run it.
    if caller_user_id != owner:
        resolve_pipeline_roles(db, caller_user_id, cleaned, team_id=team, personal_scope=not team)
    return resolve_pipeline_roles(db, owner, cleaned, team_id=team, personal_scope=not team)


def update_task_settings(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    name: str | None = None,
    project_id: str | None = None,
    member_agent_ids: list[str] | None = None,
    role_engines: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Update a deliverable task's metadata, custom role pipeline, and per-task role engines."""
    from .workspace import get_workspace_bundle

    caller_name = _user_display_name(db, caller_user_id)
    roles_changed = False
    engines_changed = False
    pipeline_roles: list[dict[str, Any]] = []

    scoped = RunPool(db)
    with scoped.transaction() as conn:
        g_row = _task_row(conn, scoped, group_id, caller_user_id, lock=True)
        task_team_id = assert_group_team_access(scoped, caller_user_id, g_row)
        resolved_roles = resolve_task_assignees(scoped, g_row, caller_user_id, member_agent_ids)
        new_name = (name or "").strip() or str(g_row["name"])
        new_project = (project_id or "").strip() or str(g_row["project_id"] or "default")

        if resolved_roles is not None or role_engines is not None:
            if conn.execute("SELECT 1 FROM task_sop_runs WHERE group_id=?", (group_id,)).fetchone():
                raise AiTeamInputError("请在 SOP 画布中调整各节点专家")
            stage = str(g_row["pipeline_stage"] or "")
            if g_row["archived_at"] is not None:
                raise AiTeamInputError("已归档任务请先恢复归档后再调整 AI 分工")
            if stage == "approved":
                raise AiTeamInputError("已完成任务不可再修改 AI 分工")
            if stage in EXEC_STAGES:
                raise AiTeamInputError("请先结束当前执行流程后再调整 AI 分工")
            has_active_lease = (
                conn.execute(
                    "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ?",
                    (group_id, _now()),
                ).fetchone()
                is not None
            )
            if stage in DRAFT_STAGES or has_active_lease:
                raise AiTeamInputError("AI 正在执行中，请先暂停任务后再调整 AI 分工")
            previous_roles = parse_pipeline_roles(g_row)
            base_roles = resolved_roles if resolved_roles is not None else previous_roles
            if resolved_roles is not None:
                prev_overrides = {
                    str(r["agent_id"]): r["task_engine"]
                    for r in previous_roles
                    if isinstance(r.get("task_engine"), dict)
                }
                base_roles = [
                    {**r, "task_engine": prev_overrides[r["agent_id"]]}
                    if r["agent_id"] in prev_overrides
                    else dict(r)
                    for r in base_roles
                ]
            if role_engines is not None:
                overrides = parse_role_engines_map(
                    role_engines,
                    allowed_agent_ids={r["agent_id"] for r in base_roles},
                    strict=True,
                )
                if resolved_roles is None and overrides:
                    resolve_task_assignees(scoped, g_row, caller_user_id, list(overrides))
                pipeline_roles = apply_task_engine_overrides(base_roles, overrides)
            else:
                pipeline_roles = base_roles
            roles_changed = [r["agent_id"] for r in pipeline_roles] != [
                r["agent_id"] for r in previous_roles
            ]
            engines_changed = [r.get("task_engine") for r in pipeline_roles] != [
                r.get("task_engine") for r in previous_roles
            ]
            member_ids = [r["agent_id"] for r in pipeline_roles]
            first_role, last_role = pipeline_roles[0], pipeline_roles[-1]
            exec_role = next(
                (r for r in pipeline_roles if r.get("role_slot") == "executor"), None
            ) or (pipeline_roles[1] if len(pipeline_roles) >= 2 else first_role)
            conn.execute(
                "UPDATE bot_groups SET name = ?, project_id = ?, admin_id = ?, member_ids = ?, "
                "planner_agent_id = ?, executor_agent_id = ?, checker_agent_id = ?, pipeline_roles_json = ? "
                "WHERE group_id = ?",
                (
                    new_name,
                    new_project,
                    first_role["agent_id"],
                    json.dumps(member_ids, ensure_ascii=False),
                    first_role["agent_id"],
                    exec_role["agent_id"],
                    last_role["agent_id"],
                    json.dumps(pipeline_roles, ensure_ascii=False),
                    group_id,
                ),
            )
        else:
            conn.execute(
                "UPDATE bot_groups SET name=?,project_id=? WHERE group_id=?",
                (new_name, new_project, group_id),
            )
        if roles_changed:
            role_chain = " → ".join(str(r["name"]) for r in pipeline_roles)
            _insert_group_message(
                conn,
                group_id,
                role="system",
                agent_id="ai-planner",
                slot=f"system:roles:{_now()}",
                text=f"{caller_name} 调整了本任务的 AI 分工：{role_chain}",
            )

    if member_agent_ids is not None or engines_changed:
        task_event_hub.publish(group_id, "roles_updated", {"pipeline_roles": pipeline_roles})
    return get_workspace_bundle(db, caller_user_id, group_id=group_id, team_id=task_team_id)
