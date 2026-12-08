"""Prompt, citation, requirement, and workspace context assembly for AI Team pipelines."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool

from .code_sources import build_code_context_prompt_block, refresh_task_code_snapshot_async
from .common import AiTeamInputError, _json_object, _task_row
from .events import acquire_task_lease_in_conn, task_event_hub
from .experiences import list_team_experiences
from .isolation import list_demo_users
from .pipeline_guards import (
    EXEC_STAGES,
    EXTERNAL_POLICY_BLOCKED_MESSAGE,
    EXTERNAL_POLICY_BLOCKED_SENTINEL,
    ModelExecutionError,
    apply_pipeline_stage,
    extract_json_object,
    extract_topic_keywords,
    matches_topic_keywords,
)
from .task_workspace import TaskWorkspace, prepare_task_workspace
from .threads import build_readonly_context_prompt_block, list_team_public_threads


@dataclass(slots=True)
class InitialTaskMatches:
    """Matched requirements, team experiences, citations, and collaborators for a new task."""

    requirements: list[dict[str, Any]]
    experiences: list[dict[str, Any]]
    cited_messages: list[dict[str, Any]]
    collaborators: list[dict[str, Any]]


@dataclass(slots=True)
class PipelineRunContext:
    """Assembled prompt, provenance citations, team metadata, and task workspace for one run."""

    group: Any
    input_doc: str
    citations: list[dict[str, Any]]
    experiences: list[dict[str, Any]]
    members: list[dict[str, Any]]
    prompt: str
    task_workspace: TaskWorkspace | None


def match_initial_task_context(
    db: DatabasePool,
    *,
    caller_user_id: int,
    team_id: str | None,
    project_id: str,
    topic_text: str,
    members: list[dict[str, Any]],
    approver_user_id: int,
) -> InitialTaskMatches:
    """Select active requirements, published experiences, public citations, and collaborators."""
    from .workspace import list_team_requirements

    words = extract_topic_keywords(topic_text)
    requirements = [
        req
        for req in list_team_requirements(db, caller_user_id, team_id=team_id)
        if req["status"] == "active"
        and req["project_id"] in (project_id, "default")
        and matches_topic_keywords(words, req["title"], req["statement"])
    ]
    experiences = [
        exp
        for exp in list_team_experiences(
            db, caller_user_id=caller_user_id, team_id=team_id, status="published", limit=500
        )
        if exp["project_id"] in (project_id, "default")
        and matches_topic_keywords(words, exp["title"], exp["applicable_when"])
    ]
    known_reqs = {req["req_id"] for req in requirements}
    public_messages = list_team_public_threads(
        db, caller_user_id=caller_user_id, team_id=team_id, limit=200
    )
    ranked = [
        (
            len(words & extract_topic_keywords(f"{message['thread_title']} {message['text']}")),
            message,
        )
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
    candidates = [user for user in members if user["id"] not in (approver_user_id, caller_user_id)]
    collaborators = [
        user
        for user in candidates
        if user["id"] in authors
        or matches_topic_keywords(words, user["role_title"], user["responsibility"])
    ] or candidates
    return InitialTaskMatches(
        requirements=requirements,
        experiences=experiences,
        cited_messages=cited,
        collaborators=collaborators,
    )


def load_active_group_citations(db: DatabasePool, group_id: str) -> list[dict[str, Any]]:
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


def load_pipeline_context(
    db: DatabasePool,
    group: Any,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], str]:
    """Assemble ``(citations, experiences, members, prompt_context_block)`` for *group*."""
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
    citations = load_active_group_citations(db, gid)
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


async def assemble_pipeline_run_context(
    db: DatabasePool,
    gid: str,
    *,
    note: str,
    external_runner: str | None,
) -> PipelineRunContext:
    """Refresh code snapshot, prepare isolated workspace if needed, and build the stage prompt."""
    with db.connect() as conn:
        group = _task_row(conn, db, gid)
        previous = conn.execute(
            "SELECT content_md, input_doc_name FROM deliverable_versions WHERE group_id = ? AND version = ?",
            (gid, group["current_version"]),
        ).fetchone()
    raw_goal = str(group["goal"] or "")
    goal = extract_json_object(raw_goal)
    input_doc = str(
        goal.get("input_doc_name")
        or (previous["input_doc_name"] if previous else "任务输入资料.md")
    )
    citations, experiences, members, context = load_pipeline_context(db, group)
    code_block = ""
    group_keys = set(group.keys()) if hasattr(group, "keys") else set()
    existing_code_ctx = (
        _json_object(group["code_context_json"])
        if "code_context_json" in group_keys and group["code_context_json"]
        else {}
    )
    has_code_binding = ("code_source_id" in group_keys and bool(group["code_source_id"])) or bool(
        existing_code_ctx.get("source_type")
        or existing_code_ctx.get("location")
        or existing_code_ctx.get("source_id")
    )
    if has_code_binding:
        code_ctx = await refresh_task_code_snapshot_async(db, gid)
        code_block = build_code_context_prompt_block(code_ctx, writable=external_runner is not None)
        task_event_hub.publish(gid, "code_context_updated", {"group_id": gid})

    if external_runner == EXTERNAL_POLICY_BLOCKED_SENTINEL:
        raise ModelExecutionError(
            EXTERNAL_POLICY_BLOCKED_MESSAGE,
            error_code="external_policy_blocked",
        )

    task_ws: TaskWorkspace | None = None
    workspace_block = ""
    if external_runner is not None:
        task_ws = await prepare_task_workspace(
            db,
            group,
            goal_text=str(goal.get("goal", raw_goal)),
            criteria_text=str(goal.get("criteria", "")),
            input_doc_name=input_doc,
            input_content=str(group["memory"] or ""),
            previous_deliverable=str(previous["content_md"] or "") if previous else "",
        )
        if task_ws.mode == "documents":
            workspace_block = (
                "【任务独立工作区（文档协作模式）】\n"
                f"- 工作目录：{task_ws.work_dir}\n"
                "- 输入资料位于 `inbound/` 目录。\n"
                "- 规划与检查阶段保持只读；执行阶段请将完整 Markdown 交付物写入 `deliverables/deliverable.md`（如有附带文件也放在 `deliverables/`），并同步输出清晰的 Markdown 正文。"
            )
        else:
            branch_line = f"- 任务分支：{task_ws.branch}\n" if task_ws.branch else ""
            warn_line = f"- 注意：{task_ws.warning}\n" if task_ws.warning else ""
            workspace_block = (
                "【任务独立工作区（代码可执行模式）】\n"
                f"- 工作目录：{task_ws.work_dir}\n"
                f"{branch_line}{warn_line}"
                "- 规划与检查阶段保持只读，只读取并核验实际文件；执行阶段可在当前工作目录内直接修改代码、新增文件并运行验证命令，最后输出包含变更说明与验证结果的完整 Markdown 交付说明。"
            )

    prompt = (
        f"任务：{group['name']}\n项目：{group['project_id']}\n目标：{goal.get('goal', raw_goal)}\n"
        f"验收标准：{goal.get('criteria', '')}\n输入资料（{input_doc}）：\n{group['memory'] or ''}\n\n"
        f"{context}\n\n"
        + (f"{code_block}\n\n" if code_block else "")
        + (f"{workspace_block}\n\n" if workspace_block else "")
        + f"本轮修订意见：{note}\n"
    )
    if previous:
        prompt += f"\n上一版交付物（保留其中有效内容）：\n{previous['content_md']}"

    return PipelineRunContext(
        group=group,
        input_doc=input_doc,
        citations=citations,
        experiences=experiences,
        members=members,
        prompt=prompt,
        task_workspace=task_ws,
    )


def latest_pipeline_input(conn: Any, group_id: str) -> tuple[str, int | None]:
    """Recover ``(note, reviewer_id)`` from the latest recorded AI Team turn on *group_id*."""
    prior = conn.execute(
        "SELECT input_json FROM bot_group_turns WHERE group_id = ? AND request_id LIKE 'ai-team:%' "
        "ORDER BY substr(request_id, length(request_id) - 25) DESC LIMIT 1",
        (group_id,),
    ).fetchone()
    data = _json_object(prior["input_json"]) if prior else {}
    note = str(data.get("note") or "")
    reviewer = data.get("reviewer_id")
    return note, int(reviewer) if isinstance(reviewer, int) else None


def prepare_pipeline_run(
    conn: Any,
    db: DatabasePool,
    group: Any,
    *,
    note: str = "",
    reviewer_id: int | None = None,
) -> tuple[str, str]:
    """Validate task stage, acquire a turn lease inside *conn*, and move stage to ``planning``."""
    group_id = str(group["group_id"])
    if group["archived_at"] is not None:
        raise AiTeamInputError("已归档任务请先恢复归档")
    if group["pipeline_stage"] in EXEC_STAGES:
        raise AiTeamInputError("请先结束当前执行流程")
    lease = acquire_task_lease_in_conn(
        conn,
        db.dialect,
        group_id,
        "revision" if group["current_version"] else "task",
        {"note": note, "reviewer_id": reviewer_id},
    )
    apply_pipeline_stage(conn, group_id, "planning")
    return lease


def build_revision_response(
    group_id: str,
    *,
    running: bool,
    stage: str = "planning",
) -> dict[str, Any]:
    """Build standard pipeline execution status metadata returned by mutation endpoints."""
    return {
        "group_id": group_id,
        "pipeline_stage": stage,
        "async_running": running,
        "llm_mode": "pending" if running else "none",
        "llm_error": None,
    }


def load_updated_task_detail(
    db: DatabasePool,
    group_id: str,
    caller_user_id: int,
    *,
    running: bool,
    stage: str = "planning",
) -> dict[str, Any]:
    """Fetch fresh task detail merged with pipeline run status fields."""
    from .workspace import get_task_detail

    detail = get_task_detail(db, caller_user_id, group_id)
    detail.update(build_revision_response(group_id, running=running, stage=stage))
    return detail


__all__ = [
    "InitialTaskMatches",
    "PipelineRunContext",
    "assemble_pipeline_run_context",
    "build_revision_response",
    "latest_pipeline_input",
    "load_active_group_citations",
    "load_pipeline_context",
    "load_updated_task_detail",
    "match_initial_task_context",
    "prepare_pipeline_run",
]
