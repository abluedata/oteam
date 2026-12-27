"""Persistent browser catalog. Runtime handles and raw input never belong here."""

from __future__ import annotations

from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts
from octop.infra.utils.ulid import new_ulid

Row = dict[str, Any]


class BrowserAccessRepo:
    def __init__(self, db: DatabasePool) -> None:
        self.db = db

    def private_session(self, uid: int, aid: str, tid: str) -> str | None:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT session_key FROM threads WHERE user_id=? AND agent_id=? AND thread_id=? "
                "AND channel_type='dashboard' AND visibility='private' AND contributed=0",
                (uid, aid, tid),
            ).fetchone()
            return str(row["session_key"]) if row else None

    def pages(self, uid: int, aid: str, pid: str | None = None) -> list[Row]:
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT p.page_id,p.name,p.url,p.resource,COALESCE(g.access,'deny') AS access,"
                "COALESCE(g.continuous,0) AS continuous,"
                "COALESCE(g.version,0) AS version FROM browser_pages p LEFT JOIN browser_grants g "
                "ON p.page_id=g.page_id AND g.user_id=? AND g.agent_id=? "
                + ("WHERE p.page_id=? " if pid is not None else "")
                + "ORDER BY p.id",
                (uid, aid, pid) if pid is not None else (uid, aid),
            ).fetchall()
            return [
                dict(r, continuous=r["access"] == "control" and r["continuous"] == 1) for r in rows
            ]

    def add_page(self, name: str, url: str, resource: str) -> str | None:
        pid = new_ulid()
        with self.db.transaction() as conn:
            created = conn.execute(
                "INSERT INTO browser_pages(page_id,name,url,resource) VALUES (?,?,?,?) "
                "ON CONFLICT(url,resource) DO NOTHING RETURNING page_id",
                (pid, name, url, resource),
            ).fetchone()
            return pid if created else None

    def grant(
        self, uid: int, aid: str, pid: str, access: str, actor: int, *, continuous: bool = False
    ) -> int | None:
        with self.db.transaction() as conn:
            row = conn.execute(
                "INSERT INTO browser_grants(user_id,agent_id,page_id,access,continuous) "
                "SELECT ?,?,?,?,? FROM browser_pages WHERE page_id=? "
                "ON CONFLICT(user_id,agent_id,page_id) DO UPDATE SET access=excluded.access,"
                "continuous=excluded.continuous,version=browser_grants.version+1 RETURNING version",
                (uid, aid, pid, access, int(access == "control" and continuous is True), pid),
            ).fetchone()
            if not row:
                return None
            version = int(row["version"])
            self._event(conn, actor, aid, "grant", "ok", version, 0)
            return version

    @staticmethod
    def _event(
        conn: Any, uid: int, aid: str, action: str, status: str, version: int, duration: int
    ) -> None:
        conn.execute(
            "INSERT INTO browser_action_events(user_id,agent_id,action,status,policy_version,duration_ms,created_at) "
            "VALUES(?,?,?,?,?,?,?)",
            (uid, aid, action, status, version, duration, now_ts()),
        )

    def event(
        self, uid: int, aid: str, action: str, status: str, version: int, duration: int
    ) -> None:
        with self.db.transaction() as conn:
            self._event(conn, uid, aid, action, status, version, duration)

    def events(self, uid: int, aid: str) -> list[Row]:
        with self.db.connect() as conn:
            return [
                dict(r)
                for r in conn.execute(
                    "SELECT action,status,created_at,policy_version,duration_ms "
                    "FROM browser_action_events WHERE user_id=? AND agent_id=? ORDER BY id DESC LIMIT 100",
                    (uid, aid),
                ).fetchall()
            ]
