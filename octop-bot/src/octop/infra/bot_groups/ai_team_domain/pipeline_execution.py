"""3-stage planning/executing/checking pipeline state machine and lifecycle controls."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
from collections.abc import Callable
from typing import Any

from octop.infra.db.pool import DatabasePool

from .common import _insert_group_message, _now, _task_row
from .deliverables import create_deliverable_version
from .events import (
    PipelineRunHandle,
    await_previous_pipeline_exit,
    mark_pipeline_run_exited,
    register_pipeline_run,
    release_task_lease,
    spawn_ai_team_task,
    task_event_hub,
    task_lease_heartbeat,
)
from .external_runner import StageKind
from .pipeline_context import assemble_pipeline_run_context
from .pipeline_guards import (
    ExpiredPipelineLeaseError,
    ModelExecutionError,
    apply_pipeline_stage,
    check_pipeline_lease,
    current_external_stage_runner,
    current_llm_chat_runner,
    extract_planner_requests,
    inspect_team_deliverable,
    parse_check_result,
)
from .pipeline_launch import (
    FrozenPipelinePlan,
    ResolvedRoleEngine,
    build_node_workspace_prompt,
    preflight_task_group_async,
)
from .task_workspace import (
    TaskWorkspace,
    collect_workspace_outcome,
    lock_task_workspace_scope,
    persist_workspace_outcome,
    stat_deliverable_file,
    sync_workspace_deliverable_draft,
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
    frozen_plan: FrozenPipelinePlan | None = None,
) -> None:
    """Spawn and register an asynchronous drafting/revision pipeline run."""
    task_event_hub.publish(
        group_id, "stage_changed", {"pipeline_stage": "planning", "request_id": lease[0]}
    )
    cancel_event = threading.Event()
    handle_box: list[PipelineRunHandle] = []

    def _register_cancel_hook(hook: Callable[[], None]) -> Callable[[], None]:
        if handle_box:
            return handle_box[0].add_cancel_hook(hook)
        if cancel_event.is_set():
            hook()
        return lambda: None

    def _cancel_local() -> None:
        if handle_box:
            handle_box[0].cancel()
        else:
            cancel_event.set()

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
            frozen_plan=frozen_plan,
            cancel_event=cancel_event,
            register_cancel_hook=_register_cancel_hook,
            on_lease_lost=_cancel_local,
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
    frozen_plan: FrozenPipelinePlan | None = None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
    on_lease_lost: Callable[[], None] | None = None,
) -> None:
    """Execute planning, drafting, programmatic & checker QA, self-fix, and version persistence."""

    def _is_paused() -> bool:
        return cancel_event is not None and cancel_event.is_set()

    def _ensure_not_paused() -> None:
        if _is_paused():
            raise ExpiredPipelineLeaseError

    def _lose_lease() -> None:
        if on_lease_lost is not None:
            on_lease_lost()
        elif cancel_event is not None:
            cancel_event.set()

    task_ws: TaskWorkspace | None = None
    active_plan: FrozenPipelinePlan | None = frozen_plan

    async def ask(
        role: dict[str, Any],
        instruction: str,
        user_prompt: str,
        *,
        node_key: str,
        stream: bool = False,
        stage: StageKind = "executing",
    ) -> tuple[str, ResolvedRoleEngine]:
        _ensure_not_paused()
        assert active_plan is not None
        eng = active_plan.engine_for(role)
        ws_note = build_node_workspace_prompt(task_ws, stage=stage, engine_kind=eng.kind)
        full_user_prompt = f"{ws_note}\n\n{user_prompt}"

        def on_delta(piece: str) -> None:
            if _is_paused():
                return
            task_event_hub.publish(
                gid,
                "draft_delta",
                {
                    "request_id": lease[0],
                    "node_key": node_key,
                    "stage": stage,
                    "agent_id": role["agent_id"],
                    "role_name": role["name"],
                    "engine_label": eng.engine_label,
                    "delta": piece,
                },
            )

        def on_event(event_type: str, payload: dict[str, Any]) -> None:
            if _is_paused():
                return
            task_event_hub.publish(
                gid,
                event_type,
                {
                    "request_id": lease[0],
                    "node_key": node_key,
                    "agent_id": role["agent_id"],
                    "role_name": role["name"],
                    "engine_label": eng.engine_label,
                    **payload,
                },
            )

        system = "\n\n".join(filter(None, [str(role.get("system_prompt") or ""), instruction]))
        if eng.kind == "external":
            assert task_ws is not None
            stage_prompt = f"{system}\n\n{full_user_prompt}" if system else full_user_prompt
            ext_runner = current_external_stage_runner()
            ext_result = await ext_runner(
                runner=eng.runner,
                stage=stage,
                cwd=task_ws.work_dir,
                prompt=stage_prompt,
                model=eng.model,
                thought_level=eng.thought_level,
                strict_options=eng.explicit_options,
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
            return ext_result.text, eng

        on_event(
            "engine_started",
            {
                "runner": "",
                "engine_kind": "model",
                "engine_label": eng.engine_label,
                "model": eng.model,
                "stage": stage,
            },
        )
        llm_runner = current_llm_chat_runner()
        result = await llm_runner(
            db,
            [{"role": "system", "content": system}, {"role": "user", "content": full_user_prompt}],
            runtime=runtime,
            caller_user=caller_user,
            caller_user_id=caller_user_id,
            group_id=gid,
            agent_id=role["agent_id"],
            preferred_model=eng.model or None,
            pinned_provider=eng.provider_name or None,
            bypass_gateway=eng.bypass_gateway,
            max_tokens=2800 if stream else 1200,
            on_delta=on_delta if stream else None,
            cancel_event=cancel_event,
            register_cancel_hook=register_cancel_hook,
        )
        _ensure_not_paused()
        if not result.text:
            raise ModelExecutionError(result.error or "模型返回内容为空，请重试")
        return result.text, eng

    def set_stage(stage: str) -> None:
        _ensure_not_paused()
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            check_pipeline_lease(conn, gid, lease)
            apply_pipeline_stage(conn, gid, stage)
        task_event_hub.publish(
            gid, "stage_changed", {"pipeline_stage": stage, "request_id": lease[0]}
        )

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
            gid,
            "message_appended",
            {"slot": slot, "agent_id": role["agent_id"], "request_id": lease[0]},
        )

    cancelled = False
    try:
        await await_previous_pipeline_exit(db, gid, exclude_request_id=lease[0])
        _ensure_not_paused()
        async with task_lease_heartbeat(db, gid, lease, on_lease_lost=_lose_lease):
            with db.connect() as conn:
                initial_group = _task_row(conn, db, gid)
            if active_plan is None:
                active_plan = await preflight_task_group_async(
                    db,
                    initial_group,
                    runtime=runtime,
                    skip_live_probe=True,
                    check_eligibility=False,
                    raise_model_exec_error=True,
                )

            async with contextlib.AsyncExitStack() as stack:
                await stack.enter_async_context(lock_task_workspace_scope(initial_group))
                run_ctx = await assemble_pipeline_run_context(
                    db,
                    gid,
                    note=note,
                    has_external=active_plan.has_external,
                    lease=lease,
                )
                group = run_ctx.group
                prompt = run_ctx.prompt
                task_ws = run_ctx.task_workspace
                if task_ws is not None:
                    await stack.enter_async_context(task_workspace_lock(task_ws))

                roles = list(active_plan.roles)
                planner, checker = roles[0], roles[-1]
                executors = [r for r in roles if r["role_slot"] == "executor"] or [roles[0]]

                plan = ""
                if planner["role_slot"] == "planner":
                    plan, _ = await ask(
                        planner,
                        "你是规划 AI。输出交付大纲与验收要点。若必须找同事确认，可附 "
                        '<human_requests>[{"target_user_id":1,"question":"…","context":"…","options":["…"]}]</human_requests>，'
                        "成员编号从团队职责中选择，问题不应阻止初稿继续。",
                        prompt,
                        node_key="plan-0",
                        stage="planning",
                    )
                    plan = extract_planner_requests(db, gid, group, plan, run_ctx.members, lease)
                    post(planner, "stage-1:planner", plan)

                set_stage("executing")
                draft = plan
                for idx, executor in enumerate(executors):
                    before_stat = await asyncio.to_thread(stat_deliverable_file, task_ws)
                    draft, exec_eng = await ask(
                        executor,
                        "输出完整 Markdown 交付物。遵循项目要求和验收标准，标注引用编号，保留并融合前序有效内容。",
                        f"{prompt}\n\n前序方案：\n{draft}",
                        node_key=f"exec-{idx}",
                        stream=True,
                        stage="executing",
                    )
                    draft = await asyncio.to_thread(
                        sync_workspace_deliverable_draft,
                        task_ws,
                        stage_text=draft,
                        engine_kind=exec_eng.kind,
                        before_stat=before_stat,
                    )
                    task_event_hub.publish(
                        gid,
                        "draft_snapshot",
                        {
                            "request_id": lease[0],
                            "node_key": f"exec-{idx}",
                            "agent_id": executor["agent_id"],
                            "role_name": executor["name"],
                            "engine_label": exec_eng.engine_label,
                            "stage": "executing",
                            "draft_text": draft,
                            "complete": True,
                        },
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
                    checked, _ = await ask(
                        checker,
                        '核对交付物，输出 JSON：{"verdict":"passed 或 needs_fix","fixed_gap":"待补齐项","attention":"请人工重点核对项"}。',
                        f"{prompt}{auto_note}\n\n交付物：\n{draft}",
                        node_key="check-0",
                        stage="checking",
                    )
                    summary, fixed_gap, attention = parse_check_result(checked)
                    if auto_issues:
                        auto_gap = "；".join(auto_issues)
                        if not fixed_gap:
                            fixed_gap, summary = auto_gap, f"自动体检发现问题：{auto_gap}"[:200]
                        elif not any(item in fixed_gap for item in auto_issues):
                            fixed_gap = f"{fixed_gap}；{auto_gap}"
                    if fixed_gap:
                        before_fix = await asyncio.to_thread(stat_deliverable_file, task_ws)
                        draft, fix_eng = await ask(
                            executors[-1],
                            "按检查意见补齐遗漏，保留已有有效内容，输出完整 Markdown。",
                            f"{prompt}\n检查指出的遗漏：{fixed_gap}\n\n当前交付物：\n{draft}",
                            node_key="autofix-0",
                            stream=True,
                            stage="executing",
                        )
                        draft = await asyncio.to_thread(
                            sync_workspace_deliverable_draft,
                            task_ws,
                            stage_text=draft,
                            engine_kind=fix_eng.kind,
                            before_stat=before_fix,
                        )
                        task_event_hub.publish(
                            gid,
                            "draft_snapshot",
                            {
                                "request_id": lease[0],
                                "node_key": "autofix-0",
                                "agent_id": executors[-1]["agent_id"],
                                "role_name": executors[-1]["name"],
                                "engine_label": fix_eng.engine_label,
                                "stage": "checking",
                                "draft_text": draft,
                                "complete": True,
                            },
                        )
                        remaining = inspect_team_deliverable(draft, plan)
                        if remaining:
                            rem_text = f"自动体检仍有待人工核对项：{'；'.join(remaining)}"
                            attention = f"{attention}；{rem_text}" if attention else rem_text
                    post(checker, "stage-3:checker", summary)
                elif auto_issues:
                    fixed_gap = "；".join(auto_issues)
                    summary = f"自动体检发现问题并已触发补齐：{fixed_gap}"[:200]
                    before_fix = await asyncio.to_thread(stat_deliverable_file, task_ws)
                    draft, fix_eng = await ask(
                        executors[-1],
                        "按自动体检意见补齐遗漏，保留已有有效内容，输出完整 Markdown。",
                        f"{prompt}\n自动体检指出的问题：{fixed_gap}\n\n当前交付物：\n{draft}",
                        node_key="autofix-0",
                        stream=True,
                        stage="executing",
                    )
                    draft = await asyncio.to_thread(
                        sync_workspace_deliverable_draft,
                        task_ws,
                        stage_text=draft,
                        engine_kind=fix_eng.kind,
                        before_stat=before_fix,
                    )
                    remaining = inspect_team_deliverable(draft, plan)
                    if remaining:
                        attention = f"自动体检仍有待人工核对项：{'；'.join(remaining)}"

                if task_ws is not None:
                    outcome = await collect_workspace_outcome(task_ws, fallback_text=draft)
                    persist_workspace_outcome(db, gid, outcome, lease=lease)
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
                citations=run_ctx.citations,
                experiences=run_ctx.experiences,
                input_doc_name=run_ctx.input_doc,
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
            _task_row(conn, db, gid, lock=True)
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
                    "request_id": lease[0],
                    "pipeline_stage": "error",
                    "error_message": error,
                    "error_code": error_code,
                },
            )
    finally:
        if not cancelled and not _is_paused():
            release_task_lease(db, gid, *lease)
        mark_pipeline_run_exited(db, gid, lease[0])


__all__ = [
    "execute_pipeline_stages",
    "launch_pipeline_task",
]
