"""Read models for the task board, task detail, and team knowledge."""

from __future__ import annotations

import json
import time
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .code_sources import format_task_code_source, list_code_sources
from .collaboration import (
    _list_human_requests,
    list_human_requests,
    list_task_collaborators,
)
from .common import _hhmm, _json_object, _person_name, demo_mode_enabled
from .conflict_detector import member_title as _member_title
from .deliverables import build_execution_plan
from .events import task_event_hub
from .experiences import list_team_experiences
from .isolation import (
    _assert_group_team_access,
    _parse_pipeline_roles,
    _refresh_pipeline_roles,
    _team_scope,
    list_available_roles,
    list_demo_users,
    list_my_teams,
    task_scope_visible,
)
from .llm import get_llm_config
from .threads import list_team_public_threads

_TASK_SELECT = """
    SELECT g.*,
           (SELECT m.text FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg,
           (SELECT m.created_at FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg_at,
           d.content_md, d.experiences_json, d.citations_json
    FROM bot_groups g LEFT JOIN deliverable_versions d ON d.group_id = g.group_id AND d.version = g.current_version
    WHERE g.group_kind = 'task'
"""


def _is_user_admin(conn: Any, user_id: int) -> bool:
    row = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
    return bool(row and str(row["role"] or "").lower() == "admin")


def _extract_task_workspace(task: Any, *, is_admin: bool = False) -> dict[str, Any] | None:
    keys = set(task.keys()) if hasattr(task, "keys") else set()
    if "code_context_json" not in keys:
        return None
    ctx = _json_object(task["code_context_json"])
    raw = ctx.get("task_workspace")
    if not isinstance(raw, dict) or not raw.get("mode"):
        return None
    info = dict(raw)
    if not is_admin and info.get("mode") == "local_dir":
        info["work_dir"] = ""
        info["workspace_root"] = ""
    return info


def _format_task_summary(
    conn: Any,
    task: Any,
    *,
    is_admin: bool = False,
) -> dict[str, Any]:
    gid = str(task["group_id"])
    creator = int(task["creator_user_id"] or task["user_id"])
    approver = int(task["approver_user_id"] or task["user_id"])
    version = int(task["current_version"])
    stage = str(task["pipeline_stage"])
    latest = task if task["content_md"] is not None else None
    execution = _json_object(task["execution_json"]) or None
    if execution and stage == "exec_countdown":
        execution["countdown_left"] = min(
            int(execution["countdown_seconds"]),
            max(0, int(execution["countdown_until"]) - int(time.time())),
        )
    refs = conn.execute(
        """
        SELECT r.req_id, r.confirmed_by FROM project_requirements r
        WHERE r.status = 'active' AND (
            EXISTS (SELECT 1 FROM group_requirement_bindings b WHERE b.group_id = ? AND b.req_id = r.req_id)
            OR EXISTS (SELECT 1 FROM bot_group_citations c WHERE c.group_id = ? AND c.requirement_id = r.req_id)
        )
        """,
        (gid, gid),
    ).fetchall()
    authors = {int(r["confirmed_by"]) for r in refs}
    experience_snapshots = json.loads(task["experiences_json"] or "[]")
    authors.update(
        int(item["author_user_id"])
        for item in experience_snapshots
        if item.get("author_user_id") is not None
    )
    legacy_exp_ids = {
        str(item["exp_id"])
        for item in experience_snapshots
        if item.get("exp_id") and item.get("author_user_id") is None
    }
    if legacy_exp_ids:
        placeholders = ",".join("?" for _ in legacy_exp_ids)
        source_authors = conn.execute(
            f"SELECT COALESCE(author_user_id, reviewed_by, 1) AS author "
            f"FROM team_experiences WHERE exp_id IN ({placeholders})",
            tuple(sorted(legacy_exp_ids)),
        ).fetchall()
        authors.update(int(row["author"]) for row in source_authors)
    goal = str(task["goal"] or "")
    if goal.lstrip().startswith("{"):
        goal = str(_json_object(goal).get("goal") or "")
    preview = str(task["last_msg"] or "").replace("\n", " ")[:36] or "等待工作 AI 协同"
    if stage == "approved":
        preview = f"已验收通过 · v{version} 已锁定"
    elif stage == "paused":
        preview = "已暂停 · 可继续或补充说明"
    elif stage == "error" and task["error_message"]:
        preview = str(task["error_message"])
    approver_name = _person_name(conn, approver)
    return {
        "group_id": gid,
        "group_kind": "task",
        "controlled": bool(task["control_scope"]),
        "user_group_id": str(task["user_group_id"] or ""),
        "creator_user_id": creator,
        "creator_name": _person_name(conn, creator),
        "approver_user_id": approver,
        "approver_name": approver_name,
        "owner_user_id": approver,
        "owner_name": approver_name,
        "name": str(task["name"]),
        "project_id": str(task["project_id"]),
        "goal": goal,
        "pipeline_stage": stage,
        "error_message": str(task["error_message"]),
        "archived_at": task["archived_at"],
        "pipeline_roles": _parse_pipeline_roles(task),
        "revision_count": int(task["revision_count"]),
        "current_version": version,
        "collaborators": list_task_collaborators(conn, gid, task["user_group_id"]),
        "conflict": _json_object(task["conflict_json"]) or None,
        "execution": execution,
        "execution_plan": build_execution_plan(task, latest),
        "applied_author_ids": sorted(authors),
        "referenced_rules_count": len(refs),
        "code_source": format_task_code_source(task, is_admin=is_admin),
        "task_workspace": _extract_task_workspace(task, is_admin=is_admin),
        "preview": preview,
        "time_label": _hhmm(int(task["last_msg_at"] or task["created_at"])),
    }


