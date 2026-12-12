"""Read-only deliverable Q&A, rejection, feedback revision triggers, and message routing."""

from __future__ import annotations

import contextlib
import json
import logging
import re
import tempfile
import threading
from pathlib import Path
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.utils.host_dirs import assert_safe_host_path
from octop.infra.utils.paths import PathLayout

from .code_sources import build_code_context_prompt_block
from .common import (
    AiTeamInputError,
    _insert_group_message,
    _json_object,
    _task_row,
    _user_display_name,
)
from .events import _append_group_msg, spawn_ai_team_task, task_event_hub
from .isolation import assert_group_team_access, parse_pipeline_roles, refresh_pipeline_roles
from .pipeline_context import (
    build_revision_response,
    load_pipeline_context,
    load_updated_task_detail,
    prepare_pipeline_run,
)
from .pipeline_execution import launch_pipeline_task
from .pipeline_guards import (
    DRAFT_STAGES,
    EXEC_STAGES,
    ModelExecutionError,
    current_external_stage_runner,
    current_llm_chat_runner,
    extract_json_object,
)
from .pipeline_launch import (
    FrozenPipelinePlan,
    ResolvedRoleEngine,
    assert_group_unchanged_after_preflight,
    preflight_roles_plan_async,
    preflight_task_group_async,
)

logger = logging.getLogger(__name__)
_QA_LOCK = threading.Lock()
_ACTIVE_QA_GROUPS: set[str] = set()
_MAX_QA_HISTORY_MESSAGES = 12


