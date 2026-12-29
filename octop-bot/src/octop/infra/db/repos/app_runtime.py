"""Transactional storage for shared app records and administrator grants."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts


@dataclass(frozen=True)
class AppRecord:
    id: str
    pk: int
    revision: int
    content: str
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> AppRecord:
        return cls(row["record_id"], row["id"], row["revision"], row["content"], row["updated_at"])


@dataclass(frozen=True)
class RuntimeScope:
    app_id: str
    version: int
    policy_revision: int

    def key(self, table: str) -> tuple[str, int, str]:
        return self.app_id, int(self.version == 0), table


_SCOPE = "app_id = ? AND draft = ? AND table_name = ?"


class AppRuntimeRepo:
    def __init__(self, db: DatabasePool):
        self._db = db

    def _lock(self, conn: Any, scope: RuntimeScope) -> bool:
        # Serialize grants, releases and quota checks on the parent row. SQLite
        # transactions already use BEGIN IMMEDIATE.
        lock = " FOR UPDATE" if self._db.dialect == "postgresql" else ""
        row = conn.execute(
            "SELECT version, paused FROM workspace_apps WHERE app_id = ?" + lock,
            (scope.app_id,),
        ).fetchone()
        if not row or (scope.version and (row["paused"] or row["version"] != scope.version)):
            return False
        current = conn.execute(
            "SELECT revision FROM workspace_app_access WHERE app_id = ?", (scope.app_id,)
        ).fetchone()
        return bool((current["revision"] if current else 0) == scope.policy_revision)

    def access(self, app_id: str) -> DbRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_app_access WHERE app_id = ?", (app_id,)
            ).fetchone()
            return dict(row) if row else None

    def configure(
        self, scope: RuntimeScope, policy: str, endpoint: str, credential: str | None, interval: int
    ) -> bool:
        with self._db.transaction() as conn:
            if not self._lock(conn, scope):
                return False
            previous = conn.execute(
                "SELECT endpoint FROM workspace_app_access WHERE app_id = ?", (scope.app_id,)
            ).fetchone()
            if previous and previous["endpoint"] != endpoint:
                # Old credentials and snapshots must never follow a new endpoint.
                conn.execute(
                    "DELETE FROM workspace_app_records WHERE app_id=? AND table_name='source'",
                    (scope.app_id,),
                )
            conn.execute(
                """INSERT INTO workspace_app_access
                (app_id,revision,policy,endpoint,credential,interval_minutes,next_run)
                VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(app_id) DO UPDATE SET revision=excluded.revision,
                policy=excluded.policy, endpoint=excluded.endpoint, credential=excluded.credential,
                interval_minutes=excluded.interval_minutes, next_run=excluded.next_run,
                last_run=0, last_status=''""",
                (
                    scope.app_id,
                    scope.policy_revision + 1,
                    policy,
                    endpoint,
                    credential,
                    interval,
                    now_ts() + interval * 60,
                ),
            )
            return True

    def records(
        self, scope: RuntimeScope, table: str, after: str, limit: int
    ) -> list[AppRecord] | None:
        # Read the policy revision and the rows from one SQL snapshot. A NULL
        # record means an empty table, no parent row means the grant has expired.
        app_id, draft, name = scope.key(table)
        with self._db.connect() as conn:
            rows = conn.execute(
                """SELECT r.* FROM workspace_apps a
                LEFT JOIN workspace_app_access p ON p.app_id=a.app_id
                LEFT JOIN workspace_app_records r ON r.app_id=a.app_id
                    AND r.draft=? AND r.table_name=? AND r.record_id>?
                WHERE a.app_id=? AND COALESCE(p.revision,0)=?
                    AND (?=0 OR (a.version=? AND a.paused=0))
                ORDER BY r.record_id LIMIT ?""",
                (
                    draft,
                    name,
                    after,
                    app_id,
                    scope.policy_revision,
                    scope.version,
                    scope.version,
                    limit,
                ),
            ).fetchall()
        if not rows:
            return None
        return map_rows(rows, AppRecord) if rows[0]["record_id"] else []

    def mutate(
        self,
        scope: RuntimeScope,
        table: str,
        user_id: int,
        record_id: str,
        revision: int,
        content: str | None,
        *,
        tracking_key: str | None,
        max_rows: int,
        max_total: int,
    ) -> AppRecord | Literal["deleted", "full", "changed"]:
        key = scope.key(table)
        with self._db.transaction() as conn:
            if not self._lock(conn, scope):
                return "changed"
            if content is None:
                count = conn.execute(
                    "DELETE FROM workspace_app_records WHERE "
                    + _SCOPE
                    + " AND record_id = ? AND revision = ?",
                    (*key, record_id, revision),
                ).rowcount
                return "deleted" if count else "changed"
            # The parent lock serializes two members promoting the same row.
            if (
                tracking_key
                and conn.execute(
                    "SELECT 1 FROM workspace_app_records WHERE "
                    + _SCOPE
                    + " AND tracking_key = ? AND record_id <> ? LIMIT 1",
                    (*key, tracking_key, record_id),
                ).fetchone()
            ):
                return "changed"
            if not revision:
                total = conn.execute(
                    """SELECT COUNT(*) AS n, SUM(CASE WHEN table_name = ? THEN 1 ELSE 0 END) AS n_table
                       FROM workspace_app_records WHERE app_id = ? AND draft = ?
                       AND table_name <> 'source'""",
                    (table, key[0], key[1]),
                ).fetchone()
                if total["n"] >= max_total or (total["n_table"] or 0) >= max_rows:
                    return "full"
                conn.execute(
                    """INSERT INTO workspace_app_records
                        (app_id,draft,table_name,record_id,content,tracking_key,updated_by,updated_at)
                        VALUES (?,?,?,?,?,?,?,?)""",
                    (*key, record_id, content, tracking_key, user_id, now_ts()),
                )
            elif not conn.execute(
                """UPDATE workspace_app_records SET content=?, tracking_key=?, revision=revision+1,
                    updated_by=?,updated_at=? WHERE """
                + _SCOPE
                + " AND record_id = ? AND revision = ?",
                (content, tracking_key, user_id, now_ts(), *key, record_id, revision),
            ).rowcount:
                return "changed"
            return AppRecord.from_row(
                conn.execute(
                    "SELECT * FROM workspace_app_records WHERE record_id = ?",
                    (record_id,),
                ).fetchone()
            )

    def due(self, now: int) -> list[RuntimeScope]:
        with self._db.connect() as conn:
            rows = conn.execute(
                """SELECT a.app_id,a.version,p.revision FROM workspace_app_access p
                JOIN workspace_apps a ON p.app_id = a.app_id
                WHERE p.interval_minutes > 0 AND p.next_run <= ? AND a.paused=0
                AND a.version>0 AND a.audience='internal' ORDER BY p.next_run LIMIT 20""",
                (now,),
            ).fetchall()
        return [RuntimeScope(r["app_id"], r["version"], r["revision"]) for r in rows]

    def claim_sync(self, scope: RuntimeScope, now: int, *, scheduled: bool) -> bool:
        with self._db.transaction() as conn:
            if not self._lock(conn, scope):
                return False
            due = " AND interval_minutes > 0 AND next_run <= ?" if scheduled else ""
            return bool(
                conn.execute(
                    """UPDATE workspace_app_access SET next_run = ? + 60 * interval_minutes,
                   last_run = ?, last_status='running' WHERE app_id = ? AND endpoint <> ''
                   AND last_run <= ?"""
                    + due,
                    (now, now, scope.app_id, now - 30, *([now] if scheduled else [])),
                ).rowcount
            )

    def finish_sync(
        self, scope: RuntimeScope, started: int, rows: list[tuple[str, str]] | None
    ) -> bool:
        with self._db.transaction() as conn:
            if (
                not self._lock(conn, scope)
                or not conn.execute(
                    """UPDATE workspace_app_access SET last_status = ?
                   WHERE app_id = ? AND last_run = ? AND last_status='running'""",
                    ("ok" if rows is not None else "failed", scope.app_id, started),
                ).rowcount
            ):
                return False
            if rows is not None:
                conn.execute(
                    "DELETE FROM workspace_app_records WHERE " + _SCOPE, scope.key("source")
                )
                for key, content in rows:
                    conn.execute(
                        """INSERT INTO workspace_app_records
                        (app_id,draft,table_name,record_id,content,updated_at)
                        VALUES (?,?,?,?,?,?)""",
                        (*scope.key("source"), key, content, started),
                    )
            return True