def _load_task_detail_parts(
    conn: Any,
    selected_gid: str,
    active_group: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    agent_name_map: dict[str, str] = {
        "ai-planner": "规划 AI",
        "ai-executor": "执行 AI",
        "ai-checker": "检查 AI",
    }
    for ar in conn.execute("SELECT agent_id, name FROM agents").fetchall():
        agent_name_map[str(ar["agent_id"])] = str(ar["name"] or ar["agent_id"])
    if active_group:
        for pr in active_group.get("pipeline_roles") or []:
            agent_name_map[str(pr["agent_id"])] = str(pr["name"])

    v_rows = conn.execute(
        "SELECT * FROM deliverable_versions WHERE group_id = ? ORDER BY version DESC",
        (selected_gid,),
    ).fetchall()
    ver_list = [
        {
            "version": int(v["version"]),
            "title": str(v["title"]),
            "content_md": str(v["content_md"]),
            "content_hash": str(v["content_hash"]),
            "page_summary": str(v["page_summary"]),
            "input_doc_name": str(v["input_doc_name"]),
            "author_label": str(
                v["author_label"] or agent_name_map.get(str(v["author_agent_id"]), "工作 AI")
            ),
            "checker_verdict": (
                "self_fixed"
                if str(v["check_fixed"]).startswith("已自动补齐：")
                else "passed"
                if v["checker_verdict"] == "passed"
                else "pending"
            ),
            "check_fixed": str(v["check_fixed"]),
            "check_attention": str(v["check_attention"]),
            "checker_summary": str(v["checker_summary"]),
            "human_status": str(v["human_status"]),
            "human_comment": str(v["human_comment"] or ""),
            "citations": json.loads(v["citations_json"] or "[]"),
            "experiences": json.loads(v["experiences_json"] or "[]"),
            "time_label": _hhmm(int(v["created_at"] or 0)),
        }
        for v in v_rows
    ]

    m_rows = conn.execute(
        "SELECT * FROM bot_group_messages WHERE group_id = ? ORDER BY id ASC",
        (selected_gid,),
    ).fetchall()
    msg_list: list[dict[str, Any]] = []
    for m in m_rows:
        aid = str(m["agent_id"] or "")
        role = str(m["role"])
        slot = str(m["slot"])
        sender_id = None
        sender_name = "成员"
        if role == "user":
            if aid.startswith("user:"):
                parts = aid.split(":", 2)
                sender_name = parts[2] if len(parts) == 3 else "成员"
                sender_id = int(parts[1]) if parts[1].isdigit() else None
        elif aid in agent_name_map:
            sender_name = agent_name_map[aid]
        else:
            sender_name = aid or "工作 AI"

        msg_list.append(
            {
                "message_id": str(m["message_id"]),
                "role": role,
                "agent_id": aid,
                "slot": slot,
                "sender_name": sender_name,
                "sender_user_id": sender_id,
                "sender_role_title": _member_title(conn, sender_id, active_group["user_group_id"])
                if sender_id is not None
                else "",
                "text": str(m["text"]),
                "time_label": _hhmm(int(m["created_at"] or 0)),
            }
        )

    c_rows = conn.execute(
        """
        SELECT c.*, r.status AS req_status, r.version AS req_version, r.statement AS req_statement
        FROM bot_group_citations c
        LEFT JOIN project_requirements r ON r.req_id = c.requirement_id
        WHERE c.group_id = ?
        ORDER BY c.id ASC
        """,
        (selected_gid,),
    ).fetchall()
    cite_list = [
        {
            "msg_pk": int(c["source_msg_pk"]),
            "citation_code": f"#M-{c['source_msg_pk']}",
            "owner_user_id": int(c["owner_user_id"]),
            "owner_name": str(c["owner_name"] or "成员"),
            "quote_excerpt": str(c["req_statement"] or c["quote_excerpt"]),
            "requirement_id": str(c["requirement_id"] or ""),
            "requirement_status": str(c["req_status"] or "active"),
            "requirement_version": int(c["req_version"] or 1),
        }
        for c in c_rows
    ]

    bound = conn.execute(
        """
        SELECT r.* FROM project_requirements r JOIN group_requirement_bindings b ON r.req_id = b.req_id
        WHERE b.group_id = ? ORDER BY r.updated_at DESC, r.req_id
        """,
        (selected_gid,),
    ).fetchall()
    cited_req_ids = {citation["requirement_id"] for citation in cite_list}
    cite_list.extend(
        {
            "msg_pk": int(r["source_msg_pk"]),
            "citation_code": f"#{r['req_id']}",
            "owner_user_id": int(r["confirmed_by"]),
            "owner_name": str(r["confirmed_by_name"]),
            "quote_excerpt": str(r["statement"]),
            "requirement_id": str(r["req_id"]),
            "requirement_status": str(r["status"]),
            "requirement_version": int(r["version"]),
        }
        for r in bound
        if r["req_id"] not in cited_req_ids
    )
    stale_rows = conn.execute(
        "SELECT req_id FROM group_requirement_bindings WHERE group_id = ? AND stale_alerted = 1",
        (selected_gid,),
    ).fetchall()
    stale_req_ids = [str(r["req_id"]) for r in stale_rows]
    return ver_list, msg_list, cite_list, stale_req_ids


def _list_task_rows(
    db: DatabasePool,
    caller_user_id: int,
    team_id: str | None,
    *,
    include_archived: bool,
) -> list[dict[str, Any]]:
    scope, params = _team_scope(db, caller_user_id, team_id, "g.user_group_id", "g.user_id")
    sql = f"{_TASK_SELECT} AND {scope}"
    if not include_archived:
        sql += " AND g.archived_at IS NULL"
    sql += " ORDER BY g.created_at DESC, g.id DESC"
    with db.connect() as conn:
        is_admin = _is_user_admin(conn, caller_user_id)
        rows = conn.execute(sql, tuple(params)).fetchall()
        return [
            _format_task_summary(conn, row, is_admin=is_admin)
            for row in rows
            if task_scope_visible(caller_user_id, row)
        ]


def _board(
    db: DatabasePool,
    caller_user_id: int,
    team_id: str | None,
    *,
    include_archived: bool,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    teams = list_my_teams(db, caller_user_id)
    active_team = team_id or (str(teams[0]["team_id"]) if teams else None)
    users = list_demo_users(db, caller_user_id=caller_user_id, team_id=team_id)
    current_user = next((user for user in users if user["id"] == caller_user_id), None)
    if current_user is None:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    tasks = _list_task_rows(db, caller_user_id, team_id, include_archived=include_archived)
    request_scope, request_params = _team_scope(
        db, caller_user_id, team_id, "g.user_group_id", "g.user_id"
    )
    with db.connect() as conn:
        requests = _list_human_requests(
            conn, f"({request_scope}) AND g.archived_at IS NULL", tuple(request_params)
        )
    pending_collaborations = [
        task
        for task in tasks
        if task["pipeline_stage"] == "awaiting_human"
        and task["archived_at"] is None
        and any(
            item["user_id"] == caller_user_id and item["status"] != "confirmed"
            for item in task["collaborators"]
        )
    ]
    return (
        {
            "current_user": current_user,
            "active_team_id": active_team,
            "teams": teams,
            "demo_mode": demo_mode_enabled(),
            "llm_config": get_llm_config(db, mask_key=True),
            "tasks": tasks,
            "human_requests": requests,
            "pending_collaborations": pending_collaborations,
        },
        users,
    )


def list_team_tasks(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    include_archived: bool = False,
) -> dict[str, Any]:
    board, _ = _board(db, caller_user_id, team_id, include_archived=include_archived)
    return board


def has_task_access(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    team_id: str | None = None,
) -> bool:
    """Return True if ``caller_user_id`` still has team access to ``group_id``."""
    with db.connect() as conn:
        task = conn.execute(f"{_TASK_SELECT} AND g.group_id = ?", (group_id,)).fetchone()
        if task is None:
            return False
    try:
        resolved_team = _assert_group_team_access(db, caller_user_id, task)
    except OctopError:
        return False
    return not (team_id and resolved_team and resolved_team != team_id)


def _live_draft_for(group: dict[str, Any] | None) -> dict[str, Any] | None:
    if not group or group.get("pipeline_stage") not in ("planning", "executing", "checking"):
        return None
    return task_event_hub.get_draft_snapshot(str(group["group_id"]))


def _live_activity_for(group: dict[str, Any] | None) -> dict[str, Any] | None:
    if not group or group.get("pipeline_stage") not in ("planning", "executing", "checking"):
        return None
    return task_event_hub.get_activity_snapshot(str(group["group_id"]))


def get_task_detail(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    team_id: str | None = None,
) -> dict[str, Any]:
    with db.connect() as conn:
        task = conn.execute(f"{_TASK_SELECT} AND g.group_id = ?", (group_id,)).fetchone()
        if task is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        resolved_team = _assert_group_team_access(db, caller_user_id, task)
        if team_id and resolved_team and resolved_team != team_id:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        group = _format_task_summary(conn, task, is_admin=_is_user_admin(conn, caller_user_id))
        owner_uid = int(task["user_id"])
        group["pipeline_roles"] = _refresh_pipeline_roles(
            db,
            owner_uid,
            group["pipeline_roles"],
            team_id=resolved_team,
            exact_scope_owner_id=owner_uid,
        )
        versions, messages, citations, stale_ids = _load_task_detail_parts(conn, group_id, group)
        requests = list_human_requests(conn, group_id)
    return {
        "group": group,
        "group_messages": messages,
        "group_citations": citations,
        "stale_requirement_ids": stale_ids,
        "deliverable_versions": versions,
        "live_draft": _live_draft_for(group),
        "live_activity": _live_activity_for(group),
        "human_requests": requests,
        "team_experiences": list_team_experiences(
            db, caller_user_id=caller_user_id, team_id=team_id or resolved_team
        ),
    }


def list_team_requirements(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    project_id: str | None = None,
) -> list[dict[str, Any]]:
    req_scope, req_params = _team_scope(
        db, caller_user_id, team_id, "r.user_group_id", "r.confirmed_by"
    )
    task_scope, task_params = _team_scope(
        db, caller_user_id, team_id, "g.user_group_id", "g.user_id"
    )
    sql = f"""
        SELECT r.*, (
            SELECT COUNT(*) FROM bot_groups g
            WHERE g.group_kind = 'task' AND g.archived_at IS NULL AND {task_scope} AND (
                EXISTS (SELECT 1 FROM group_requirement_bindings b WHERE b.group_id = g.group_id AND b.req_id = r.req_id)
                OR EXISTS (SELECT 1 FROM bot_group_citations c WHERE c.group_id = g.group_id AND c.requirement_id = r.req_id)
            )
        ) AS used_task_count FROM project_requirements r WHERE {req_scope}
    """
    params = [*task_params, *req_params]
    if project_id and project_id != "all":
        sql += " AND r.project_id = ?"
        params.append(project_id)
    with db.connect() as conn:
        rows = conn.execute(
            sql + " ORDER BY r.updated_at DESC, r.req_id DESC", tuple(params)
        ).fetchall()
    return [
        {
            "req_id": str(r["req_id"]),
            "project_id": str(r["project_id"]),
            "source_thread_id": str(r["source_thread_id"]),
            "source_msg_pk": int(r["source_msg_pk"]),
            "title": str(r["title"]),
            "statement": str(r["statement"]),
            "status": str(r["status"]),
            "version": int(r["version"]),
            "confirmed_by": int(r["confirmed_by"]),
            "confirmed_by_name": str(r["confirmed_by_name"] or "成员"),
            "used_task_count": int(r["used_task_count"]),
        }
        for r in rows
    ]


def get_ai_team_overview(
    db: DatabasePool,
    caller_user_id: int,
    caller_name: str = "小李",
    group_id: str = "group_customer_a_spec",
) -> dict[str, Any]:
    return get_workspace_bundle(db, caller_user_id, group_id=group_id)


def get_workspace_bundle(
    db: DatabasePool,
    caller_user_id: int,
    *,
    group_id: str | None = None,
    team_id: str | None = None,
    include_threads: bool = True,
    include_archived: bool = False,
) -> dict[str, Any]:
    resolved_team_id = team_id
    if group_id and resolved_team_id is None:
        with db.connect() as conn:
            target_row = conn.execute(
                "SELECT user_group_id FROM bot_groups WHERE group_id = ? AND group_kind = 'task'",
                (group_id,),
            ).fetchone()
        if target_row is not None and target_row["user_group_id"]:
            candidate_team = str(target_row["user_group_id"])
            if any(str(t["team_id"]) == candidate_team for t in list_my_teams(db, caller_user_id)):
                resolved_team_id = candidate_team
    board, users = _board(db, caller_user_id, resolved_team_id, include_archived=include_archived)
    tasks = board["tasks"]
    selected: dict[str, Any] | None
    if group_id:
        selected = next((task for task in tasks if task["group_id"] == group_id), None)
        if selected is None:
            with db.connect() as conn:
                explicit_row = conn.execute(
                    f"{_TASK_SELECT} AND g.group_id = ?", (group_id,)
                ).fetchone()
                if explicit_row is not None:
                    try:
                        explicit_team = _assert_group_team_access(db, caller_user_id, explicit_row)
                    except OctopError:
                        explicit_team = None
                    else:
                        if (
                            not resolved_team_id
                            or not explicit_team
                            or explicit_team == resolved_team_id
                        ):
                            selected = _format_task_summary(
                                conn, explicit_row, is_admin=_is_user_admin(conn, caller_user_id)
                            )
    else:
        selected = tasks[0] if tasks else None
    versions: list[dict[str, Any]] = []
    messages: list[dict[str, Any]] = []
    citations: list[dict[str, Any]] = []
    stale_ids: list[str] = []
    human_requests = list(board["human_requests"])
    with db.connect() as conn:
        caller_is_admin = _is_user_admin(conn, caller_user_id)
        if selected:
            versions, messages, citations, stale_ids = _load_task_detail_parts(
                conn, selected["group_id"], selected
            )
            if selected.get("archived_at"):
                selected_reqs = list_human_requests(conn, selected["group_id"])
                seen_ids = {str(r["request_id"]) for r in human_requests}
                human_requests.extend(
                    r for r in selected_reqs if str(r["request_id"]) not in seen_ids
                )
    return {
        **board,
        "human_requests": human_requests,
        "group": selected,
        "users": users,
        "available_roles": list_available_roles(db, caller_user_id, team_id=resolved_team_id),
        "code_sources": list_code_sources(
            db, caller_user_id, team_id=resolved_team_id, is_admin=caller_is_admin
        ),
        "group_messages": messages,
        "group_citations": citations,
        "stale_requirement_ids": stale_ids,
        "deliverable_versions": versions,
        "live_draft": _live_draft_for(selected),
        "project_requirements": list_team_requirements(
            db, caller_user_id, team_id=resolved_team_id
        ),
        "team_experiences": list_team_experiences(
            db, caller_user_id=caller_user_id, team_id=resolved_team_id, limit=500
        ),
        "public_threads": list_team_public_threads(
            db, caller_user_id=caller_user_id, team_id=resolved_team_id
        )
        if include_threads
        else [],
    }
