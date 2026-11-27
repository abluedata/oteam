"""Team Experience candidate extraction, isolated review/publish, and disable lifecycle."""

from __future__ import annotations

from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _now
from .isolation import _assert_team_member, same_team_user_ids


def extract_experience_candidate(
    db: DatabasePool,
    *,
    project_id: str,
    source_group_id: str,
    source_revision_note: str,
    title: str,
    applicable_when: str,
    not_applicable_when: str,
    action_steps: str,
    exp_id: str | None = None,
    user_group_id: str | None = None,
) -> dict[str, Any]:
    ts = _now()
    resolved_team_id = user_group_id
    with db.transaction() as conn:
        if resolved_team_id is None and source_group_id:
            g_row = conn.execute(
                "SELECT user_group_id FROM bot_groups WHERE group_id = ?",
                (source_group_id,),
            ).fetchone()
            if g_row is not None and g_row["user_group_id"]:
                resolved_team_id = str(g_row["user_group_id"])

        if exp_id is None:
            new_exp_id = f"E-{new_ulid().lower()[-10:]}"
            conn.execute(
                """
                INSERT INTO team_experiences(
                  exp_id, project_id, user_group_id, title, applicable_when, not_applicable_when,
                  action_steps, source_group_id, source_revision_note,
                  status, version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', 1, ?, ?)
                """,
                (
                    new_exp_id,
                    project_id,
                    resolved_team_id,
                    title,
                    applicable_when,
                    not_applicable_when,
                    action_steps,
                    source_group_id,
                    source_revision_note,
                    ts,
                    ts,
                ),
            )
            final_exp_id = new_exp_id
        else:
            final_exp_id = exp_id
            conn.execute(
                """
                INSERT INTO team_experiences(
                  exp_id, project_id, user_group_id, title, applicable_when, not_applicable_when,
                  action_steps, source_group_id, source_revision_note,
                  status, version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', 1, ?, ?)
                ON CONFLICT(exp_id) DO UPDATE SET
                  user_group_id = COALESCE(excluded.user_group_id, team_experiences.user_group_id),
                  title = excluded.title,
                  applicable_when = excluded.applicable_when,
                  not_applicable_when = excluded.not_applicable_when,
                  action_steps = excluded.action_steps,
                  source_revision_note = excluded.source_revision_note,
                  updated_at = excluded.updated_at
                """,
                (
                    final_exp_id,
                    project_id,
                    resolved_team_id,
                    title,
                    applicable_when,
                    not_applicable_when,
                    action_steps,
                    source_group_id,
                    source_revision_note,
                    ts,
                    ts,
                ),
            )
    return {
        "exp_id": final_exp_id,
        "project_id": project_id,
        "user_group_id": resolved_team_id,
        "title": title,
        "applicable_when": applicable_when,
        "not_applicable_when": not_applicable_when,
        "action_steps": action_steps,
        "source_group_id": source_group_id,
        "source_revision_note": source_revision_note,
        "status": "candidate",
        "version": 1,
    }


def _check_experience_team_access(db: DatabasePool, caller_user_id: int, exp_row: Any) -> None:
    row_keys = set(exp_row.keys()) if hasattr(exp_row, "keys") else set()
    exp_team_id = str(exp_row["user_group_id"] or "") if "user_group_id" in row_keys else ""
    if exp_team_id:
        _assert_team_member(db, caller_user_id, exp_team_id)
        return

    src_gid = exp_row["source_group_id"]
    rev_by = exp_row["reviewed_by"]
    allowed_owner: int | None = None
    if src_gid:
        with db.connect() as conn:
            g = conn.execute(
                "SELECT user_id, user_group_id FROM bot_groups WHERE group_id = ?",
                (src_gid,),
            ).fetchone()
            if g is not None:
                if g["user_group_id"]:
                    _assert_team_member(db, caller_user_id, str(g["user_group_id"]))
                    return
                allowed_owner = int(g["user_id"])
    if allowed_owner is None and rev_by is not None:
        allowed_owner = int(rev_by)
    if allowed_owner is None:
        # Fail closed on orphan experiences with no resolvable team or owner
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    if allowed_owner not in same_team_user_ids(db, caller_user_id):
        raise OctopError.localized(ErrorCode.FORBIDDEN)


