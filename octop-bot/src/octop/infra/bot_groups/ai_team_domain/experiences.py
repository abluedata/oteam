"""Team Experience candidate extraction, isolated review/publish, and disable lifecycle."""

from __future__ import annotations

import json
from collections import Counter
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import AiTeamInputError, _now, _task_row, _user_display_name
from .isolation import (
    _assert_group_team_access,
    _assert_team_member,
    _resolve_active_team_id,
    _team_scope,
    same_team_user_ids,
)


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
                author_user_id = COALESCE(author_user_id, ?),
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
                caller_user_id,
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
        row = conn.execute("SELECT * FROM team_experiences WHERE exp_id = ?", (exp_id,)).fetchone()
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
    scope, params = _team_scope(
        db,
        caller_user_id,
        team_id,
        "COALESCE(e.user_group_id, bg.user_group_id)",
        "COALESCE(bg.user_id, e.reviewed_by, e.author_user_id)",
    )
    sql = f"""
        SELECT e.*, COALESCE(NULLIF(u.display_name, ''), u.username, '') AS author_name
        FROM team_experiences e
        LEFT JOIN bot_groups bg ON bg.group_id = e.source_group_id
        LEFT JOIN users u ON u.id = COALESCE(e.author_user_id, e.reviewed_by, 1)
        WHERE {scope}
    """
    if status and status != "all":
        sql += " AND e.status = ?"
        params.append(status)
    if project_id and project_id != "all":
        sql += " AND e.project_id = ?"
        params.append(project_id)
    sql += " ORDER BY e.updated_at DESC, e.exp_id DESC LIMIT ? OFFSET ?"
    scope, task_params = _team_scope(db, caller_user_id, team_id, "g.user_group_id", "g.user_id")
    with db.connect() as conn:
        rows = conn.execute(sql, (*params, limit, offset)).fetchall()
        snapshots = conn.execute(
            f"""
            SELECT d.experiences_json FROM deliverable_versions d JOIN bot_groups g ON g.group_id = d.group_id
            WHERE d.version = g.current_version AND g.group_kind = 'task' AND g.archived_at IS NULL
            AND {scope}
            """,
            tuple(task_params),
        ).fetchall()
    counts: Counter[str] = Counter()
    for task in snapshots:
        counts.update(
            {
                str(item["exp_id"])
                for item in json.loads(task["experiences_json"] or "[]")
                if item.get("exp_id")
            }
        )
    out = [
        {
            "exp_id": str(e["exp_id"]),
            "project_id": str(e["project_id"]),
            "user_group_id": str(e["user_group_id"] or "")
            if "user_group_id" in set(e.keys())
            else "",
            "title": str(e["title"]),
            "applicable_when": str(e["applicable_when"]),
            "not_applicable_when": str(e["not_applicable_when"]),
            "action_steps": str(e["action_steps"]),
            "source_group_id": str(e["source_group_id"] or ""),
            "source_revision_note": str(e["source_revision_note"] or ""),
            "status": str(e["status"]),
            "version": int(e["version"]),
            "reviewed_by_name": str(e["reviewed_by_name"] or ""),
            "author_user_id": int(e["author_user_id"] or e["reviewed_by"] or 1),
            "author_name": str(e["author_name"]),
            "used_task_count": counts[str(e["exp_id"])],
        }
        for e in rows
    ]
    return out


def create_team_experience(
    db: DatabasePool,
    *,
    caller_user_id: int,
    title: str,
    statement: str,
    project_id: str | None = None,
    source_group_id: str | None = None,
    team_id: str | None = None,
) -> dict[str, Any]:
    title, statement = title.strip(), statement.strip()
    if not title or not statement:
        raise AiTeamInputError("请填写经验标题与内容")
    exp_id = f"E-{new_ulid().lower()}"
    name = _user_display_name(db, caller_user_id)
    now = _now()
    team = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    with db.transaction() as conn:
        if source_group_id:
            group = _task_row(conn, db, source_group_id, caller_user_id)
            task_team = _assert_group_team_access(db, caller_user_id, group)
            if team_id and team_id != task_team:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            team = task_team
            project_id = project_id or str(group["project_id"])
        project_id = project_id or "default"
        conn.execute(
            """
            INSERT INTO team_experiences(exp_id, project_id, user_group_id, title, applicable_when,
                not_applicable_when, action_steps, source_group_id, reviewed_by, reviewed_by_name,
                author_user_id, status, created_at, published_at, updated_at)
            VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, 'published', ?, ?, ?)
            """,
            (
                exp_id,
                project_id,
                team,
                title,
                title,
                statement,
                source_group_id,
                caller_user_id,
                name,
                caller_user_id,
                now,
                now,
                now,
            ),
        )
    return {
        "exp_id": exp_id,
        "project_id": project_id,
        "user_group_id": team,
        "title": title,
        "applicable_when": title,
        "not_applicable_when": "",
        "action_steps": statement,
        "source_group_id": source_group_id or "",
        "source_revision_note": "",
        "status": "published",
        "version": 1,
        "reviewed_by_name": name,
        "author_user_id": caller_user_id,
        "author_name": name,
        "used_task_count": 0,
    }
