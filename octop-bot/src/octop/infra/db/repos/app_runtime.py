"""Transactional storage for shared app records and administrator grants."""

from __future__ import annotations

import hashlib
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
class BoardSnapshot:
    stamps: dict[str, str]
    tables: dict[str, list[AppRecord]]
    last_status: str
    last_run: int


@dataclass(frozen=True)
class RuntimeScope:
    app_id: str
    version: int
    policy_revision: int

    def key(self, table: str) -> tuple[str, int, str]:
        return self.app_id, int(self.version == 0), table


SYNC_COOLDOWN_SECONDS = 30
_SCOPE = "app_id = ? AND draft = ? AND table_name = ?"
_BOARD = """
    FROM workspace_apps a
    LEFT JOIN workspace_app_access p ON p.app_id=a.app_id
    LEFT JOIN workspace_app_records r ON r.app_id=a.app_id
        AND r.draft=? AND r.table_name IN (?, ?, ?)
    WHERE a.app_id=? AND COALESCE(p.revision,0)=?
        AND (?=0 OR (a.version=? AND a.paused=0))"""


def _stamp(row: DbRow) -> str:
    if not row["total"]:
        return ""
    # Do not expose the shared surrogate key to API clients.
    values = f"{row['total']}:{row['latest']}:{row['revisions']}"
    return hashlib.sha256(values.encode()).hexdigest()


def _table_stamp(conn: Any, key: tuple[str, int, str]) -> str:
    return _stamp(
        conn.execute(
            """SELECT COUNT(id) AS total, MAX(id) AS latest, SUM(revision) AS revisions
               FROM workspace_app_records WHERE """
            + _SCOPE,
            key,
        ).fetchone()
    )