def publish_experience(
    db: DatabasePool,
    *,
    caller_user_id: int,
    caller_name: str,
    exp_id: str,
    title: str | None = None,
    applicable_when: str | None = None,
    not_applicable_when: str | None = None,
    action_steps: str | None = None,
) -> dict[str, Any]:
    ts = _now()
    with db.connect() as conn:
        row = conn.execute(
            "SELECT * FROM team_experiences WHERE exp_id = ?",
            (exp_id,),
        ).fetchone()
    if row is None:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    _check_experience_team_access(db, caller_user_id, row)
    with db.transaction() as conn:
        new_title = title if title is not None else str(row["title"])
        new_app = applicable_when if applicable_when is not None else str(row["applicable_when"])
        new_not_app = (
            not_applicable_when
            if not_applicable_when is not None
            else str(row["not_applicable_when"])
        )
        new_steps = action_steps if action_steps is not None else str(row["action_steps"])
        new_version = (
            int(row["version"])
            if str(row["status"]) in ("candidate", "disabled")
            else int(row["version"]) + 1
        )
        conn.execute(
            """
            UPDATE team_experiences
            SET title = ?, applicable_when = ?, not_applicable_when = ?, action_steps = ?,
                status = 'published', version = ?, reviewed_by = ?, reviewed_by_name = ?,
                published_at = ?, updated_at = ?
            WHERE exp_id = ?
            """,
            (
                new_title,
                new_app,
                new_not_app,
                new_steps,
                new_version,
                caller_user_id,
                caller_name,
                ts,
                ts,
                exp_id,
            ),
        )
    return {
        "exp_id": exp_id,
        "title": new_title,
        "applicable_when": new_app,
        "not_applicable_when": new_not_app,
        "action_steps": new_steps,
        "status": "published",
        "version": new_version,
        "reviewed_by": caller_user_id,
        "reviewed_by_name": caller_name,
        "published_at": ts,
    }


def disable_experience(
    db: DatabasePool,
    *,
    caller_user_id: int,
    exp_id: str,
) -> dict[str, Any]:
    ts = _now()
    with db.connect() as conn:
        row = conn.execute(
            "SELECT * FROM team_experiences WHERE exp_id = ?", (exp_id,)
        ).fetchone()
    if row is None:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    _check_experience_team_access(db, caller_user_id, row)
    with db.transaction() as conn:
        conn.execute(
            "UPDATE team_experiences SET status = 'disabled', updated_at = ? WHERE exp_id = ?",
            (ts, exp_id),
        )
    return {
        "exp_id": exp_id,
        "status": "disabled",
        "version": int(row["version"]),
    }


def list_team_experiences(
    db: DatabasePool,
    *,
    caller_user_id: int,
    team_id: str | None = None,
    status: str | None = None,
    project_id: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[dict[str, Any]]:
    team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    ph = ",".join("?" for _ in team_users)
    params: list[Any] = []
    if team_id:
        scope_clause = (
            f"(e.user_group_id = ? OR (e.user_group_id IS NULL AND (bg.user_group_id = ? "
            f"OR (bg.user_group_id IS NULL AND (COALESCE(bg.user_id, -1) IN ({ph}) OR COALESCE(e.reviewed_by, -1) IN ({ph}))))))"
        )
        params.extend([team_id, team_id, *team_users, *team_users])
    else:
        scope_clause = f"(COALESCE(bg.user_id, -1) IN ({ph}) OR COALESCE(e.reviewed_by, -1) IN ({ph}))"
        params.extend([*team_users, *team_users])

    sql = f"""
        SELECT DISTINCT e.*
        FROM team_experiences e
        LEFT JOIN bot_groups bg ON bg.group_id = e.source_group_id
        WHERE {scope_clause}
    """
    if status and status != "all":
        sql += " AND e.status = ?"
        params.append(status)
    if project_id and project_id != "all":
        sql += " AND e.project_id = ?"
        params.append(project_id)
    sql += " ORDER BY e.updated_at DESC, e.exp_id DESC"
    with db.connect() as conn:
        rows = conn.execute(sql, tuple(params)).fetchall()
    out = [
        {
            "exp_id": str(e["exp_id"]),
            "project_id": str(e["project_id"]),
            "user_group_id": str(e["user_group_id"] or "") if "user_group_id" in set(e.keys()) else "",
            "title": str(e["title"]),
            "applicable_when": str(e["applicable_when"]),
            "not_applicable_when": str(e["not_applicable_when"]),
            "action_steps": str(e["action_steps"]),
            "source_group_id": str(e["source_group_id"] or ""),
            "source_revision_note": str(e["source_revision_note"] or ""),
            "status": str(e["status"]),
            "version": int(e["version"]),
            "reviewed_by_name": str(e["reviewed_by_name"] or ""),
        }
        for e in rows
    ]
    safe_offset = max(0, int(offset))
    safe_limit = max(1, min(500, int(limit)))
    return out[safe_offset : safe_offset + safe_limit]
