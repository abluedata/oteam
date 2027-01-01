"""Visibility and provenance for the legacy task board's read-only projections."""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime
from typing import Any

from octop.infra.run_control.journal import State

from .common import _now, server_zoneinfo, task_module_allowed, task_module_user_ids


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
    eligible = task_module_user_ids(
        conn, {r["user_id"] for r in rows if r["status"] != "confirmed"}
    )
    out: dict[str, list[Any]] = {gid: [] for gid in group_ids}
    for row in rows:
        if row["status"] == "confirmed" or row["user_id"] in eligible:
            out[str(row["group_id"])].append(row)
    return out


def handoff_versions(messages: list[Any], versions: list[Any]) -> dict[str, int]:
    """Prefer committed turn IDs. Older tasks can be matched only when the whole sequence agrees."""
    known: dict[str, int] = {}
    legacy: dict[str, int] = {}
    for row in messages:
        if not row["slot"].endswith(":executor"):
            continue
        request_id = str(row["request_id"])
        if row["handoff_version"] is not None:
            known[request_id] = int(row["handoff_version"])
        elif row["finished"]:
            legacy[request_id] = int(row["created_at"])
    bound = set(known.values())
    remaining = [v for v in reversed(versions) if v["version"] not in bound]
    if len(legacy) != len(remaining):
        return known
    inferred: dict[str, int] = {}
    previous = 0
    for (request_id, created_at), version in zip(legacy.items(), remaining, strict=True):
        if not previous <= created_at <= int(version["created_at"]):
            return known
        previous = int(version["created_at"])
        inferred[request_id] = int(version["version"])
    return {**known, **inferred}


def load_task_detail_parts(
    conn: Any,
    selected_gid: str,
    active_group: dict[str, Any],
    resolve_member_title: Callable[[Any, int, str | None], str],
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

    tz = server_zoneinfo()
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
            "time_label": datetime.fromtimestamp(int(v["created_at"] or 0), tz=tz).strftime(
                "%H:%M"
            ),
        }
        for v in v_rows
    ]

    if active_group["controlled"]:
        citations = controlled_citations(conn, selected_gid, ver_list)
        return ver_list, [], citations, []

    m_rows = conn.execute(
        """SELECT m.*, h.version AS handoff_version, t.finished, t.lease_until
           FROM bot_group_messages m
           JOIN bot_group_turns t ON t.group_id=m.group_id AND t.request_id=m.request_id
           LEFT JOIN deliverable_handoffs h ON h.group_id=m.group_id AND h.request_id=m.request_id
           WHERE m.group_id=? ORDER BY m.id ASC""",
        (selected_gid,),
    ).fetchall()
    handoffs = handoff_versions(m_rows, v_rows)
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
                "sender_role_title": resolve_member_title(
                    conn, sender_id, active_group["user_group_id"]
                )
                if sender_id is not None
                else "",
                "text": str(m["text"]),
                "time_label": datetime.fromtimestamp(int(m["created_at"] or 0), tz=tz).strftime(
                    "%H:%M"
                ),
            }
        )

        if slot.endswith(":executor"):
            number = handoffs.get(str(m["request_id"]))
            if number is not None:
                msg_list[-1]["handoff_version"] = number
            elif not m["finished"] and m["lease_until"] > _now():
                msg_list[-1]["handoff_active"] = True

    cite_list, stale_req_ids = legacy_citations(conn, selected_gid)
    return ver_list, msg_list, cite_list, stale_req_ids
