"""3-stage planning/executing/checking pipeline state machine and lifecycle controls."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
from collections.abc import Callable
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .common import AiTeamInputError, _insert_group_message, _now, _task_row, _user_display_name
from .deliverables import create_deliverable_version
from .events import (
    PipelineRunHandle,
    cancel_running_pipeline,
    register_pipeline_run,
    release_task_lease,
    spawn_ai_team_task,
    task_event_hub,
    task_lease_heartbeat,
)
from .external_runner import StageKind
from .isolation import (
    _assert_group_team_access,
    _parse_pipeline_roles,
    _refresh_pipeline_roles,
)
from .pipeline_context import (
    assemble_pipeline_run_context,
    latest_pipeline_input,
    load_updated_task_detail,
    prepare_pipeline_run,
)
from .pipeline_guards import (
    DRAFT_STAGES,
    EXTERNAL_POLICY_BLOCKED_MESSAGE,
    EXTERNAL_POLICY_BLOCKED_SENTINEL,
    ExpiredPipelineLeaseError,
    ModelExecutionError,
    apply_pipeline_stage,
    check_pipeline_lease,
    current_external_stage_runner,
    current_llm_chat_runner,
    extract_planner_requests,
    inspect_team_deliverable,
    parse_check_result,
    resolve_external_engine,
)
from .task_workspace import (
    TaskWorkspace,
    collect_workspace_outcome,
    persist_workspace_outcome,
    task_workspace_lock,
)

logger = logging.getLogger(__name__)


def launch_pipeline_task(
    db: DatabasePool,
    group_id: str,
    lease: tuple[str, str],
    *,
    caller_user_id: int,
    runtime: Any | None,
    caller_user: Any | None,
    note: str = "",
    reviewer_id: int | None = None,
) -> None:
    """Spawn and register an asynchronous 3-stage drafting/revision pipeline run."""
    task_event_hub.publish(group_id, "stage_changed", {"pipeline_stage": "planning"})
    cancel_event = threading.Event()
    handle_box: list[PipelineRunHandle] = []

    def _register_cancel_hook(hook: Callable[[], None]) -> Callable[[], None]:
        if handle_box:
            return handle_box[0].add_cancel_hook(hook)
        if cancel_event.is_set():
            hook()
        return lambda: None

    task = spawn_ai_team_task(
        execute_pipeline_stages(
            db,
            group_id,
            lease,
            caller_user_id=caller_user_id,
            runtime=runtime,
            caller_user=caller_user,
            note=note,
            reviewer_id=reviewer_id,
            cancel_event=cancel_event,
            register_cancel_hook=_register_cancel_hook,
        )
    )
    handle_box.append(register_pipeline_run(db, group_id, lease[0], lease[1], task, cancel_event))


async def execute_pipeline_stages(
    db: DatabasePool,
    gid: str,
    lease: tuple[str, str],
    *,
    caller_user_id: int,
    runtime: Any | None,
    caller_user: Any | None,
    note: str,
    reviewer_id: int | None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
) -> None:
    """Execute planning, drafting, programmatic & checker QA, self-fix, and version persistence."""

    def _is_paused() -> bool:
        return cancel_event is not None and cancel_event.is_set()

    def _ensure_not_paused() -> None:
        if _is_paused():
            raise ExpiredPipelineLeaseError

    external_runner, external_model, external_thought_level = resolve_external_engine(db)
    task_ws: TaskWorkspace | None = None

    async def ask(
        role: dict[str, Any],
        instruction: str,
        prompt: str,
        *,
        stream: bool = False,
        stage: StageKind = "executing",
    ) -> str:
        _ensure_not_paused()

        def on_delta(piece: str) -> None:
            if _is_paused():
                return
            task_event_hub.publish(
                gid,
                "draft_delta",
                {"agent_id": role["agent_id"], "role_name": role["name"], "delta": piece},
            )

        def on_event(event_type: str, payload: dict[str, Any]) -> None:
            if _is_paused():
                return
            task_event_hub.publish(
                gid,
                event_type,
                {"agent_id": role["agent_id"], "role_name": role["name"], **payload},
            )

        system = "\n\n".join(filter(None, [str(role.get("system_prompt") or ""), instruction]))
        if external_runner is not None:
            if external_runner == EXTERNAL_POLICY_BLOCKED_SENTINEL:
                raise ModelExecutionError(
                    EXTERNAL_POLICY_BLOCKED_MESSAGE,
                    error_code="external_policy_blocked",
                )
            assert task_ws is not None
            stage_prompt = f"{system}\n\n{prompt}" if system else prompt
            ext_runner = current_external_stage_runner()
            ext_result = await ext_runner(
                runner=external_runner,
                stage=stage,
                cwd=task_ws.work_dir,
                prompt=stage_prompt,
                model=external_model,
                thought_level=external_thought_level,
                on_delta=on_delta if stream else None,
                on_event=on_event,
                cancel_event=cancel_event,
                register_cancel_hook=register_cancel_hook,
            )
            _ensure_not_paused()
            if not ext_result.ok or not ext_result.text:
                raise ModelExecutionError(
                    ext_result.error_message or "外部智能体执行失败，请检查状态后重试",
                    error_code=ext_result.error_code or "external_execution_failed",
                )
            return ext_result.text

        llm_runner = current_llm_chat_runner()
        result = await llm_runner(
            db,
            [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
            runtime=runtime,
            caller_user=caller_user,
            caller_user_id=caller_user_id,
            group_id=gid,
            agent_id=role["agent_id"],
            preferred_model=role.get("default_model") or None,
            max_tokens=2800 if stream else 1200,
            on_delta=on_delta if stream else None,
            cancel_event=cancel_event,
            register_cancel_hook=register_cancel_hook,
        )
        _ensure_not_paused()
        if not result.text:
            raise ModelExecutionError(result.error or "模型返回内容为空，请重试")
        return result.text

    def set_stage(stage: str) -> None:
        _ensure_not_paused()
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            check_pipeline_lease(conn, gid, lease)
            apply_pipeline_stage(conn, gid, stage)
        task_event_hub.publish(gid, "stage_changed", {"pipeline_stage": stage})

    def post(role: dict[str, Any], slot: str, text: str) -> None:
        if not text:
            return
        _ensure_not_paused()
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            check_pipeline_lease(conn, gid, lease)
            _insert_group_message(
                conn,
                gid,
                role="assistant",
                agent_id=role["agent_id"],
                slot=slot,
                text=text,
                request_id=lease[0],
            )
        task_event_hub.publish(
            gid, "message_appended", {"slot": slot, "agent_id": role["agent_id"]}
        )

    cancelled = False
    try:
        async with task_lease_heartbeat(db, gid, lease):
            run_ctx = await assemble_pipeline_run_context(
                db,
                gid,
                note=note,
                external_runner=external_runner,
            )
            group = run_ctx.group
            input_doc = run_ctx.input_doc
            citations = run_ctx.citations
            experiences = run_ctx.experiences
            members = run_ctx.members
            prompt = run_ctx.prompt
            task_ws = run_ctx.task_workspace

            roles = _refresh_pipeline_roles(
                db,
                caller_user_id,
                _parse_pipeline_roles(group),
                team_id=group["user_group_id"],
            )
            planner, checker = roles[0], roles[-1]
            executors = [role for role in roles if role["role_slot"] == "executor"] or [roles[0]]

            async with contextlib.AsyncExitStack() as stack:
                if task_ws is not None:
                    await stack.enter_async_context(task_workspace_lock(task_ws))
                plan = ""
                if planner["role_slot"] == "planner":
                    plan = await ask(
                        planner,
                        "你是规划 AI。输出交付大纲与验收要点。若必须找同事确认，可附 "
                        '<human_requests>[{"target_user_id":1,"question":"…","context":"…","options":["…"]}]</human_requests>，'
                        "成员编号从团队职责中选择，问题不应阻止初稿继续。",
                        prompt,
                        stage="planning",
                    )
                    plan = extract_planner_requests(db, gid, group, plan, members, lease)
                    post(planner, "stage-1:planner", plan)

                set_stage("executing")
                draft = plan
                for idx, executor in enumerate(executors):
                    draft = await ask(
                        executor,
                        "输出完整 Markdown 交付物。遵循项目要求和验收标准，标注引用编号，保留并融合前序有效内容。",
                        f"{prompt}\n\n前序方案：\n{draft}",
                        stream=True,
                        stage="executing",
                    )
                    post(
                        executor,
                        f"stage-{idx + 2}:executor",
                        f"{executor['name']}已完成交付物正文。",
                    )

                summary = fixed_gap = attention = ""
                auto_issues = inspect_team_deliverable(draft, plan)
                if checker["role_slot"] == "checker":
                    set_stage("checking")
                    auto_note = (
                        "\n\n程序自动体检发现以下硬性问题（必须要求补齐）：\n"
                        + "\n".join(f"- {item}" for item in auto_issues)
                        if auto_issues
                        else ""
                    )
                    checked = await ask(
                        checker,
                        '核对交付物，输出 JSON：{"verdict":"passed 或 needs_fix","fixed_gap":"待补齐项","attention":"请人工重点核对项"}。',
                        f"{prompt}{auto_note}\n\n交付物：\n{draft}",
                        stage="checking",
                    )
                    summary, fixed_gap, attention = parse_check_result(checked)
                    if auto_issues:
                        auto_gap = "；".join(auto_issues)
                        if not fixed_gap:
                            fixed_gap = auto_gap
                            summary = f"自动体检发现问题：{auto_gap}"[:200]
                        elif not any(item in fixed_gap for item in auto_issues):
                            fixed_gap = f"{fixed_gap}；{auto_gap}"
                    if fixed_gap:
                        draft = await ask(
                            executors[-1],
                            "按检查意见补齐遗漏，保留已有有效内容，输出完整 Markdown。",
                            f"{prompt}\n检查指出的遗漏：{fixed_gap}\n\n当前交付物：\n{draft}",
                            stream=True,
                            stage="executing",
                        )
                        remaining = inspect_team_deliverable(draft, plan)
                        if remaining:
                            rem_text = f"自动体检仍有待人工核对项：{'；'.join(remaining)}"
                            attention = f"{attention}；{rem_text}" if attention else rem_text
                    post(checker, "stage-3:checker", summary)
                elif auto_issues:
                    fixed_gap = "；".join(auto_issues)
                    summary = f"自动体检发现问题并已触发补齐：{fixed_gap}"[:200]
                    draft = await ask(
                        executors[-1],
                        "按自动体检意见补齐遗漏，保留已有有效内容，输出完整 Markdown。",
                        f"{prompt}\n自动体检指出的问题：{fixed_gap}\n\n当前交付物：\n{draft}",
                        stream=True,
                        stage="executing",
                    )
                    remaining = inspect_team_deliverable(draft, plan)
                    if remaining:
                        attention = f"自动体检仍有待人工核对项：{'；'.join(remaining)}"

                if task_ws is not None:
                    outcome = await collect_workspace_outcome(task_ws, fallback_text=draft)
                    persist_workspace_outcome(db, gid, outcome)
                    task_event_hub.publish(gid, "artifact_ready", outcome.to_metadata())
                    draft = outcome.deliverable_markdown or draft

            create_deliverable_version(
                db,
                group_id=gid,
                title=str(group["name"]),
                content_md=draft,
                author_agent_id=executors[-1]["agent_id"],
                author_label=executors[-1]["name"],
                checker_agent_id=checker["agent_id"],
                checker_verdict="self_fixed" if fixed_gap else "passed",
                checker_summary=summary,
                check_fixed=f"已自动补齐：{fixed_gap}"
                if fixed_gap
                else "已核对核心流程与团队要求一致",
                check_attention=attention,
                citations=citations,
                experiences=experiences,
                input_doc_name=input_doc,
                lease=lease,
                reviewer_id=reviewer_id,
                reviewer_comment=note,
            )
    except ExpiredPipelineLeaseError:
        return
    except asyncio.CancelledError:
        cancelled = True
        if not _is_paused():
            with db.transaction() as conn:
                conn.execute(
                    "UPDATE bot_group_turns SET lease_until = 0 WHERE group_id = ? AND request_id = ? "
                    "AND lease_token = ? AND finished = 0",
                    (gid, *lease),
                )
        raise
    except Exception as exc:
        if _is_paused():
            return
        error = str(exc) if isinstance(exc, ModelExecutionError) else "任务生成失败，请稍后重试"
        error_code = exc.error_code if isinstance(exc, ModelExecutionError) else ""
        if not isinstance(exc, ModelExecutionError):
            logger.exception("AI team pipeline failed for %s", gid)
        with db.transaction() as conn:
            changed = conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'error', error_message = ? WHERE group_id = ? "
                "AND EXISTS (SELECT 1 FROM bot_group_turns WHERE group_id = ? AND request_id = ? "
                "AND lease_token = ? AND finished = 0 AND lease_until > ?)",
                (error, gid, gid, *lease, _now()),
            ).rowcount
            if changed:
                _insert_group_message(
                    conn,
                    gid,
                    role="system",
                    agent_id="ai-planner",
                    slot="system:llm_error",
                    text=error,
                    request_id=lease[0],
                )
        if changed:
            task_event_hub.publish(
                gid,
                "error",
                {
                    "pipeline_stage": "error",
                    "error_message": error,
                    "error_code": error_code,
                },
            )
    finally:
        if not cancelled and not _is_paused():
            release_task_lease(db, gid, *lease)


async def pause_task_pipeline_async(
    db: DatabasePool,
    group_id: str,
    *,
    caller_user_id: int,
) -> dict[str, Any]:
    """Pause an active drafting/revision pipeline and release its execution lease."""
    caller_name = _user_display_name(db, caller_user_id)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        if group["archived_at"] is not None:
            raise AiTeamInputError("已归档任务无法暂停")
        if str(group["pipeline_stage"]) not in DRAFT_STAGES:
            raise AiTeamInputError("当前任务未在运行中，无需暂停")
        conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
            "WHERE group_id = ? AND finished = 0 AND request_id LIKE 'ai-team:%'",
            (group_id,),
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
    """Resume a paused task pipeline using its latest task/revision context."""
    caller_name = _user_display_name(db, caller_user_id)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        if group["archived_at"] is not None:
            raise AiTeamInputError("已归档任务请先恢复归档")
        if str(group["pipeline_stage"]) != "paused":
            raise AiTeamInputError("仅已暂停的任务可以继续")
        if group["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")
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
    """Retry a failed task pipeline using its latest recorded note and reviewer context."""
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        if caller_user_id not in (group["creator_user_id"], group["approver_user_id"]):
            raise OctopError(ErrorCode.FORBIDDEN, "仅创建人或验收人可以重试任务")
        if group["pipeline_stage"] != "error":
            raise AiTeamInputError("仅失败任务可以重试")
        if group["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")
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
    )
    return load_updated_task_detail(db, group_id, caller_user_id, running=True)


__all__ = [
    "execute_pipeline_stages",
    "launch_pipeline_task",
    "pause_task_pipeline_async",
    "resume_paused_task_async",
    "retry_failed_task_async",
]
