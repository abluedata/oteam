"""Task intake, asynchronous planning, drafting, checking and revision."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
from collections.abc import Callable
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _append_group_msg, _insert_group_message, _json_object, _now, _task_row
from .deliverables import create_deliverable_version
from .events import (
    PipelineRunHandle,
    acquire_task_lease_in_conn,
    cancel_running_pipeline,
    register_pipeline_run,
    release_task_lease,
    spawn_ai_team_task,
    task_event_hub,
    task_lease_heartbeat,
)
from .experiences import list_team_experiences
from .isolation import (
    _assert_group_team_access,
    _parse_pipeline_roles,
    _resolve_active_team_id,
    _resolve_pipeline_roles,
    _user_display_name,
    list_demo_users,
)
from .llm import call_llm_chat_async
from .threads import (
    build_readonly_context_prompt_block,
    get_citation_provenance,
    list_team_public_threads,
)

logger = logging.getLogger(__name__)
_DRAFT_STAGES = {"planning", "executing", "checking"}
_EXEC_STAGES = {"exec_countdown", "executing_actions", "exec_stopped"}
_HUMAN_REQUEST_BLOCK = re.compile(r"<human_requests>(.*?)</human_requests>", re.S)


def _clean_title(text: str, fallback: str = "新任务") -> str:
    cleaned = re.sub(r"^[\s#>*\-\d.、]+", "", text.strip())
    cleaned = re.sub(r"^(?:请帮我|请|帮我)(?:撰写|编写|生成|整理)?\s*", "", cleaned)
    return (re.split(r"[\n。！？；]", cleaned, maxsplit=1)[0].strip() or fallback)[:22]


def _topic_keywords(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]{3,}|[\u4e00-\u9fff]+", text.lower())
    return {
        word[i : i + 2] if re.match(r"[\u4e00-\u9fff]", word) else word
        for word in words
        for i in range(max(1, len(word) - 1) if re.match(r"[\u4e00-\u9fff]", word) else 1)
    } - {"需要", "必须", "方案", "项目", "负责", "任务", "团队", "相关", "确认"}


def _matches(words: set[str], *fields: str) -> bool:
    return bool(words & _topic_keywords(" ".join(fields)))


def _role_agents(roles: list[dict[str, Any]]) -> tuple[str, str, str]:
    planner = roles[0]["agent_id"]
    executor = next(
        (role["agent_id"] for role in roles if role["role_slot"] == "executor"), planner
    )
    checker = roles[-1]["agent_id"]
    return str(planner), str(executor), str(checker)


def _apply_stage(conn: Any, group_id: str, stage: str) -> None:
    conn.execute(
        "UPDATE bot_groups SET pipeline_stage = ?, error_message = '' WHERE group_id = ?",
        (stage, group_id),
    )


def _prepare_pipeline(
    conn: Any,
    db: DatabasePool,
    group: Any,
    *,
    note: str = "",
    reviewer_id: int | None = None,
) -> tuple[str, str]:
    group_id = str(group["group_id"])
    if group["archived_at"] is not None:
        raise ValueError("已归档任务请先恢复归档")
    if group["pipeline_stage"] in _EXEC_STAGES:
        raise ValueError("请先结束当前执行流程")
    lease = acquire_task_lease_in_conn(
        conn,
        db.dialect,
        group_id,
        "revision" if group["current_version"] else "task",
        {"note": note, "reviewer_id": reviewer_id},
    )
    _apply_stage(conn, group_id, "planning")
    return lease


def _revision_response(group_id: str, *, running: bool, stage: str = "planning") -> dict[str, Any]:
    return {
        "group_id": group_id,
        "pipeline_stage": stage,
        "async_running": running,
        "llm_mode": "pending" if running else "none",
        "llm_error": None,
    }


def _updated_task_detail(
    db: DatabasePool,
    group_id: str,
    caller_user_id: int,
    *,
    running: bool,
    stage: str = "planning",
) -> dict[str, Any]:
    from .workspace import get_task_detail

    detail = get_task_detail(db, caller_user_id, group_id)
    detail.update(_revision_response(group_id, running=running, stage=stage))
    return detail


def _launch_pipeline(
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
        _run_pipeline(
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


class _ModelError(Exception):
    pass


class _ExpiredPipelineLease(Exception):
    pass


def _check_pipeline_lease(conn: Any, group_id: str, lease: tuple[str, str]) -> None:
    active = conn.execute(
        "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND request_id = ? AND lease_token = ? "
        "AND finished = 0 AND lease_until > ?",
        (group_id, *lease, _now()),
    ).fetchone()
    if active is None:
        raise _ExpiredPipelineLease


def _check_result(text: str) -> tuple[str, str, str]:
    result = _extract_json_object(text)
    gap = str(result.get("fixed_gap") or "").strip()
    needs_fix = result.get("verdict") == "needs_fix" or (
        not result.get("verdict") and ("needs_fix" in text or "遗漏" in text)
    )
    if needs_fix and gap:
        return (
            str(result.get("summary") or f"检查发现遗漏：{gap}")[:200],
            gap,
            str(result.get("attention") or "请参与人重点核对各自负责部分是否符合预期"),
        )
    return (
        str(result.get("summary") or ("已完成验收检查" if result else text))[:200],
        "",
        str(result.get("attention") or "请参与人重点核对各自负责部分是否符合预期"),
    )


def _extract_json_object(text: str) -> dict[str, Any]:
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", text):
        try:
            parsed, _ = decoder.raw_decode(text[match.start() :])
        except ValueError:
            continue
        if isinstance(parsed, dict):
            return parsed
    return {}


def _planner_requests(
    db: DatabasePool,
    gid: str,
    group: Any,
    planner_text: str,
    team_users: list[dict[str, Any]],
    lease: tuple[str, str],
) -> str:
    from .collaboration import _insert_human_request

    allowed = {int(user["id"]) for user in team_users}
    for match in _HUMAN_REQUEST_BLOCK.finditer(planner_text):
        try:
            data = json.loads(match.group(1))
        except ValueError:
            continue
        if not isinstance(data, list):
            continue
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            _check_pipeline_lease(conn, gid, lease)
            for item in data:
                if not isinstance(item, dict):
                    continue
                target = item.get("target_user_id")
                question = item.get("question")
                if (
                    type(target) is not int
                    or target not in allowed
                    or not isinstance(question, str)
                    or not question.strip()
                ):
                    continue
                if conn.execute(
                    "SELECT 1 FROM task_human_requests WHERE group_id = ? AND target_user_id = ? AND question = ?",
                    (gid, target, question.strip()),
                ).fetchone():
                    continue
                options = item.get("options")
                _insert_human_request(
                    conn,
                    gid,
                    int(group["creator_user_id"] or group["user_id"]),
                    target,
                    question.strip()[:4000],
                    str(item.get("context") or "")[:4000],
                    [str(option)[:400] for option in options[:12]]
                    if isinstance(options, list)
                    else [],
                )
    return _HUMAN_REQUEST_BLOCK.sub("", planner_text).strip()


def _load_context(
    db: DatabasePool,
    group: Any,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], str]:
    gid = str(group["group_id"])
    owner = int(group["user_id"])
    team = group["user_group_id"]
    members = list_demo_users(db, caller_user_id=owner, team_id=team)
    experiences = [
        exp
        for exp in list_team_experiences(
            db, caller_user_id=owner, team_id=team, status="published", limit=500
        )
        if exp["project_id"] in (group["project_id"], "default")
    ]
    with db.connect() as conn:
        requirements = conn.execute(
            """
            SELECT r.* FROM project_requirements r
            JOIN group_requirement_bindings b ON r.req_id = b.req_id
            WHERE b.group_id = ? AND r.status = 'active'
            ORDER BY r.req_id
            """,
            (gid,),
        ).fetchall()
        replies = conn.execute(
            "SELECT question, answer FROM task_human_requests WHERE group_id = ? AND status = 'answered' ORDER BY id",
            (gid,),
        ).fetchall()
    citations = _load_active_group_citations(db, gid)
    existing = {c["requirement_id"] for c in citations}
    for req in requirements:
        if req["req_id"] in existing:
            continue
        citations.append(
            {
                "msg_pk": int(req["source_msg_pk"]),
                "citation_code": f"#{req['req_id']}",
                "thread_id": str(req["source_thread_id"]),
                "owner_user_id": int(req["confirmed_by"]),
                "owner_name": str(req["confirmed_by_name"]),
                "quote_excerpt": str(req["statement"]),
                "requirement_id": str(req["req_id"]),
                "requirement_version": int(req["version"]),
                "authority_tag": f"已确认项目要求 v{req['version']}",
            }
        )
    exp_text = "\n".join(
        f"- #{exp['exp_id']} {exp['title']}（适用：{exp['applicable_when']}，不适用：{exp['not_applicable_when']}）：{exp['action_steps']}"
        for exp in experiences
    )
    member_text = "\n".join(
        f"- {member['id']} {member['display_name']}（{member['role_title']}）：{member['responsibility']}"
        for member in members
    )
    replies_text = "\n".join(f"- {reply['question']}：{reply['answer']}" for reply in replies)
    refs = build_readonly_context_prompt_block(citations)
    return (
        citations,
        experiences,
        members,
        (
            f"团队成员与职责：\n{member_text}\n\n项目依据：\n{refs}\n\n"
            f"生效团队经验：\n{exp_text}\n\n同事确认回复：\n{replies_text}"
        ),
    )


async def _run_pipeline(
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
    def _is_paused() -> bool:
        return cancel_event is not None and cancel_event.is_set()

    def _ensure_not_paused() -> None:
        if _is_paused():
            raise _ExpiredPipelineLease

    async def ask(
        role: dict[str, Any], instruction: str, prompt: str, *, stream: bool = False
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

        system = "\n\n".join(filter(None, [str(role.get("system_prompt") or ""), instruction]))
        result = await call_llm_chat_async(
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
            raise _ModelError(result.error or "模型返回内容为空，请重试")
        return result.text

    def set_stage(stage: str) -> None:
        _ensure_not_paused()
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            _check_pipeline_lease(conn, gid, lease)
            _apply_stage(conn, gid, stage)
        task_event_hub.publish(gid, "stage_changed", {"pipeline_stage": stage})

    def post(role: dict[str, Any], slot: str, text: str) -> None:
        if not text:
            return
        _ensure_not_paused()
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            _check_pipeline_lease(conn, gid, lease)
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
            with db.connect() as conn:
                group = _task_row(conn, db, gid)
                previous = conn.execute(
                    "SELECT content_md, input_doc_name FROM deliverable_versions WHERE group_id = ? AND version = ?",
                    (gid, group["current_version"]),
                ).fetchone()
            raw_goal = str(group["goal"] or "")
            goal = _extract_json_object(raw_goal)
            input_doc = str(
                goal.get("input_doc_name")
                or (previous["input_doc_name"] if previous else "任务输入资料.md")
            )
            citations, experiences, members, context = _load_context(db, group)
            prompt = (
                f"任务：{group['name']}\n项目：{group['project_id']}\n目标：{goal.get('goal', raw_goal)}\n"
                f"验收标准：{goal.get('criteria', '')}\n输入资料（{input_doc}）：\n{group['memory'] or ''}\n\n"
                f"{context}\n\n本轮修订意见：{note}\n"
            )
            if previous:
                prompt += f"\n上一版交付物（保留其中有效内容）：\n{previous['content_md']}"
            roles = _parse_pipeline_roles(group)
            planner, checker = roles[0], roles[-1]
            executors = [role for role in roles if role["role_slot"] == "executor"] or [roles[0]]
            plan = ""
            if planner["role_slot"] == "planner":
                plan = await ask(
                    planner,
                    "你是规划 AI。输出交付大纲与验收要点。若必须找同事确认，可附 "
                    '<human_requests>[{"target_user_id":1,"question":"…","context":"…","options":["…"]}]</human_requests>，'
                    "成员编号从团队职责中选择，问题不应阻止初稿继续。",
                    prompt,
                )
                plan = _planner_requests(db, gid, group, plan, members, lease)
                post(planner, "stage-1:planner", plan)

            set_stage("executing")
            draft = plan
            for idx, executor in enumerate(executors):
                draft = await ask(
                    executor,
                    "输出完整 Markdown 交付物。遵循项目要求和验收标准，标注引用编号，保留并融合前序有效内容。",
                    f"{prompt}\n\n前序方案：\n{draft}",
                    stream=True,
                )
                post(executor, f"stage-{idx + 2}:executor", f"{executor['name']}已完成交付物正文。")

            summary = fixed_gap = attention = ""
            if checker["role_slot"] == "checker":
                set_stage("checking")
                checked = await ask(
                    checker,
                    '核对交付物，输出 JSON：{"verdict":"passed 或 needs_fix","fixed_gap":"待补齐项","attention":"请人工重点核对项"}。',
                    f"{prompt}\n\n交付物：\n{draft}",
                )
                summary, fixed_gap, attention = _check_result(checked)
                if fixed_gap:
                    draft = await ask(
                        executors[-1],
                        "按检查意见补齐遗漏，保留已有有效内容，输出完整 Markdown。",
                        f"{prompt}\n检查指出的遗漏：{fixed_gap}\n\n当前交付物：\n{draft}",
                        stream=True,
                    )
                post(checker, "stage-3:checker", summary)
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
    except _ExpiredPipelineLease:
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
        error = str(exc) if isinstance(exc, _ModelError) else "任务生成失败，请稍后重试"
        if not isinstance(exc, _ModelError):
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
                gid, "error", {"pipeline_stage": "error", "error_message": error}
            )
    finally:
        if not cancelled and not _is_paused():
            release_task_lease(db, gid, *lease)


async def create_task_and_run_pipeline_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    name: str = "",
    project_id: str = "default",
    goal: str = "",
    input_doc_name: str = "任务输入资料.md",
    input_content: str = "",
    acceptance_criteria: str = "",
    approver_user_id: int | None = None,
    team_id: str | None = None,
    member_agent_ids: list[str] | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    from .collaboration import _bind_requirement, _put_collaborator
    from .workspace import get_workspace_bundle, list_team_requirements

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
    planner, executor, checker = _role_agents(roles)
    words = _topic_keywords(f"{name} {goal} {input_content} {acceptance_criteria}")
    requirements = [
        req
        for req in list_team_requirements(db, caller_user_id, team_id=team)
        if req["status"] == "active"
        and req["project_id"] in (project_id, "default")
        and _matches(words, req["title"], req["statement"])
    ]
    experiences = [
        exp
        for exp in list_team_experiences(
            db, caller_user_id=caller_user_id, team_id=team, status="published", limit=500
        )
        if exp["project_id"] in (project_id, "default")
        and _matches(words, exp["title"], exp["applicable_when"])
    ]
    known_reqs = {req["req_id"] for req in requirements}
    public_messages = list_team_public_threads(
        db, caller_user_id=caller_user_id, team_id=team, limit=200
    )
    ranked = [
        (len(words & _topic_keywords(f"{message['thread_title']} {message['text']}")), message)
        for message in public_messages
        if message["msg_role"] == "user"
        and message["project_id"] in (project_id, "default")
        and (not message["requirement_id"] or message["requirement_id"] in known_reqs)
    ]
    cited = [
        message for hits, message in sorted(ranked, key=lambda pair: pair[0], reverse=True) if hits
    ][:4]
    authors = {req["confirmed_by"] for req in requirements} | {
        exp["author_user_id"] for exp in experiences
    }
    candidates = [user for user in members if user["id"] not in (approver, caller_user_id)]
    collaborators = [
        user
        for user in candidates
        if user["id"] in authors or _matches(words, user["role_title"], user["responsibility"])
    ] or candidates
    need_info = len((goal + input_content).strip()) < 10 and len(requested_name) < 10
    lease = None
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO bot_groups(
                group_id, user_id, creator_user_id, approver_user_id, name, admin_id, member_ids,
                reply_mode, goal, memory, created_at, project_id, planner_agent_id, executor_agent_id,
                checker_agent_id, pipeline_stage, group_kind, user_group_id, pipeline_roles_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'admin_first', ?, ?, ?, ?, ?, ?, ?, ?, 'task', ?, ?)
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
            ),
        )
        for user in collaborators:
            _put_collaborator(
                conn, gid, int(user["id"]), status="pending", focus=str(user["responsibility"])
            )
        if caller_user_id != approver:
            _put_collaborator(conn, gid, caller_user_id, status="confirmed")
        for req in requirements:
            _bind_requirement(conn, gid, req)
        for message in cited:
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
            db, gid, lease, caller_user_id=caller_user_id, runtime=runtime, caller_user=caller_user
        )
    bundle = get_workspace_bundle(db, caller_user_id, group_id=gid, team_id=team)
    bundle.update(
        _revision_response(
            gid, running=lease is not None, stage="need_info" if need_info else "planning"
        )
    )
    return bundle


async def _submit_task_feedback(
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
    from .collaboration import _put_collaborator, detect_opinion_conflict

    text = comment.strip()
    if attachment_content:
        text = f"{text}\n\n附件《{attachment_name or '补充资料'}》\n{attachment_content}".strip()
    if not text:
        raise ValueError("请填写任务意见或补充资料")
    name = _user_display_name(db, caller_user_id)
    conflict = None
    lease = None
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        stage = str(group["pipeline_stage"])
        current = int(group["current_version"])
        if group["archived_at"] is not None or stage in _EXEC_STAGES:
            raise ValueError("请恢复归档或结束当前执行流程后再提交意见")
        if version is not None and (version != current or current < 1):
            raise ValueError(f"请对最新交付物版本 v{current} 提交意见")
        if group["conflict_json"]:
            raise ValueError("请先解决任务中的意见冲突")
        latest = conn.execute(
            "SELECT content_md FROM deliverable_versions WHERE group_id = ? AND version = ?",
            (group_id, current),
        ).fetchone()
        if latest and stage != "need_info":
            conflict = detect_opinion_conflict(
                conn, group, str(latest["content_md"]), caller_user_id, name, text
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
            lease = _prepare_pipeline(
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
        return {**_revision_response(group_id, running=False, stage=stage), "conflict": conflict}
    assert lease is not None
    _launch_pipeline(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=text,
        reviewer_id=caller_user_id if version is not None else None,
    )
    return _updated_task_detail(db, group_id, caller_user_id, running=True)


async def post_task_message_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    text: str,
    attachment_name: str | None = None,
    attachment_content: str | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    return await _submit_task_feedback(
        db,
        caller_user_id=caller_user_id,
        group_id=group_id,
        comment=text,
        attachment_name=attachment_name,
        attachment_content=attachment_content,
        runtime=runtime,
        caller_user=caller_user,
    )


def _latest_pipeline_input(conn: Any, group_id: str) -> tuple[str, int | None]:
    prior = conn.execute(
        "SELECT input_json FROM bot_group_turns WHERE group_id = ? AND request_id LIKE 'ai-team:%' "
        "ORDER BY substr(request_id, length(request_id) - 25) DESC LIMIT 1",
        (group_id,),
    ).fetchone()
    data = _json_object(prior["input_json"]) if prior else {}
    note = str(data.get("note") or "")
    reviewer = data.get("reviewer_id")
    return note, int(reviewer) if isinstance(reviewer, int) else None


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
            raise ValueError("已归档任务无法暂停")
        if str(group["pipeline_stage"]) not in _DRAFT_STAGES:
            raise ValueError("当前任务未在运行中，无需暂停")
        conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
            "WHERE group_id = ? AND finished = 0 AND request_id LIKE 'ai-team:%'",
            (group_id,),
        )
        _apply_stage(conn, group_id, "paused")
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
    return _updated_task_detail(db, group_id, caller_user_id, running=False, stage="paused")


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
            raise ValueError("已归档任务请先恢复归档")
        if str(group["pipeline_stage"]) != "paused":
            raise ValueError("仅已暂停的任务可以继续")
        if group["conflict_json"]:
            raise ValueError("请先解决任务中的意见冲突")
        note, reviewer = _latest_pipeline_input(conn, group_id)
        lease = _prepare_pipeline(conn, db, group, note=note, reviewer_id=reviewer)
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
    _launch_pipeline(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=note,
        reviewer_id=reviewer,
    )
    return _updated_task_detail(db, group_id, caller_user_id, running=True)


async def retry_failed_task_async(
    db: DatabasePool,
    group_id: str,
    *,
    caller_user_id: int,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        if caller_user_id not in (group["creator_user_id"], group["approver_user_id"]):
            raise OctopError(ErrorCode.FORBIDDEN, "仅创建人或验收人可以重试任务")
        if group["pipeline_stage"] != "error":
            raise ValueError("仅失败任务可以重试")
        if group["conflict_json"]:
            raise ValueError("请先解决任务中的意见冲突")
        note, reviewer = _latest_pipeline_input(conn, group_id)
        lease = _prepare_pipeline(conn, db, group, note=note, reviewer_id=reviewer)
    _launch_pipeline(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=note,
        reviewer_id=reviewer,
    )
    return _updated_task_detail(db, group_id, caller_user_id, running=True)


def _load_active_group_citations(db: DatabasePool, group_id: str) -> list[dict[str, Any]]:
    """Load non-revoked task citations with latest requirement statements."""
    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT c.source_thread_id, c.source_msg_pk, c.source_message_id,
                   c.owner_user_id, c.owner_name, c.quote_excerpt, c.requirement_id,
                   r.status AS req_status, r.version AS req_version, r.statement AS req_statement
            FROM bot_group_citations c
            LEFT JOIN project_requirements r ON r.req_id = c.requirement_id
            WHERE c.group_id = ?
              AND COALESCE(r.status, 'active') = 'active'
            ORDER BY c.id ASC
            """,
            (group_id,),
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        req_id = str(r["requirement_id"]) if r["requirement_id"] else None
        req_ver = int(r["req_version"] or 1) if req_id else 1
        out.append(
            {
                "msg_pk": int(r["source_msg_pk"]),
                "citation_code": str(r["source_message_id"] or f"#M-{r['source_msg_pk']}"),
                "thread_id": str(r["source_thread_id"]),
                "owner_user_id": int(r["owner_user_id"]),
                "owner_name": str(r["owner_name"] or "成员"),
                "quote_excerpt": str(r["req_statement"] or r["quote_excerpt"] or "")[:360],
                "requirement_id": req_id,
                "requirement_version": req_ver,
                "authority_tag": f"已确认项目要求 v{req_ver}" if req_id else "真人工作记录",
            }
        )
    return out


