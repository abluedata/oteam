"""Workspace app catalog, review snapshots and app-scoped data."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts


@dataclass(frozen=True)
class WorkspaceAppRow:
    id: str
    pk: int
    owner_id: int
    author: str
    title: str
    brief: str
    audience: Literal["internal", "external"]
    template: str
    version: int
    pending_version: int
    last_version: int
    policy: str
    policy_revision: int
    paused: bool
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> WorkspaceAppRow:
        return cls(
            id=row["app_id"],
            pk=row["id"],
            owner_id=row["owner_id"],
            author=row["author"],
            title=row["title"],
            brief=row["brief"],
            audience=row["audience"],
            template=row["template"],
            version=row["version"],
            pending_version=row["pending_version"],
            last_version=row["last_version"],
            policy=row["policy"],
            policy_revision=row["policy_revision"],
            paused=bool(row["paused"]),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


@dataclass(frozen=True)
class AppEventRow:
    id: str
    pk: int
    message: str
    resolved: bool
    created_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> AppEventRow:
        return cls(
            row["event_id"], row["id"], row["message"], bool(row["resolved"]), row["created_at"]
        )


_SELECT = """
SELECT a.*, COALESCE(p.policy, '{}') AS policy, COALESCE(p.revision, 0) AS policy_revision,
       COALESCE(NULLIF(u.display_name, ''), u.username) AS author
