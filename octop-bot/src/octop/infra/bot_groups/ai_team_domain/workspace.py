"""Workspace bundle aggregation and split lightweight read endpoints."""

from __future__ import annotations

import json
import os
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .common import _hhmm
from .experiences import list_team_experiences
from .isolation import (
    _assert_group_team_access,
    _initial,
    _job_title,
    _parse_pipeline_roles,
    list_available_roles,
    list_demo_users,
    list_my_teams,
    same_team_user_ids,
)
from .llm import get_llm_config
from .threads import list_my_ai_threads, list_team_public_threads


def _demo_enabled() -> bool:
    return os.environ.get("OCTOP_DEMO_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


def _batch_owner_names(conn: Any, user_ids: set[int]) -> dict[int, str]:
    if not user_ids:
        return {}
    ph = ",".join("?" for _ in user_ids)
    rows = conn.execute(
        f"SELECT id, display_name, username FROM users WHERE id IN ({ph})",
        tuple(sorted(user_ids)),
    ).fetchall()
    return {
        int(r["id"]): str(r["display_name"] or r["username"] or f"成员-{r['id']}")
        for r in rows
    }


def _format_task_summary(t: Any, owner_names: dict[int, str]) -> dict[str, Any]:
    stage = str(t["pipeline_stage"] or "awaiting_human")
    gid_str = str(t["group_id"])
    cur_v = int(t["current_version"] or 0)
    last_msg_text = str(t["last_msg"] or "").replace("\n", " ")
    if stage == "approved":
        preview_text = f"已验收通过 · v{cur_v} 已锁定"
    elif stage == "halted":
        preview_text = "已触发熔断 · 待人工接管"
    else:
        preview_text = last_msg_text[:36] if last_msg_text else "等待工作 AI 协同"
    t_roles = _parse_pipeline_roles(t)
    t_keys = set(t.keys()) if hasattr(t, "keys") else set()
    owner_uid = int(t["user_id"])
    return {
        "group_id": gid_str,
        "group_kind": "task",
        "user_group_id": str(t["user_group_id"] or "") if "user_group_id" in t_keys else "",
        "owner_user_id": owner_uid,
        "owner_name": owner_names.get(owner_uid, f"成员-{owner_uid}"),
        "name": str(t["name"]),
        "project_id": str(t["project_id"] or "default"),
        "pipeline_stage": stage,
        "halt_reason": str(t["halt_reason"] or "") if "halt_reason" in t_keys else "",
        "archived_at": (
            int(t["archived_at"])
            if ("archived_at" in t_keys and t["archived_at"] is not None)
            else None
        ),
        "pipeline_roles": t_roles,
        "revision_count": int(t["revision_count"] or 0),
        "max_revisions": int(t["max_revisions"] or 2),
        "budget_used_cents": int(t["budget_used_cents"] or 0),
        "budget_limit_cents": int(t["budget_limit_cents"] or 2500),
        "current_version": cur_v,
        "preview": preview_text,
        "time_label": _hhmm(int(t["last_msg_at"] or t["created_at"])),
    }


def _load_task_detail_parts(
    conn: Any,
    selected_gid: str,
    active_group: dict[str, Any] | None,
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
            "checker_verdict": str(v["checker_verdict"]),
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
        sender_name = "成员"
        if role == "user":
            if aid.startswith("user:"):
                parts = aid.split(":", 2)
                sender_name = parts[2] if len(parts) == 3 else "成员"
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
            "owner_name": str(c["owner_name"] or "成员"),
            "quote_excerpt": str(c["req_statement"] or c["quote_excerpt"]),
            "requirement_id": str(c["requirement_id"] or ""),
            "requirement_status": str(c["req_status"] or "active"),
            "requirement_version": int(c["req_version"] or 1),
        }
        for c in c_rows
    ]

    stale_rows = conn.execute(
        "SELECT req_id FROM group_requirement_bindings WHERE group_id = ? AND stale_alerted = 1",
        (selected_gid,),
    ).fetchall()
    stale_req_ids = [str(r["req_id"]) for r in stale_rows]
    return ver_list, msg_list, cite_list, stale_req_ids


