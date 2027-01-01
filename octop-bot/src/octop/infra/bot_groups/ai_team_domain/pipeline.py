"""Task intake, settings/code-source/citation/archive entrypoints, and pipeline facade."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from octop.infra.bot_groups.task_origin import TaskOrigin
from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.transaction import RunPool
from octop.infra.utils.ulid import new_ulid

from .code_sources import (
    build_initial_code_context,
    get_code_source_row,
    normalize_and_validate_branch,
    normalize_and_validate_subdirectory,
    refresh_task_code_snapshot_async,
    touch_code_source_used,
)
from .common import (
    AiTeamInputError,
    _clean_title,
    _insert_group_message,
    _json_object,
    _now,
    _task_row,
    _user_display_name,
)
from .events import _append_group_msg, task_event_hub
from .external_runner import run_external_agent_stage
from .isolation import (
    _assert_group_team_access,
    _resolve_active_team_id,
    _resolve_pipeline_roles,
    list_demo_users,
)
from .llm import call_llm_chat_async
from .pipeline_context import (
    build_revision_response,
    load_updated_task_detail,
    match_initial_task_context,
    prepare_pipeline_run,
)
from .pipeline_controls import (
    pause_task_pipeline_async,
    resume_paused_task_async,
    retry_failed_task_async,
)
from .pipeline_execution import execute_pipeline_stages, launch_pipeline_task
from .pipeline_guards import (
    EXEC_STAGES,
    configure_pipeline_engine_getters,
    inspect_team_deliverable,
    resolve_role_agents,
)
from .pipeline_launch import preflight_roles_plan_async
from .pipeline_qa import (
    ask_task_question_async,
    post_task_message_async,
    reject_deliverable_version_async,
)
from .role_engine_store import apply_task_engine_overrides, parse_role_engines_map
from .sop_code_context import invalidate_sop_code_receipts
from .sop_dispatch import dispatch_sop
from .sop_runtime import init_task_sop_run
from .task_settings import update_task_settings
from .threads import get_citation_provenance

configure_pipeline_engine_getters(
    llm_getter=lambda: call_llm_chat_async,
    external_stage_getter=lambda: run_external_agent_stage,
)

# Intra-package & test compatibility bindings (collaboration.py and test suites)
_EXEC_STAGES = EXEC_STAGES
_prepare_pipeline = prepare_pipeline_run
_updated_task_detail = load_updated_task_detail
_launch_pipeline = launch_pipeline_task
_run_pipeline = execute_pipeline_stages
_inspect_team_deliverable = inspect_team_deliverable


async def create_task_and_run_pipeline_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    name: str = "",
    chat_source: TaskOrigin | None = None,
    project_id: str = "default",
    goal: str = "",
    input_doc_name: str = "任务输入资料.md",
    input_content: str = "",
    acceptance_criteria: str = "",
    approver_user_id: int | None = None,
    team_id: str | None = None,
    member_agent_ids: list[str] | None = None,
    role_engines: dict[str, Any] | None = None,
    code_source_id: str | None = None,
    code_branch: str = "",
    code_subdirectory: str = "",
    sop_template_id: str | None = None,
    sop_version_id: str | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    from .collaboration import _bind_requirement, _put_collaborator
    from .workspace import get_workspace_bundle

    ts = _now()
    gid = f"group_{new_ulid().lower()}"
    requested_name = name.strip()
    name = requested_name or _clean_title(goal.strip() or input_content)
    project_id = project_id.strip() or "default"
    team = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    members = list_demo_users(db, caller_user_id=caller_user_id, team_id=team)
    approver = approver_user_id if approver_user_id is not None else caller_user_id
    if not any(user["id"] == approver for user in members):
        raise OctopError(ErrorCode.FORBIDDEN, "验收人必须是同团队成员")
    has_sop = sop_template_id is not None or sop_version_id is not None
    roles = (
        []
        if has_sop
        else _resolve_pipeline_roles(db, caller_user_id, member_agent_ids, team_id=team)
    )
    if role_engines and not has_sop:
        overrides = parse_role_engines_map(
            role_engines, allowed_agent_ids={r["agent_id"] for r in roles}, strict=True
        )
        roles = apply_task_engine_overrides(roles, overrides)
    planner, executor, checker = ("", "", "") if has_sop else resolve_role_agents(roles)
    matched = match_initial_task_context(
        db,
        caller_user_id=caller_user_id,
        team_id=team,
        project_id=project_id,
        topic_text=f"{name} {goal} {input_content} {acceptance_criteria}",
        members=members,
        approver_user_id=approver,
    )
    need_info = (
        not has_sop and len((goal + input_content).strip()) < 10 and len(requested_name) < 10
    )
    stage = "awaiting_human" if has_sop else "need_info" if need_info else "planning"
    goal_doc = {"goal": goal, "criteria": acceptance_criteria, "input_doc_name": input_doc_name}
    bound_source_id = (code_source_id or "").strip() or None
    bound_branch = normalize_and_validate_branch(code_branch) if bound_source_id else ""
    bound_subdir = normalize_and_validate_subdirectory(code_subdirectory) if bound_source_id else ""
    bound_code_ctx: dict[str, Any] | None = None
    if bound_source_id:
        source_row = get_code_source_row(db, caller_user_id, bound_source_id, team_id=team)
        bound_code_ctx = build_initial_code_context(
            source_row, branch=bound_branch, subdirectory=bound_subdir, group_id=gid
        )
        bound_branch = str(bound_code_ctx.get("branch") or "")
        bound_subdir = str(bound_code_ctx.get("subdirectory") or "")
        if project_id == "default" and str(source_row["project_id"] or "").strip():
            project_id = str(source_row["project_id"]).strip()

    frozen_plan = None
    if not has_sop and not need_info:
        frozen_plan = await preflight_roles_plan_async(
            db,
            roles=roles,
            team_id=team,
            owner_user_id=approver,
            runtime=runtime,
            check_eligibility=False,
        )

    sop_run = None
    lease = None
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO bot_groups(
                group_id, user_id, creator_user_id, approver_user_id, name, admin_id, member_ids,
                reply_mode, goal, memory, created_at, project_id, planner_agent_id, executor_agent_id,
                checker_agent_id, pipeline_stage, group_kind, user_group_id, pipeline_roles_json,
                code_source_id, code_branch, code_subdirectory, code_context_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'admin_first', ?, ?, ?, ?, ?, ?, ?, ?, 'task', ?, ?, ?, ?, ?, ?)
            """,
            (
                gid,
                approver,
                caller_user_id,
                approver,
                name,
                planner,
                json.dumps([role["agent_id"] for role in roles]),
                json.dumps(goal_doc, ensure_ascii=False),
                input_content,
                ts,
                project_id,
                planner,
                executor,
                checker,
                stage,
                team,
                json.dumps(roles, ensure_ascii=False),
                bound_source_id,
                bound_branch,
                bound_subdir,
                json.dumps(bound_code_ctx, ensure_ascii=False) if bound_code_ctx else None,
            ),
        )
        if has_sop:
            sop_run = init_task_sop_run(
                db,
                group_id=gid,
                sop_id=sop_template_id or "",
                caller_user_id=caller_user_id,
                team_id=team,
                sop_version_id=sop_version_id,
                conn=conn,
            )
        if chat_source:
            chat_source.bind(conn, caller_user_id, gid, controlled=False)
        if bound_source_id:
            touch_code_source_used(conn, bound_source_id)
        for user in matched.collaborators:
            _put_collaborator(
                conn, gid, int(user["id"]), status="pending", focus=str(user["responsibility"])
            )
        if caller_user_id != approver:
            _put_collaborator(conn, gid, caller_user_id, status="confirmed")
        for req in matched.requirements:
            _bind_requirement(conn, gid, req)
        for message in matched.cited_messages:
            conn.execute(
                """
                INSERT INTO bot_group_citations(group_id, source_thread_id, source_msg_pk,
                    source_message_id, owner_user_id, owner_name, quote_excerpt, requirement_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    gid,
                    message["thread_id"],
                    message["msg_pk"],
                    message["citation_code"],
                    message["owner_user_id"],
                    message["owner_name"],
                    message["text"][:360],
                    message["requirement_id"],
                    ts,
                ),
            )
        if need_info:
            _insert_group_message(
                conn,
                gid,
                role="assistant",
                agent_id="ai-planner",
                slot="stage-1:planner",
                text="请补充任务目标与背景资料。需要交付什么成果？有哪些必须满足的验收条件？",
            )
        elif not has_sop:
            lease = _prepare_pipeline(conn, db, _task_row(conn, db, gid))
    running = lease is not None
    if sop_run is not None:
        sop_run = dispatch_sop(
            db, caller_user_id, sop_run, runtime=runtime, caller_user=caller_user
        )
        running = any(state["status"] == "running" for state in sop_run["node_states"].values())
        stage = "executing" if running else "awaiting_human"
    elif lease is not None:
        _launch_pipeline(
            db,
            gid,
            lease,
            caller_user_id=caller_user_id,
            runtime=runtime,
            caller_user=caller_user,
            frozen_plan=frozen_plan,
        )
    bundle = get_workspace_bundle(db, caller_user_id, group_id=gid, team_id=team)
    bundle.update(build_revision_response(gid, running=running, stage=stage))
    return bundle


async def bind_task_code_source_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    code_source_id: str | None = None,
    code_branch: str = "",
    code_subdirectory: str = "",
) -> dict[str, Any]:
    """Bind, adjust, or clear a task's linked code project (creator, approver, or collaborator)."""
    from .workspace import get_task_detail

    team_id, source_type = await asyncio.to_thread(
        _bind_task_code_source,
        RunPool(db),
        caller_user_id,
        group_id,
        (code_source_id or "").strip() or None,
        code_branch,
        code_subdirectory,
    )
    if source_type in {"local_dir", "server_dir"}:
        await refresh_task_code_snapshot_async(db, group_id)
    task_event_hub.publish(group_id, "code_context_updated", {"group_id": group_id})
    return await asyncio.to_thread(get_task_detail, db, caller_user_id, group_id, team_id=team_id)


def _bind_task_code_source(
    db: RunPool,
    caller_user_id: int,
    group_id: str,
    source_id: str | None,
    branch: str,
    subdir: str,
) -> tuple[str | None, str]:
    with db.transaction() as conn:
        task = _task_row(conn, db, group_id, caller_user_id, lock=True)
        team_id = _assert_group_team_access(db, caller_user_id, task)
        stage = str(task["pipeline_stage"] or "")
        if task["archived_at"] is not None or stage in EXEC_STAGES:
            raise AiTeamInputError("请先恢复归档或结束当前执行流程后再调整代码项目")
        if stage == "approved":
            raise AiTeamInputError("已完成任务不可再修改关联代码项目")
        allowed_users = {
            int(task["user_id"]),
            int(task["creator_user_id"] or task["user_id"]),
            int(task["approver_user_id"] or task["user_id"]),
        }
        collab_rows = conn.execute(
            "SELECT user_id FROM task_collaborators WHERE group_id = ?", (group_id,)
        ).fetchall()
        allowed_users.update(int(r["user_id"]) for r in collab_rows)
        if caller_user_id not in allowed_users:
            raise OctopError(ErrorCode.FORBIDDEN, "仅任务发起人、验收人或参与同事可关联代码项目")

        ctx: dict[str, Any] = {}
        if source_id:
            source = get_code_source_row(db, caller_user_id, source_id, team_id=team_id)
            ctx = build_initial_code_context(
                source,
                branch=normalize_and_validate_branch(branch),
                subdirectory=normalize_and_validate_subdirectory(subdir),
                group_id=group_id,
            )
        final_branch, final_sub = ctx.get("branch", ""), ctx.get("subdirectory", "")
        previous = _json_object(task["code_context_json"])
        if (
            task["code_source_id"] == source_id
            and (task["code_branch"] or "") == final_branch
            and (task["code_subdirectory"] or "") == final_sub
            and previous.get("location") == ctx.get("location")
            and (source_id or not previous)
            and conn.execute("SELECT 1 FROM task_sop_runs WHERE group_id=?", (group_id,)).fetchone()
        ):
            return team_id, ""

        invalidate_sop_code_receipts(conn, group_id, caller_user_id)
        conn.execute(
            """UPDATE bot_groups SET code_source_id=?, code_branch=?, code_subdirectory=?,
               code_context_json=? WHERE group_id=?""",
            (
                source_id,
                final_branch,
                final_sub,
                json.dumps(ctx, ensure_ascii=False) if ctx else None,
                group_id,
            ),
        )
        caller_name = _user_display_name(db, caller_user_id)
        ts = _now()
        text = f"{caller_name} 已解除本任务的代码项目关联。"
        if source_id:
            touch_code_source_used(conn, source_id)
            summary_parts = [f"「{ctx['name']}」"]
            if final_branch:
                summary_parts.append(f"分支 {final_branch}")
            if final_sub:
                summary_parts.append(f"子目录 {final_sub}")
            text = f"{caller_name} 已关联代码项目：{' · '.join(summary_parts)}，后续起草与修订会自动参考该仓库上下文。"
        _insert_group_message(
            conn,
            group_id,
            role="system",
            agent_id="ai-planner",
            slot=f"code:{'bind' if source_id else 'unbind'}:{ts}",
            text=text,
            created_at=ts,
        )
        return team_id, ctx.get("source_type", "")


def attach_citation_to_group(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    msg_pk: int,
) -> dict[str, Any]:
    """Attach a same-team public conversation message (#M-xxx) as a traceable citation on a task."""
    prov = get_citation_provenance(db, caller_user_id=caller_user_id, msg_pk=msg_pk)
    with db.connect() as conn:
        g_row = _task_row(conn, db, group_id, caller_user_id)
        task_team = _assert_group_team_access(db, caller_user_id, g_row)
        if prov["visibility"] != "public" or (
            prov["user_group_id"] and prov["user_group_id"] != task_team
        ):
            raise OctopError.localized(ErrorCode.FORBIDDEN)

    target_msg = next((m for m in prov["context_messages"] if m["is_target"]), None)
    excerpt = str(target_msg["text"] if target_msg else "")[:200]
    req = prov.get("requirement")
    req_id = req["req_id"] if req else None
    ts = _now()
    with db.transaction() as conn:
        _task_row(conn, db, group_id, caller_user_id, lock=True)
        conn.execute(
            """
            INSERT INTO bot_group_citations(
              group_id, source_thread_id, source_msg_pk, source_message_id,
              owner_user_id, owner_name, quote_excerpt, requirement_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(group_id, source_msg_pk) DO NOTHING
            """,
            (
                group_id,
                prov["thread_id"],
                msg_pk,
                prov["citation_code"],
                prov["owner_user_id"],
                prov["owner_name"],
                excerpt,
                req_id,
                ts,
            ),
        )
        if req is not None and req_id:
            conn.execute(
                """
                INSERT INTO group_requirement_bindings(group_id, req_id, bound_version, stale_alerted)
                VALUES (?, ?, ?, 0)
                ON CONFLICT(group_id, req_id) DO NOTHING
                """,
                (group_id, req_id, int(req["version"])),
            )
    caller_name = _user_display_name(db, caller_user_id)
    _append_group_msg(
        db,
        group_id=group_id,
        role="assistant",
        agent_id="ai-planner",
        slot=f"cite:{msg_pk}:{ts}",
        text=f"已关联 {caller_name} 引入的团队公开依据 {prov['citation_code']}（{prov['owner_name']}）：「{excerpt[:90]}」",
        created_at=ts,
    )
    return {
        "group_id": group_id,
        "msg_pk": msg_pk,
        "citation_code": prov["citation_code"],
        "requirement_id": req_id,
    }


def archive_task(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    archived: bool = True,
) -> dict[str, Any]:
    """Soft-archive or unarchive an ai-team task while preserving audit history and experiences."""
    archived_at = _now() if archived else None
    with db.transaction() as conn:
        task = _task_row(conn, db, group_id, caller_user_id, lock=True)
        _assert_group_team_access(db, caller_user_id, task)
        if caller_user_id != task["approver_user_id"]:
            raise OctopError(ErrorCode.FORBIDDEN, "仅任务验收人可归档或恢复归档任务")
        if archived and (
            task["pipeline_stage"] in EXEC_STAGES
            or conn.execute(
                "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ?",
                (group_id, _now()),
            ).fetchone()
        ):
            raise OctopError(ErrorCode.THREAD_TURN_ACTIVE, "请等待当前执行结束后再归档")
        conn.execute(
            "UPDATE bot_groups SET archived_at = ? WHERE group_id = ?", (archived_at, group_id)
        )
    task_event_hub.publish(
        group_id,
        "archived" if archived else "unarchived",
        {"archived_at": archived_at},
    )
    return {"group_id": group_id, "archived": archived, "archived_at": archived_at}


__all__ = [
    "archive_task",
    "ask_task_question_async",
    "attach_citation_to_group",
    "bind_task_code_source_async",
    "call_llm_chat_async",
    "create_task_and_run_pipeline_async",
    "pause_task_pipeline_async",
    "post_task_message_async",
    "reject_deliverable_version_async",
    "resume_paused_task_async",
    "retry_failed_task_async",
    "run_external_agent_stage",
    "update_task_settings",
]
