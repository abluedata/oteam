"""Visibility and provenance for the legacy task board's read-only projections."""

from __future__ import annotations

from typing import Any

from octop.infra.run_control.journal import State

from .common import _now, task_module_allowed


def task_visibility(conn: Any, caller: int) -> tuple[str, tuple[int | str, ...]]:
    """Project boards exclude the owner's separate personal assistant space."""
    if not task_module_allowed(conn, caller):
        return "g.control_scope=''", ()
    return (
        """(g.control_scope='' OR (g.creator_user_id=? AND NOT EXISTS (
             SELECT 1 FROM organization_goals og
             JOIN organization_workspaces ow ON ow.workspace_id=og.workspace_id
             WHERE og.group_id=g.group_id AND ow.scope_key=?
           )) OR (g.user_group_id IS NOT NULL
             AND (g.control_scope='workspace' OR (g.control_scope='task' AND g.approver_user_id=?))))""",
        (caller, f"xiao-o:{caller}", caller),
    )


def add_controlled_counts(
    conn: Any, caller: int, scope: str, params: list[Any], counts: dict[int, int]
) -> None:
    visible, extra = task_visibility(conn, caller)
    rows = conn.execute(
        f"""SELECT r.state_json FROM bot_groups g
            JOIN organization_goals o ON o.group_id=g.group_id AND o.revoked_at IS NULL
            JOIN control_runs r ON r.target_id=g.group_id AND r.current_run=1
            WHERE r.computer_id='local' AND r.target_type='team_task'
              AND g.archived_at IS NULL AND g.control_scope<>''
              AND {scope} AND {visible}""",
        (*params, *extra),
    ).fetchall()
    now = _now()
    for row in rows:
        view = State.model_validate_json(row["state_json"]).view
        if view.status == "waiting":
            for item in view.pending:
                if not item.expires_at or item.expires_at > now:
                    counts[item.assignee_id] = counts.get(item.assignee_id, 0) + 1


# A stored quotation is not a grant. Check the current thread, source author and human message.
SOURCE_VISIBLE = """(
    (r.source_thread_id='' AND r.source_msg_pk=0) OR EXISTS (
        SELECT 1 FROM threads t
        LEFT JOIN thread_messages m ON m.thread_id=t.thread_id AND m.id=r.source_msg_pk
        WHERE t.thread_id=r.source_thread_id AND t.user_id=r.confirmed_by
          AND t.project_id=r.project_id AND t.user_group_id=r.user_group_id AND t.visibility='public'
          AND (r.source_msg_pk=0 OR LOWER(TRIM(m.role)) IN ('user','human'))
    )
)"""


def current_bindings(conn: Any, group_id: str) -> list[Any]:
    rows = conn.execute(
        f"""SELECT r.* FROM project_requirements r
            JOIN group_requirement_bindings b ON b.req_id=r.req_id
            JOIN bot_groups g ON g.group_id=b.group_id
            WHERE b.group_id=? AND b.stale_alerted=0 AND b.bound_version=r.version
              AND r.status='active' AND g.project_id=r.project_id
              AND ((g.user_group_id=r.user_group_id AND {SOURCE_VISIBLE})
                OR (g.user_group_id IS NULL AND r.user_group_id IS NULL AND r.confirmed_by=g.user_id))
            ORDER BY r.updated_at DESC, r.req_id""",
        (group_id,),
    ).fetchall()
    return list(rows)


def controlled_citations(
    conn: Any, group_id: str, versions: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    bound = current_bindings(conn, group_id)
    allowed = {(r["req_id"], r["version"]) for r in bound}
    for version in versions:
        version["citations"] = [
            item
            for item in version["citations"]
            if (item.get("req_id"), item.get("version")) in allowed
        ]
    return _bound_citations(bound, set())


def legacy_citations(conn: Any, selected_gid: str) -> tuple[list[dict[str, Any]], list[str]]:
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
    cited_req_ids = {str(citation["requirement_id"]) for citation in cite_list}
    cite_list.extend(_bound_citations(bound, cited_req_ids))
    stale_rows = conn.execute(
        "SELECT req_id FROM group_requirement_bindings WHERE group_id = ? AND stale_alerted = 1",
        (selected_gid,),
    ).fetchall()
    stale_req_ids = [str(r["req_id"]) for r in stale_rows]
    return cite_list, stale_req_ids


def _bound_citations(bound: list[Any], cited_req_ids: set[str]) -> list[dict[str, Any]]:
    return [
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
    ]


def batch_legacy_task_refs(conn: Any, group_ids: list[str]) -> dict[str, list[Any]]:
    if not group_ids:
        return {}
    ph = ",".join("?" for _ in group_ids)
    rows = conn.execute(
        f"""
        SELECT b.group_id, r.req_id, r.confirmed_by
        FROM group_requirement_bindings b
        JOIN project_requirements r ON r.req_id = b.req_id
        WHERE b.group_id IN ({ph}) AND r.status = 'active'
        UNION
        SELECT c.group_id, r.req_id, r.confirmed_by
        FROM bot_group_citations c
        JOIN project_requirements r ON r.req_id = c.requirement_id
        WHERE c.group_id IN ({ph}) AND r.status = 'active'
        """,
        (*group_ids, *group_ids),
    ).fetchall()
    out: dict[str, list[Any]] = {gid: [] for gid in group_ids}
    for row in rows:
        out.setdefault(str(row["group_id"]), []).append(row)
    return out


def batch_exp_authors(conn: Any, exp_ids: set[str]) -> dict[str, int]:
    if not exp_ids:
        return {}
    ph = ",".join("?" for _ in exp_ids)
    rows = conn.execute(
        f"SELECT exp_id, COALESCE(author_user_id, reviewed_by, 1) AS author "
        f"FROM team_experiences WHERE exp_id IN ({ph})",
        tuple(sorted(exp_ids)),
    ).fetchall()
    return {str(row["exp_id"]): int(row["author"]) for row in rows}


def batch_collaborator_rows(conn: Any, group_ids: list[str]) -> dict[str, list[Any]]:
    if not group_ids:
        return {}
    ph = ",".join("?" for _ in group_ids)
    rows = conn.execute(
        f"""
        SELECT c.*, u.username, u.display_name, u.role, m.role_title
        FROM task_collaborators c
        JOIN bot_groups g ON g.group_id = c.group_id
        JOIN users u ON u.id = c.user_id
        LEFT JOIN user_group_member m
          ON m.user_id = c.user_id AND m.user_group_id = g.user_group_id
        WHERE c.group_id IN ({ph})
        ORDER BY c.group_id, c.created_at, c.user_id
        """,
        tuple(group_ids),
    ).fetchall()
    out: dict[str, list[Any]] = {gid: [] for gid in group_ids}
    for row in rows:
        out.setdefault(str(row["group_id"]), []).append(row)
    return out