def _has_space(
    conn: Any, key: tuple[str, int, str], count: int, max_rows: int, max_total: int
) -> bool:
    total = conn.execute(
        """SELECT COUNT(*) AS n, SUM(CASE WHEN table_name = ? THEN 1 ELSE 0 END) AS n_table
           FROM workspace_app_records WHERE app_id = ? AND draft = ?
           AND table_name <> 'source'""",
        (key[2], key[0], key[1]),
    ).fetchone()
    return bool(total["n"] + count <= max_total and (total["n_table"] or 0) + count <= max_rows)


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
                """SELECT endpoint,credential,interval_minutes,next_run,last_run,last_status
                FROM workspace_app_access WHERE app_id = ?""",
                (scope.app_id,),
            ).fetchone()
            next_run = now_ts() + interval * 60
            last_run, last_status = 0, ""
            # An unchanged endpoint may return a different tenant's rows after
            # a credential reset. Omitted credentials reuse the stored value.
            if (
                previous
                and previous["endpoint"] == endpoint
                and previous["credential"] == credential
            ):
                if previous["interval_minutes"] == interval:
                    next_run = previous["next_run"]
                last_run = previous["last_run"]
                # A prior revision can no longer finish a running sync.
                last_status = (
                    "failed" if previous["last_status"] == "running" else previous["last_status"]
                )
            elif previous:
                conn.execute(
                    "DELETE FROM workspace_app_records WHERE app_id=? AND table_name='source'",
                    (scope.app_id,),
                )
            conn.execute(
                """INSERT INTO workspace_app_access
                (app_id,revision,policy,endpoint,credential,interval_minutes,next_run,last_run,last_status)
                VALUES (?,?,?,?,?,?,?,?,?)
                ON CONFLICT(app_id) DO UPDATE SET revision=excluded.revision,
                policy=excluded.policy, endpoint=excluded.endpoint, credential=excluded.credential,
                interval_minutes=excluded.interval_minutes, next_run=excluded.next_run,
                last_run=excluded.last_run, last_status=excluded.last_status""",
                (
                    scope.app_id,
                    scope.policy_revision + 1,
                    policy,
                    endpoint,
                    credential,
                    interval,
                    next_run,
                    last_run,
                    last_status,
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

    def board_changes(
        self, scope: RuntimeScope, table: str, *, source: bool, known: dict[str, str] | None
    ) -> BoardSnapshot | None:
        app_id, draft, name = scope.key(table)
        args = (
            draft,
            name,
            "events" if not draft and (known is None or "events" in known) else name,
            "source" if source and (known is None or "source" in known) else name,
            app_id,
            scope.policy_revision,
            scope.version,
            scope.version,
        )
        with self._db.connect() as conn:
            # An idle poll needs only counters. A removed table has no stamp,
            # which tells the reader to clear its previous rows.
            if known is None or any(known.values()):
                counts = conn.execute(
                    """SELECT r.table_name, COUNT(r.id) AS total, MAX(r.id) AS latest,
                              SUM(r.revision) AS revisions, p.last_status, p.last_run"""
                    + _BOARD
                    + " GROUP BY r.table_name, p.last_status, p.last_run",
                    args,
                ).fetchall()
                if not counts:
                    return None
                stamps = {r["table_name"]: _stamp(r) for r in counts if r["table_name"]}
                if known is None or all(known[k] == v for k, v in stamps.items()):
                    return BoardSnapshot(
                        stamps, {}, counts[0]["last_status"] or "", counts[0]["last_run"] or 0
                    )

            # A writer may have committed since the counter check. Derive
            # every returned stamp from the same authorized SELECT as its rows.
            rows = conn.execute(
                "SELECT r.id, r.table_name, r.record_id, r.revision, r.content, r.updated_at,"
                " p.last_status, p.last_run" + _BOARD + " ORDER BY r.table_name, r.record_id",
                args,
            ).fetchall()
        if not rows:
            return None
        tables: dict[str, list[AppRecord]] = {}
        for row in rows:
            if row["table_name"]:
                tables.setdefault(row["table_name"], []).append(AppRecord.from_row(row))
        stamps = {
            key: _stamp(
                {
                    "total": len(records),
                    "latest": max(r.pk for r in records),
                    "revisions": sum(r.revision for r in records),
                }
            )
            for key, records in tables.items()
        }
        changed = {key: data for key, data in tables.items() if stamps[key] != known[key]}
        return BoardSnapshot(
            stamps, changed, rows[0]["last_status"] or "", rows[0]["last_run"] or 0
        )

    def import_records(
        self,
        scope: RuntimeScope,
        table: str,
        user_id: int,
        expected: dict[str, str],
        rows: list[tuple[str, str]],
        *,
        max_rows: int,
        max_total: int,
    ) -> Literal["saved", "full", "changed"]:
        key = scope.key(table)
        with self._db.transaction() as conn:
            if not self._lock(conn, scope):
                return "changed"
            # Deduplication in the preview includes visible event and source rows.
            # Check each input under the same lock as the batch write.
            for name, stamp in expected.items():
                if _table_stamp(conn, scope.key(name)) != stamp:
                    return "changed"
            if not _has_space(conn, key, len(rows), max_rows, max_total):
                return "full"
            now = now_ts()
            conn.executemany(
                """INSERT INTO workspace_app_records
                   (app_id,draft,table_name,record_id,content,updated_by,updated_at)
                   VALUES (?,?,?,?,?,?,?)""",
                [(*key, record_id, content, user_id, now) for record_id, content in rows],
            )
            return "saved"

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
        expected_feed: tuple[str, str] | None = None,
        max_rows: int,
        max_total: int,
        retryable: bool = False,
        recover_only: bool = False,
    ) -> AppRecord | Literal["deleted", "full", "changed", "existing", "missing"]:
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
            if retryable and not revision:
                original = conn.execute(
                    "SELECT * FROM workspace_app_records WHERE " + _SCOPE + " AND record_id = ?",
                    (*key, record_id),
                ).fetchone()
                if original:
                    if (
                        original["updated_by"] == user_id
                        and original["revision"] == 1
                        and original["content"] == content
                    ):
                        return AppRecord.from_row(original)
                    return "existing"
            if recover_only:
                # No receipt can mean either a failed insert or a later deletion.
                return "missing"
            # A newly authorized reader must never inherit a previous snapshot
            # via an in-flight copy. Compare under the sync/configuration lock.
            if expected_feed:
                feed, stamp = expected_feed
                if _table_stamp(conn, scope.key(feed)) != stamp:
                    return "changed"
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
                if not _has_space(conn, key, 1, max_rows, max_total):
                    return "full"
                conn.execute(
                    """INSERT INTO workspace_app_records
                        (app_id,draft,table_name,record_id,content,tracking_key,updated_by,updated_at)
                        VALUES (?,?,?,?,?,?,?,?)""",
                    (*key, record_id, content, tracking_key, user_id, now_ts()),
                )
            elif not conn.execute(
                """UPDATE workspace_app_records SET content=?, revision=revision+1,
                    updated_by=?,updated_at=? WHERE """
                + _SCOPE
                + " AND record_id = ? AND revision = ? AND COALESCE(tracking_key,'') = ?",
                (content, user_id, now_ts(), *key, record_id, revision, tracking_key or ""),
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
                    (
                        now,
                        now,
                        scope.app_id,
                        now - SYNC_COOLDOWN_SECONDS,
                        *([now] if scheduled else []),
                    ),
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
