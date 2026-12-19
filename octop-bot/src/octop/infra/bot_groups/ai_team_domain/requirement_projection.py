"""Read projections for project requirements in a team scope."""

from __future__ import annotations

from typing import Any

from octop.infra.db.pool import DatabasePool

from .isolation import _team_scope
from .task_projection import SOURCE_VISIBLE, task_visibility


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
    with db.connect() as conn:
        visible, extra = task_visibility(conn, caller_user_id)
    sql = f"""
        SELECT r.*, (
            SELECT COUNT(*) FROM bot_groups g
            WHERE g.group_kind = 'task' AND g.archived_at IS NULL AND {task_scope} AND {visible} AND (
                EXISTS (SELECT 1 FROM group_requirement_bindings b WHERE b.group_id = g.group_id AND b.req_id = r.req_id)
                OR EXISTS (SELECT 1 FROM bot_group_citations c WHERE c.group_id = g.group_id AND c.requirement_id = r.req_id)
            )
        ) AS used_task_count FROM project_requirements r WHERE {req_scope}
              AND (r.confirmed_by=? OR {SOURCE_VISIBLE})
    """
    params = [*task_params, *extra, *req_params, caller_user_id]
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