async def reject_deliverable_version_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    version: int,
    comment: str,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Reject *version* with *comment* and launch a new revision pipeline run."""
    return await submit_task_feedback(
        db,
        caller_user_id=caller_user_id,
        group_id=group_id,
        comment=comment,
        version=version,
        runtime=runtime,
        caller_user=caller_user,
    )


def _validate_feedback_state(
    conn: Any,
    db: DatabasePool,
    group: Any,
    *,
    caller_user_id: int,
    caller_name: str,
    text: str,
    version: int | None,
) -> tuple[str, dict[str, Any] | None]:
    from .collaboration import detect_opinion_conflict

    assert_group_team_access(db, caller_user_id, group)
    stage = str(group["pipeline_stage"])
    current = int(group["current_version"])
    if group["archived_at"] is not None or stage in EXEC_STAGES:
        raise AiTeamInputError("请恢复归档或结束当前执行流程后再提交意见")
    if version is not None and (version != current or current < 1):
        raise AiTeamInputError(f"请对最新交付物版本 v{current} 提交意见")
    if group["conflict_json"]:
        raise AiTeamInputError("请先解决任务中的意见冲突")
    latest = conn.execute(
        "SELECT content_md FROM deliverable_versions WHERE group_id = ? AND version = ?",
        (str(group["group_id"]), current),
    ).fetchone()
    conflict = None
    if latest and stage != "need_info":
        conflict = detect_opinion_conflict(
            conn, group, str(latest["content_md"]), caller_user_id, caller_name, text
        )
    return stage, conflict


async def submit_task_feedback(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    comment: str,
    runtime: Any | None,
    caller_user: Any | None,
    version: int | None = None,
    attachment_name: str | None = None,
    attachment_content: str | None = None,
) -> dict[str, Any]:
    """Record human revision feedback, check for opinion conflicts, and preflight + launch revision."""
    from .collaboration import _put_collaborator

    text = comment.strip()
    if attachment_content:
        text = f"{text}\n\n附件《{attachment_name or '补充资料'}》\n{attachment_content}".strip()
    if not text:
        raise AiTeamInputError("请填写任务意见或补充资料")
    name = _user_display_name(db, caller_user_id)

    with db.connect() as conn:
        snap = _task_row(conn, db, group_id, caller_user_id)
        _, snap_conflict = _validate_feedback_state(
            conn,
            db,
            snap,
            caller_user_id=caller_user_id,
            caller_name=name,
            text=text,
            version=version,
        )

    plan: FrozenPipelinePlan | None = None
    if snap_conflict is None:
        plan = await preflight_task_group_async(db, snap, runtime=runtime)

    conflict = None
    lease = None
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        stage, conflict = _validate_feedback_state(
            conn,
            db,
            group,
            caller_user_id=caller_user_id,
            caller_name=name,
            text=text,
            version=version,
        )
        if conflict:
            conn.execute(
                "UPDATE bot_groups SET conflict_json = ? WHERE group_id = ?",
                (json.dumps(conflict, ensure_ascii=False), group_id),
            )
            _insert_group_message(
                conn,
                group_id,
                role="assistant",
                agent_id="ai-planner",
                slot="system:conflict",
                text=f"发现关于「{conflict['topic']}」的意见冲突，请团队统一决定后再修订。",
            )
        else:
            if plan is None:
                raise AiTeamInputError("任务冲突状态已变更，请重新提交意见")
            assert_group_unchanged_after_preflight(db, snap, group, plan)
            lease = prepare_pipeline_run(
                conn,
                db,
                group,
                note=text,
                reviewer_id=caller_user_id if version is not None else None,
            )
            if stage == "need_info":
                goal = _json_object(group["goal"])
                goal["goal"] = "\n".join(filter(None, [goal.get("goal"), text]))
                conn.execute(
                    "UPDATE bot_groups SET goal = ? WHERE group_id = ?",
                    (json.dumps(goal, ensure_ascii=False), group_id),
                )
        _insert_group_message(
            conn,
            group_id,
            role="user",
            agent_id=f"user:{caller_user_id}:{name}",
            slot="human:reject" if version is not None else "human:message",
            text=text,
        )
        if caller_user_id != int(group["approver_user_id"]):
            _put_collaborator(conn, group_id, caller_user_id, status="revised", comment=text)
    task_event_hub.publish(group_id, "message_appended")
    if conflict:
        task_event_hub.publish(group_id, "conflict_detected", {"conflict": conflict})
        return {
            **build_revision_response(group_id, running=False, stage=stage),
            "conflict": conflict,
        }
    assert lease is not None
    launch_pipeline_task(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=text,
        reviewer_id=caller_user_id if version is not None else None,
        frozen_plan=plan,
    )
    return load_updated_task_detail(db, group_id, caller_user_id, running=True)


def _resolve_readonly_qa_cwd(group_id: str, existing_code_ctx: dict[str, Any]) -> Path | None:
    """Locate an existing directory for read-only Q&A without creating branches or writing files."""
    raw_ws = existing_code_ctx.get("task_workspace") if existing_code_ctx else None
    ws_meta = raw_ws if isinstance(raw_ws, dict) else {}
    ws_dir_str = str(ws_meta.get("work_dir") or "").strip()
    if ws_dir_str and Path(ws_dir_str).is_dir():
        return Path(ws_dir_str)
    source_type = str(existing_code_ctx.get("source_type") or "")
    location = str(existing_code_ctx.get("location") or "").strip()
    if source_type in {"local_dir", "server_dir"} and location:
        with contextlib.suppress(Exception):
            resolved = assert_safe_host_path(
                location, restrict_to_home=False, restrict_to_root=None
            )
            if resolved.is_dir():
                return resolved
    safe_gid = re.sub(r"[^A-Za-z0-9._-]", "_", group_id)
    repo_cache = PathLayout.from_env().ai_team_repos_dir / safe_gid
    if repo_cache.is_dir():
        return repo_cache
    return None


async def execute_task_question(
    db: DatabasePool,
    gid: str,
    *,
    question_text: str,
    target_version: int,
    responder: dict[str, Any],
    responder_engine: ResolvedRoleEngine,
    caller_user_id: int,
    runtime: Any | None,
    caller_user: Any | None,
) -> None:
    """Run an asynchronous read-only Q&A turn without modifying deliverables or task stage."""
    agent_id = str(responder["agent_id"])
    role_name = str(responder["name"])
    task_event_hub.publish(
        gid,
        "qa_started",
        {
            "agent_id": agent_id,
            "role_name": role_name,
            "version": target_version,
            "engine_label": responder_engine.engine_label,
        },
    )
    try:
        with db.connect() as conn:
            group = _task_row(conn, db, gid, caller_user_id)
            ver_row = conn.execute(
                "SELECT version, title, content_md, input_doc_name FROM deliverable_versions "
                "WHERE group_id = ? AND version = ?",
                (gid, target_version),
            ).fetchone()
            if ver_row is None:
                ver_row = conn.execute(
                    "SELECT version, title, content_md, input_doc_name FROM deliverable_versions "
                    "WHERE group_id = ? ORDER BY version DESC LIMIT 1",
                    (gid,),
                ).fetchone()
            history_rows = conn.execute(
                "SELECT role, slot, text FROM bot_group_messages "
                "WHERE group_id = ? AND slot IN ('human:question', 'qa:answer') "
                "ORDER BY id DESC LIMIT ?",
                (gid, _MAX_QA_HISTORY_MESSAGES + 1),
            ).fetchall()

        raw_goal = str(group["goal"] or "")
        goal = extract_json_object(raw_goal)
        input_doc = str(
            goal.get("input_doc_name")
            or (ver_row["input_doc_name"] if ver_row else "任务输入资料.md")
        )
        _, _, _, context = load_pipeline_context(db, group)
        report_ver = int(ver_row["version"]) if ver_row else target_version
        report_md = str(ver_row["content_md"] or "") if ver_row else ""

        prior_rows = list(reversed(history_rows))
        if (
            prior_rows
            and str(prior_rows[-1]["slot"]) == "human:question"
            and str(prior_rows[-1]["text"]).strip() == question_text.strip()
        ):
            prior_rows = prior_rows[:-1]
        prior_rows = prior_rows[-_MAX_QA_HISTORY_MESSAGES:]

        group_keys = set(group.keys()) if hasattr(group, "keys") else set()
        existing_code_ctx = (
            _json_object(group["code_context_json"])
            if "code_context_json" in group_keys and group["code_context_json"]
            else {}
        )
        code_block = (
            build_code_context_prompt_block(existing_code_ctx, writable=False)
            if existing_code_ctx
            else ""
        )

        system_instruction = (
            f"你是任务中的「{role_name}」。用户正在针对已生成的第 {report_ver} 版报告进行只读提问与讨论。\n"
            "要求：\n"
            "1. 直接、准确、有依据地回答用户问题；若涉及报告内容，明确指出对应章节或依据。\n"
            "2. 当前为只读答疑模式，不要重写整份报告，严禁修改任何文件或执行变更命令。\n"
            "3. 若发现报告确有遗漏或可补充点，可在回答末尾简短说明建议补充的内容，方便用户决定是否按此修改报告。"
        )
        system = "\n\n".join(
            filter(None, [str(responder.get("system_prompt") or ""), system_instruction])
        )
        context_block = (
            f"任务：{group['name']}\n项目：{group['project_id']}\n"
            f"目标：{goal.get('goal', raw_goal)}\n"
            f"验收标准：{goal.get('criteria', '')}\n"
            f"输入资料（{input_doc}）：\n{str(group['memory'] or '')[:6000]}\n\n"
            f"{context}\n\n"
            + (f"{code_block}\n\n" if code_block else "")
            + f"当前审阅的报告（第 {report_ver} 版）：\n{report_md}"
        )

        def on_delta(piece: str) -> None:
            task_event_hub.publish(
                gid,
                "qa_delta",
                {"agent_id": agent_id, "role_name": role_name, "delta": piece},
            )

        def on_event(event_type: str, payload: dict[str, Any]) -> None:
            if event_type in {"tool_progress", "tool_finished", "thinking_progress"}:
                task_event_hub.publish(
                    gid,
                    "qa_progress",
                    {
                        "agent_id": agent_id,
                        "role_name": role_name,
                        "kind": event_type,
                        **payload,
                    },
                )

        if responder_engine.kind == "external":
            history_text = "\n".join(
                f"{'用户提问' if str(r['role']) == 'user' else 'AI 回答'}：{r['text']}"
                for r in prior_rows
            )
            qa_prompt = (
                f"{system}\n\n{context_block}\n\n"
                + (f"历史问答：\n{history_text}\n\n" if history_text else "")
                + f"用户当前问题：\n{question_text}"
            )
            ext_runner = current_external_stage_runner()
            qa_cwd = _resolve_readonly_qa_cwd(gid, existing_code_ctx)
            async with contextlib.AsyncExitStack() as stack:
                if qa_cwd is None:
                    tmp_dir = stack.enter_context(
                        tempfile.TemporaryDirectory(prefix="octop-qa-ro-")
                    )
                    qa_cwd = Path(tmp_dir)
                ext_result = await ext_runner(
                    runner=responder_engine.runner,
                    stage="checking",
                    cwd=qa_cwd,
                    prompt=qa_prompt,
                    model=responder_engine.model,
                    thought_level=responder_engine.thought_level,
                    strict_options=responder_engine.explicit_options,
                    on_delta=on_delta,
                    on_event=on_event,
                )
            if not ext_result.ok or not ext_result.text:
                raise ModelExecutionError(
                    ext_result.error_message or "外部智能体回答失败，请稍后重试",
                    error_code=ext_result.error_code or "external_execution_failed",
                )
            answer_text = ext_result.text.strip()
        else:
            llm_messages: list[dict[str, str]] = [
                {"role": "system", "content": system},
                {
                    "role": "user",
                    "content": f"以下是本次任务的上下文与当前报告，请基于此回答后续提问：\n\n{context_block}",
                },
                {
                    "role": "assistant",
                    "content": f"已阅读任务资料与第 {report_ver} 版报告，请提出你的问题。",
                },
            ]
            for r in prior_rows:
                llm_messages.append(
                    {
                        "role": "user" if str(r["role"]) == "user" else "assistant",
                        "content": str(r["text"]),
                    }
                )
            llm_messages.append({"role": "user", "content": question_text})
            llm_runner = current_llm_chat_runner()
            llm_res = await llm_runner(
                db,
                llm_messages,
                runtime=runtime,
                caller_user=caller_user,
                caller_user_id=caller_user_id,
                group_id=gid,
                agent_id=agent_id,
                preferred_model=responder_engine.model or None,
                pinned_provider=responder_engine.provider_name or None,
                bypass_gateway=responder_engine.bypass_gateway,
                max_tokens=1800,
                on_delta=on_delta,
            )
            if not llm_res.text:
                raise ModelExecutionError(llm_res.error or "模型未返回回答，请稍后重试")
            answer_text = llm_res.text.strip()

        _append_group_msg(
            db,
            group_id=gid,
            role="assistant",
            agent_id=agent_id,
            slot="qa:answer",
            text=answer_text,
        )
        task_event_hub.publish(
            gid,
            "qa_finished",
            {"agent_id": agent_id, "role_name": role_name, "version": report_ver},
        )
    except Exception as exc:
        err_text = str(exc) if isinstance(exc, ModelExecutionError) else "提问回答失败，请稍后重试"
        if not isinstance(exc, ModelExecutionError):
            logger.exception("AI team task Q&A failed for %s", gid)
        _append_group_msg(
            db,
            group_id=gid,
            role="system",
            agent_id=agent_id,
            slot="system:qa_error",
            text=err_text,
        )
        task_event_hub.publish(
            gid,
            "qa_error",
            {"agent_id": agent_id, "role_name": role_name, "error_message": err_text},
        )
    finally:
        with _QA_LOCK:
            _ACTIVE_QA_GROUPS.discard(gid)


async def ask_task_question_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    text: str,
    version: int | None = None,
    attachment_name: str | None = None,
    attachment_content: str | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Answer a read-only question about a task's report without rewriting or changing task stage."""
    clean = text.strip()
    if attachment_content:
        clean = f"{clean}\n\n附件《{attachment_name or '补充资料'}》\n{attachment_content}".strip()
    if not clean:
        raise AiTeamInputError("请输入你想向 AI 提问的内容")

    name = _user_display_name(db, caller_user_id)
    with db.connect() as conn:
        group = _task_row(conn, db, group_id, caller_user_id)
        task_team = assert_group_team_access(db, caller_user_id, group)
        stage = str(group["pipeline_stage"])
        current = int(group["current_version"])
        if group["archived_at"] is not None:
            raise AiTeamInputError("已归档任务请先恢复归档后再提问")
        if stage in DRAFT_STAGES or stage in EXEC_STAGES:
            raise AiTeamInputError("AI 正在执行中，请等当前阶段完成后再提问")
        if current < 1:
            raise AiTeamInputError("尚未生成报告，请先完成初稿后再提问")
        owner_uid = int(group["user_id"])
        roles = refresh_pipeline_roles(
            db,
            owner_uid,
            parse_pipeline_roles(group),
            team_id=task_team,
            exact_scope_owner_id=owner_uid,
        )
        executors = [r for r in roles if r["role_slot"] == "executor"] or [roles[-1]]
        responder = dict(executors[-1])
        target_version = version if (version is not None and 1 <= version <= current) else current

    qa_plan = await preflight_roles_plan_async(
        db, roles=[responder], team_id=task_team, owner_user_id=owner_uid, runtime=runtime
    )
    responder_engine = qa_plan.engine_for(responder)

    with _QA_LOCK:
        if group_id in _ACTIVE_QA_GROUPS:
            raise AiTeamInputError("AI 正在回答上一条提问，请稍候")
        _ACTIVE_QA_GROUPS.add(group_id)

    try:
        with db.transaction() as conn:
            _task_row(conn, db, group_id, caller_user_id, lock=True)
            _insert_group_message(
                conn,
                group_id,
                role="user",
                agent_id=f"user:{caller_user_id}:{name}",
                slot="human:question",
                text=clean,
            )
        task_event_hub.publish(group_id, "message_appended", {"slot": "human:question"})
        spawn_ai_team_task(
            execute_task_question(
                db,
                group_id,
                question_text=clean,
                target_version=target_version,
                responder=responder,
                responder_engine=responder_engine,
                caller_user_id=caller_user_id,
                runtime=runtime,
                caller_user=caller_user,
            )
        )
    except Exception:
        with _QA_LOCK:
            _ACTIVE_QA_GROUPS.discard(group_id)
        raise

    return {
        **load_updated_task_detail(db, group_id, caller_user_id, running=False),
        "qa_running": True,
    }


async def post_task_message_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    text: str,
    mode: Literal["revise", "ask"] = "revise",
    version: int | None = None,
    attachment_name: str | None = None,
    attachment_content: str | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Route a task message to read-only Q&A (``ask``) or deliverable revision (``revise``)."""
    if mode == "ask":
        return await ask_task_question_async(
            db,
            caller_user_id=caller_user_id,
            group_id=group_id,
            text=text,
            version=version,
            attachment_name=attachment_name,
            attachment_content=attachment_content,
            runtime=runtime,
            caller_user=caller_user,
        )
    return await submit_task_feedback(
        db,
        caller_user_id=caller_user_id,
        group_id=group_id,
        comment=text,
        attachment_name=attachment_name,
        attachment_content=attachment_content,
        runtime=runtime,
        caller_user=caller_user,
    )