def list_team_tasks(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    include_archived: bool = False,
) -> dict[str, Any]:
    """Lightweight task board listing without full deliverable markdown or thread histories."""
    teams = list_my_teams(db, caller_user_id)
    active_team_id: str | None = team_id or (teams[0]["team_id"] if teams else None)
    team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    placeholders = ",".join("?" for _ in team_users)

    with db.connect() as conn:
        u_row = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.role,
                   COALESCE(g.name, '独立用户') AS team_name
            FROM users u
            LEFT JOIN user_group_member m ON m.user_id = u.id
            LEFT JOIN user_group g ON g.user_group_id = m.user_group_id
            WHERE u.id = ?
            """,
            (caller_user_id,),
        ).fetchone()
        if u_row is None:
            raise OctopError(ErrorCode.NOT_FOUND, "user not found")

        task_sql = """
            SELECT g.*,
                   (SELECT m.text FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg,
                   (SELECT m.created_at FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg_at
            FROM bot_groups g
            WHERE COALESCE(g.group_kind, 'task') = 'task'
        """
        if not include_archived:
            task_sql += " AND g.archived_at IS NULL"
        if team_id:
            task_sql += f" AND (g.user_group_id = ? OR (g.user_group_id IS NULL AND g.user_id IN ({placeholders})))"
            task_params: list[Any] = [team_id, *team_users]
        else:
            task_sql += f" AND g.user_id IN ({placeholders})"
            task_params = list(team_users)
        task_sql += " ORDER BY g.created_at DESC, g.id DESC"
        task_rows = conn.execute(task_sql, tuple(task_params)).fetchall()
        owner_names = _batch_owner_names(conn, {int(t["user_id"]) for t in task_rows})

    tasks = [_format_task_summary(t, owner_names) for t in task_rows]
    cur_name = str(u_row["display_name"] or u_row["username"])
    cur_username = str(u_row["username"])
    active_team_name = (
        next((t["name"] for t in teams if t["team_id"] == active_team_id), None)
        or str(u_row["team_name"])
    )
    return {
        "current_user": {
            "id": int(u_row["id"]),
            "username": cur_username,
            "display_name": cur_name,
            "job_title": _job_title(cur_username, str(u_row["role"] or "")),
            "team_name": active_team_name,
            "initial": _initial(cur_name),
        },
        "active_team_id": active_team_id,
        "teams": teams,
        "demo_mode": _demo_enabled(),
        "llm_config": get_llm_config(db, mask_key=True),
        "tasks": tasks,
    }


def get_task_detail(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    team_id: str | None = None,
) -> dict[str, Any]:
    """Return full detail for a single deliverable task (for SSE incremental updates & drill-down)."""
    with db.connect() as conn:
        g_row = conn.execute(
            """
            SELECT g.*,
                   (SELECT m.text FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg,
                   (SELECT m.created_at FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg_at
            FROM bot_groups g
            WHERE g.group_id = ? AND COALESCE(g.group_kind, 'task') = 'task'
            """,
            (group_id,),
        ).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        resolved_team = _assert_group_team_access(db, caller_user_id, g_row)
        if team_id and resolved_team and resolved_team != team_id:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        owner_names = _batch_owner_names(conn, {int(g_row["user_id"])})
        active_group = _format_task_summary(g_row, owner_names)
        ver_list, msg_list, cite_list, stale_req_ids = _load_task_detail_parts(
            conn, group_id, active_group
        )
    task_exps = list_team_experiences(
        db, caller_user_id=caller_user_id, team_id=team_id or resolved_team
    )
    return {
        "group": active_group,
        "group_messages": msg_list,
        "group_citations": cite_list,
        "stale_requirement_ids": stale_req_ids,
        "deliverable_versions": ver_list,
        "team_experiences": task_exps,
    }


def list_team_requirements(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    project_id: str | None = None,
) -> list[dict[str, Any]]:
    """List confirmed project requirements strictly scoped to the caller's team."""
    team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    placeholders = ",".join("?" for _ in team_users)
    params: list[Any] = []
    if team_id:
        scope = f"(user_group_id = ? OR (user_group_id IS NULL AND confirmed_by IN ({placeholders})))"
        params.extend([team_id, *team_users])
    else:
        scope = f"confirmed_by IN ({placeholders})"
        params.extend(team_users)
    sql = f"SELECT * FROM project_requirements WHERE {scope}"
    if project_id and project_id != "all":
        sql += " AND project_id = ?"
        params.append(project_id)
    sql += " ORDER BY updated_at DESC"
    with db.connect() as conn:
        rows = conn.execute(sql, tuple(params)).fetchall()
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
    """Return the complete live DB-backed state for the active user, team & active task."""
    teams = list_my_teams(db, caller_user_id)
    active_team_id: str | None = team_id or (teams[0]["team_id"] if teams else None)
    team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    placeholders = ",".join("?" for _ in team_users)

    with db.connect() as conn:
        u_row = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.role,
                   COALESCE(g.name, '独立用户') AS team_name
            FROM users u
            LEFT JOIN user_group_member m ON m.user_id = u.id
            LEFT JOIN user_group g ON g.user_group_id = m.user_group_id
            WHERE u.id = ?
            """,
            (caller_user_id,),
        ).fetchone()
        if u_row is None:
            if not _demo_enabled():
                raise OctopError(ErrorCode.NOT_FOUND, "user not found")
            from .demo_seed import ensure_demo_seeded

            ensure_demo_seeded(db, 1, "小李")
            caller_user_id = 1
            teams = list_my_teams(db, caller_user_id)
            active_team_id = team_id or (teams[0]["team_id"] if teams else None)
            team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
            placeholders = ",".join("?" for _ in team_users)
            u_row = conn.execute(
                """
                SELECT u.id, u.username, u.display_name, u.role,
                       COALESCE(g.name, '独立用户') AS team_name
                FROM users u
                LEFT JOIN user_group_member m ON m.user_id = u.id
                LEFT JOIN user_group g ON g.user_group_id = m.user_group_id
                WHERE u.id = ?
                """,
                (caller_user_id,),
            ).fetchone()

        task_sql = """
            SELECT g.*,
                   (SELECT m.text FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg,
                   (SELECT m.created_at FROM bot_group_messages m WHERE m.group_id = g.group_id ORDER BY m.id DESC LIMIT 1) AS last_msg_at
            FROM bot_groups g
            WHERE COALESCE(g.group_kind, 'task') = 'task'
        """
        if not include_archived:
            task_sql += " AND g.archived_at IS NULL"
        if team_id:
            task_sql += f" AND (g.user_group_id = ? OR (g.user_group_id IS NULL AND g.user_id IN ({placeholders})))"
            task_params: list[Any] = [team_id, *team_users]
        else:
            task_sql += f" AND g.user_id IN ({placeholders})"
            task_params = list(team_users)
        task_sql += " ORDER BY g.created_at DESC, g.id DESC"
        task_rows = conn.execute(task_sql, tuple(task_params)).fetchall()
        owner_names = _batch_owner_names(conn, {int(t["user_id"]) for t in task_rows})
        tasks = [_format_task_summary(t, owner_names) for t in task_rows]

        selected_gid = group_id
        if not selected_gid or not any(t["group_id"] == selected_gid for t in tasks):
            selected_gid = tasks[0]["group_id"] if tasks else None

        active_group = next((t for t in tasks if t["group_id"] == selected_gid), None)

        ver_list: list[dict[str, Any]] = []
        msg_list: list[dict[str, Any]] = []
        cite_list: list[dict[str, Any]] = []
        stale_req_ids: list[str] = []
        if selected_gid:
            ver_list, msg_list, cite_list, stale_req_ids = _load_task_detail_parts(
                conn, selected_gid, active_group
            )

    req_list = list_team_requirements(db, caller_user_id, team_id=team_id)
    exp_list = list_team_experiences(db, caller_user_id=caller_user_id, team_id=team_id, limit=500)

    cur_name = str(u_row["display_name"] or u_row["username"])
    cur_username = str(u_row["username"])
    active_team_name = (
        next((t["name"] for t in teams if t["team_id"] == active_team_id), None)
        or str(u_row["team_name"])
    )
    return {
        "current_user": {
            "id": int(u_row["id"]),
            "username": cur_username,
            "display_name": cur_name,
            "job_title": _job_title(cur_username, str(u_row["role"] or "")),
            "team_name": active_team_name,
            "initial": _initial(cur_name),
        },
        "active_team_id": active_team_id,
        "teams": teams,
        "available_roles": list_available_roles(db, caller_user_id, team_id=team_id),
        "demo_mode": _demo_enabled(),
        "users": list_demo_users(db, caller_user_id=caller_user_id, team_id=team_id),
        "llm_config": get_llm_config(db, mask_key=True),
        "tasks": tasks,
        "group": active_group,
        "group_messages": msg_list,
        "group_citations": cite_list,
        "stale_requirement_ids": stale_req_ids,
        "deliverable_versions": ver_list,
        "project_requirements": req_list,
        "team_experiences": exp_list,
        "my_ai_threads": list_my_ai_threads(db, caller_user_id=caller_user_id) if include_threads else [],
        "public_threads": (
            list_team_public_threads(db, caller_user_id=caller_user_id, team_id=team_id)
            if include_threads
            else []
        ),
    }