FROM workspace_apps a JOIN users u ON u.id = a.owner_id
LEFT JOIN workspace_app_access p ON p.app_id = a.app_id
"""
_INBOX_HAS_ROOM = """(SELECT COUNT(*) FROM workspace_app_events
                      WHERE app_id = ? AND resolved = 0) < 100"""


class WorkspaceAppRepo:
    def __init__(self, db: DatabasePool):
        self._db = db

    def create(
        self, *, app_id: str, owner_id: int, title: str, brief: str, audience: str, template: str
    ) -> None:
        now = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                """INSERT INTO workspace_apps
                   (app_id,owner_id,title,brief,audience,template,created_at,updated_at)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (app_id, owner_id, title, brief, audience, template, now, now),
            )

    def list_visible(self, user_id: int, *, admin: bool) -> list[WorkspaceAppRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                _SELECT
                + """ WHERE a.owner_id = ? OR ? = 1 OR (a.version > 0 AND a.paused = 0)
                              ORDER BY a.updated_at DESC, a.id DESC""",
                (user_id, int(admin)),
            ).fetchall()
        return map_rows(rows, WorkspaceAppRow)

    def get(self, app_id: str) -> WorkspaceAppRow | None:
        with self._db.connect() as conn:
            row = conn.execute(_SELECT + " WHERE a.app_id = ?", (app_id,)).fetchone()
        return WorkspaceAppRow.from_row(row) if row else None

    def draft_owners(self) -> list[tuple[int, str]]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT owner_id, app_id FROM workspace_apps ORDER BY owner_id, id"
            ).fetchall()
        return [(int(row["owner_id"]), str(row["app_id"])) for row in rows]

    def touch(self, app_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE workspace_apps SET updated_at = ? WHERE app_id = ?", (now_ts(), app_id)
            )

    def submit(self, app_id: str, last_version: int, html: str) -> bool:
        now = now_ts()
        version = last_version + 1
        with self._db.transaction() as conn:
            changed = conn.execute(
                """UPDATE workspace_apps SET last_version = ?, pending_version = ?, updated_at = ?
                   WHERE app_id = ? AND last_version = ? AND pending_version = 0""",
                (version, version, now, app_id, last_version),
            ).rowcount
            if not changed:
                return False
            conn.execute(
                """INSERT INTO workspace_app_versions(app_id, version, html, decision, created_at)
                   VALUES (?, ?, ?, 'pending', ?)""",
                (app_id, version, html, now),
            )
        return True

    def _lock_app(self, conn: Any, app_id: str) -> DbRow | None:
        # Capacity checks and release decisions need a fresh snapshot AFTER
        # acquiring the same parent lock. SQLite uses BEGIN IMMEDIATE.
        lock = " FOR UPDATE" if self._db.dialect == "postgresql" else ""
        row: DbRow | None = conn.execute(
            "SELECT version, paused FROM workspace_apps WHERE app_id = ?" + lock, (app_id,)
        ).fetchone()
        return row

    def _access_matches(self, conn: Any, app_id: str, revision: int | None) -> bool:
        if revision is None:
            return True
        if not self._lock_app(conn, app_id):
            return False
        current = conn.execute(
            "SELECT revision FROM workspace_app_access WHERE app_id = ?", (app_id,)
        ).fetchone()
        return bool((current["revision"] if current else 0) == revision)

    def decide(
        self,
        app_id: str,
        version: int,
        decision: str,
        note: str,
        *,
        policy_revision: int | None = None,
    ) -> bool:
        with self._db.transaction() as conn:
            if not self._access_matches(conn, app_id, policy_revision):
                return False
            changed = conn.execute(
                """UPDATE workspace_apps SET pending_version = 0, updated_at = ?,
                       version = CASE WHEN ? = 'approved' THEN ? ELSE version END
                   WHERE app_id = ? AND pending_version = ? AND pending_version > 0""",
                (now_ts(), decision, version, app_id, version),
            ).rowcount
            if not changed:
                return False
            conn.execute(
                """UPDATE workspace_app_versions SET decision = ?, note = ?
                   WHERE app_id = ? AND version = ?""",
                (decision, note, app_id, version),
            )
        return True

    def set_paused(
        self, app_id: str, version: int, paused: bool, *, policy_revision: int | None = None
    ) -> bool:
        with self._db.transaction() as conn:
            if not self._access_matches(conn, app_id, policy_revision):
                return False
            return bool(
                conn.execute(
                    """UPDATE workspace_apps SET paused = ?, updated_at = ?
                   WHERE app_id = ? AND version = ? AND version > 0 AND paused <> ?""",
                    (int(paused), now_ts(), app_id, version, int(paused)),
                ).rowcount
            )

    def history(self, app_id: str) -> list[DbRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                """SELECT version, decision, note, created_at FROM workspace_app_versions
                   WHERE app_id = ? ORDER BY version DESC""",
                (app_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def snapshot(self, app_id: str, version: int) -> str | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT html FROM workspace_app_versions WHERE app_id = ? AND version = ?",
                (app_id, version),
            ).fetchone()
        return str(row["html"]) if row else None

    def delete(self, app_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM workspace_apps WHERE app_id = ?", (app_id,))

    def _document(self, conn: Any, app: WorkspaceAppRow, user_id: int) -> str | None:
        # Empty content is a valid first read. No parent means the version
        # or grant used to authorize this request is no longer current.
        row = conn.execute(
            """SELECT d.content FROM workspace_apps a
            LEFT JOIN workspace_app_access p ON p.app_id = a.app_id
            LEFT JOIN workspace_app_documents d ON d.app_id = a.app_id AND d.user_id = ?
            WHERE a.app_id = ? AND a.version = ? AND a.paused = ?
              AND COALESCE(p.revision, 0) = ?""",
            (user_id, app.id, app.version, int(app.paused), app.policy_revision),
        ).fetchone()
        return str(row["content"] or "") if row else None

    def read_document(self, app: WorkspaceAppRow, user_id: int) -> str | None:
        with self._db.connect() as conn:
            return self._document(conn, app, user_id)

    def write_document(
        self, app: WorkspaceAppRow, user_id: int, content: str, *, expected: str | None
    ) -> bool:
        with self._db.transaction() as conn:
            # First saves have no document row to lock. Serialize them with
            # changes to access and publishing, including legacy PUTs.
            if not self._lock_app(conn, app.id):
                return False
            current = self._document(conn, app, user_id)
            if current is None:
                return False
            if current == content:
                return True
            if expected is not None and current != expected:
                return False
            conn.execute(
                """INSERT INTO workspace_app_documents(app_id, user_id, content) VALUES (?, ?, ?)
                   ON CONFLICT(app_id, user_id) DO UPDATE SET content = excluded.content""",
                (app.id, user_id, content),
            )
            return True

    def receive(
        self, app_id: str, event_id: str, message: str, version: int
    ) -> Literal["ok", "full", "missing", "changed"]:
        with self._db.transaction() as conn:
            app = self._lock_app(conn, app_id)
            if not app or app["paused"] or not app["version"]:
                return "missing"
            # A lost receipt can be retried even if the inbox subsequently filled
            # or its owner marked this submission as handled.
            previous = conn.execute(
                "SELECT message FROM workspace_app_events WHERE app_id = ? AND event_id = ?",
                (app_id, event_id),
            ).fetchone()
            if previous:
                return "ok" if previous["message"] == message else "changed"
            if app["version"] != version:
                return "changed"
            saved = conn.execute(
                """INSERT INTO workspace_app_events(app_id, event_id, message, created_at)
                   SELECT ?, ?, ?, ? WHERE """
                + _INBOX_HAS_ROOM,
                (app_id, event_id, message, now_ts(), app_id),
            ).rowcount
            return "ok" if saved else "full"

    def events(self, app_id: str, *, resolved: bool) -> list[AppEventRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                """SELECT * FROM workspace_app_events WHERE app_id = ? AND resolved = ?
                   ORDER BY id DESC LIMIT 100""",
                (app_id, int(resolved)),
            ).fetchall()
        return map_rows(rows, AppEventRow)

    def resolve(
        self, app_id: str, event_id: str, resolved: bool
    ) -> Literal["ok", "missing", "full"]:
        with self._db.transaction() as conn:
            if not self._lock_app(conn, app_id):
                return "missing"
            changed = conn.execute(
                """UPDATE workspace_app_events SET resolved = ?
                   WHERE app_id = ? AND event_id = ? AND (? = 1 OR resolved = 0 OR """
                + _INBOX_HAS_ROOM
                + ")",
                (int(resolved), app_id, event_id, int(resolved), app_id),
            ).rowcount
            if changed:
                return "ok"
            exists = conn.execute(
                "SELECT 1 FROM workspace_app_events WHERE app_id = ? AND event_id = ?",
                (app_id, event_id),
            ).fetchone()
            return "full" if exists else "missing"
