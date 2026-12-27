"""Task intake, settings/code-source/citation/archive entrypoints, and pipeline facade."""

from __future__ import annotations

import json
from typing import Any

from octop.infra.bot_groups.task_origin import TaskOrigin
from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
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
    _now,
    _task_row,
    _user_display_name,
)
from .events import _append_group_msg, task_event_hub
from .external_runner import run_external_agent_stage
from .isolation import (
    _assert_group_team_access,
    _parse_pipeline_roles,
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
    DRAFT_STAGES,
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
    roles = _resolve_pipeline_roles(db, caller_user_id, member_agent_ids, team_id=team)
    if role_engines:
        overrides = parse_role_engines_map(
            role_engines, allowed_agent_ids={r["agent_id"] for r in roles}, strict=True
        )
        roles = apply_task_engine_overrides(roles, overrides)
    planner, executor, checker = resolve_role_agents(roles)
    matched = match_initial_task_context(
        db,
        caller_user_id=caller_user_id,
        team_id=team,
        project_id=project_id,
        topic_text=f"{name} {goal} {input_content} {acceptance_criteria}",
        members=members,
        approver_user_id=approver,
    )
    need_info = len((goal + input_content).strip()) < 10 and len(requested_name) < 10
    bound_source_id = (code_source_id or "").strip() or None
    bound_branch = normalize_and_validate_branch(code_branch) if bound_source_id else ""
    bound_subdir = normalize_and_validate_subdirectory(code_subdirectory) if bound_source_id else ""
    bound_code_ctx: dict[str, Any] | None = None
    if bound_source_id:
        source_row = get_code_source_row(db, caller_user_id, bound_source_id, team_id=team)
        bound_code_ctx = build_initial_code_context(
            source_row,
            branch=bound_branch,
            subdirectory=bound_subdir,
            group_id=gid,
        )
        bound_branch = str(bound_code_ctx.get("branch") or "")
        bound_subdir = str(bound_code_ctx.get("subdirectory") or "")
        if project_id == "default" and str(source_row["project_id"] or "").strip():
            project_id = str(source_row["project_id"]).strip()

    frozen_plan = None
    if not need_info:
        frozen_plan = await preflight_roles_plan_async(
            db,
            roles=roles,
            team_id=team,
            owner_user_id=approver,
            runtime=runtime,
            check_eligibility=False,
        )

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
                json.dumps(
                    {
                        "goal": goal,
                        "criteria": acceptance_criteria,
                        "input_doc_name": input_doc_name,
                    },
                    ensure_ascii=False,
                ),
                input_content,
                ts,
                project_id,
                planner,
                executor,
                checker,
                "need_info" if need_info else "planning",
                team,
                json.dumps(roles, ensure_ascii=False),
                bound_source_id,
                bound_branch,
                bound_subdir,
                json.dumps(bound_code_ctx, ensure_ascii=False) if bound_code_ctx else None,
            ),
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
        else:
            lease = _prepare_pipeline(conn, db, _task_row(conn, db, gid))
    if lease is not None:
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
    bundle.update(
        build_revision_response(
            gid, running=lease is not None, stage="need_info" if need_info else "planning"
        )
    )
    return bundle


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

    with db.connect() as conn:
        preview_row = _task_row(conn, db, group_id, caller_user_id)
    task_team_id = _assert_group_team_access(db, caller_user_id, preview_row)
    allowed_owners = {
        int(preview_row["user_id"]),
        int(preview_row["creator_user_id"] or preview_row["user_id"]),
        int(preview_row["approver_user_id"] or preview_row["user_id"]),
    }
    if int(caller_user_id) not in allowed_owners:
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务发起人或最终确认人可修改任务设置与参与角色")

    resolved_roles: list[dict[str, Any]] | None = None
    if member_agent_ids is not None:
        cleaned_ids = [aid.strip() for aid in member_agent_ids if aid and aid.strip()]
        if not cleaned_ids:
            raise AiTeamInputError("至少需要保留 1 位 AI 成员参与任务")
        resolved_roles = _resolve_pipeline_roles(
            db, caller_user_id, cleaned_ids, team_id=task_team_id
        )

    with db.transaction() as conn:
        g_row = _task_row(conn, db, group_id, caller_user_id, lock=True)
        new_name = (name or "").strip() or str(g_row["name"])
        new_project = (project_id or "").strip() or str(g_row["project_id"] or "default")
        previous_roles = _parse_pipeline_roles(g_row)
        prev_overrides = {
            str(r["agent_id"]): r["task_engine"]
            for r in previous_roles
            if isinstance(r.get("task_engine"), dict)
        }

        if resolved_roles is not None or role_engines is not None:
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
            base_roles = resolved_roles if resolved_roles is not None else previous_roles
            if resolved_roles is not None:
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
                pipeline_roles = apply_task_engine_overrides(base_roles, overrides)
            else:
                pipeline_roles = base_roles
            roles_changed = [r["agent_id"] for r in pipeline_roles] != [
                r["agent_id"] for r in previous_roles
            ]
            engines_changed = [r.get("task_engine") for r in pipeline_roles] != [
                r.get("task_engine") for r in previous_roles
            ]
        else:
            pipeline_roles = previous_roles

        member_ids = [r["agent_id"] for r in pipeline_roles]
        first_role, last_role = pipeline_roles[0], pipeline_roles[-1]
        exec_role = next((r for r in pipeline_roles if r.get("role_slot") == "executor"), None) or (
            pipeline_roles[1] if len(pipeline_roles) >= 2 else first_role
        )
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

    with db.connect() as conn:
        task = _task_row(conn, db, group_id, caller_user_id)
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

    cleaned_sid = (code_source_id or "").strip()
    caller_name = _user_display_name(db, caller_user_id)
    ts = _now()
    if not cleaned_sid:
        with db.transaction() as conn:
            _task_row(conn, db, group_id, caller_user_id, lock=True)
            conn.execute(
                "UPDATE bot_groups SET code_source_id = NULL, code_branch = '', code_subdirectory = '', code_context_json = NULL WHERE group_id = ?",
                (group_id,),
            )
            _insert_group_message(
                conn,
                group_id,
                role="system",
                agent_id="ai-planner",
                slot=f"code:unbind:{ts}",
                text=f"{caller_name} 已解除本任务的代码项目关联。",
                created_at=ts,
            )
        task_event_hub.publish(group_id, "code_context_updated", {"group_id": group_id})
        return get_task_detail(db, caller_user_id, group_id, team_id=team_id)

    source_row = get_code_source_row(db, caller_user_id, cleaned_sid, team_id=team_id)
    norm_branch = normalize_and_validate_branch(code_branch)
    norm_sub = normalize_and_validate_subdirectory(code_subdirectory)
    ctx = build_initial_code_context(
        source_row, branch=norm_branch, subdirectory=norm_sub, group_id=group_id
    )
    final_branch, final_sub = str(ctx.get("branch") or ""), str(ctx.get("subdirectory") or "")
    with db.transaction() as conn:
        _task_row(conn, db, group_id, caller_user_id, lock=True)
        conn.execute(
            "UPDATE bot_groups SET code_source_id = ?, code_branch = ?, code_subdirectory = ?, code_context_json = ? WHERE group_id = ?",
            (cleaned_sid, final_branch, final_sub, json.dumps(ctx, ensure_ascii=False), group_id),
        )
        touch_code_source_used(conn, cleaned_sid)
        summary_parts = [f"「{ctx['name']}」"]
        if final_branch:
            summary_parts.append(f"分支 {final_branch}")
        if final_sub:
            summary_parts.append(f"子目录 {final_sub}")
        _insert_group_message(
            conn,
            group_id,
            role="system",
            agent_id="ai-planner",
            slot=f"code:bind:{ts}",
            text=f"{caller_name} 已关联代码项目：{' · '.join(summary_parts)}，后续起草与修订会自动参考该仓库上下文。",
            created_at=ts,
        )
    if str(ctx.get("source_type") or "") in {"local_dir", "server_dir"}:
        await refresh_task_code_snapshot_async(db, group_id)
    task_event_hub.publish(group_id, "code_context_updated", {"group_id": group_id})
    return get_task_detail(db, caller_user_id, group_id, team_id=team_id)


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