def update_task_settings(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    name: str | None = None,
    project_id: str | None = None,
    member_agent_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Update a deliverable task's metadata and custom role pipeline."""
    from .workspace import get_workspace_bundle

    with db.connect() as conn:
        g_row = conn.execute("SELECT * FROM bot_groups WHERE group_id = ?", (group_id,)).fetchone()
    if g_row is None:
        raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
    allowed_owners = {
        int(g_row["user_id"]),
        int(g_row["creator_user_id"] or g_row["user_id"]),
        int(g_row["approver_user_id"] or g_row["user_id"]),
    }
    if int(caller_user_id) not in allowed_owners:
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务发起人或最终确认人可修改任务设置与参与角色")

    new_name = (name or "").strip() or str(g_row["name"])
    new_project = (project_id or "").strip() or str(g_row["project_id"] or "default")
    row_keys = set(g_row.keys()) if hasattr(g_row, "keys") else set()
    task_team_id = (
        str(g_row["user_group_id"])
        if "user_group_id" in row_keys and g_row["user_group_id"]
        else None
    )
    if member_agent_ids is not None:
        pipeline_roles = _resolve_pipeline_roles(
            db, caller_user_id, member_agent_ids, team_id=task_team_id
        )
    else:
        pipeline_roles = _parse_pipeline_roles(g_row)

    member_ids = [r["agent_id"] for r in pipeline_roles]
    first_role = pipeline_roles[0]
    exec_role = next((r for r in pipeline_roles if r.get("role_slot") == "executor"), None) or (
        pipeline_roles[1] if len(pipeline_roles) >= 2 else first_role
    )
    last_role = pipeline_roles[-1]

    with db.transaction() as conn:
        conn.execute(
            """
            UPDATE bot_groups
            SET name = ?,
                project_id = ?,
                admin_id = ?,
                member_ids = ?,
                planner_agent_id = ?,
                executor_agent_id = ?,
                checker_agent_id = ?,
                pipeline_roles_json = ?
            WHERE group_id = ?
            """,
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
    return get_workspace_bundle(db, caller_user_id, group_id=group_id, team_id=task_team_id)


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
        g_row = conn.execute("SELECT * FROM bot_groups WHERE group_id = ?", (group_id,)).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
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
        task = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, task)
        if caller_user_id != task["approver_user_id"]:
            raise OctopError(ErrorCode.FORBIDDEN, "仅任务验收人可归档或恢复归档任务")
        if archived and (
            task["pipeline_stage"] in _EXEC_STAGES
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
