"""Persistent browser catalog. Runtime handles and raw input never belong here."""

from __future__ import annotations

import json
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts
from octop.infra.utils.ulid import new_ulid

Row = dict[str, Any]


class BrowserAccessRepo:
    def __init__(self, db: DatabasePool) -> None:
        self.db = db

    def pages(self, uid: int, aid: str, pid: str | None = None) -> list[Row]:
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT p.page_id,p.name,p.url,p.resource,COALESCE(g.access,'deny') AS access,"
                "COALESCE(g.version,0) AS version FROM browser_pages p LEFT JOIN browser_grants g "
                "ON p.page_id=g.page_id AND g.user_id=? AND g.agent_id=? "
                + ("WHERE p.page_id=? " if pid is not None else "")
                + "ORDER BY p.id",
                (uid, aid, pid) if pid is not None else (uid, aid),
            ).fetchall()
            return [dict(r) for r in rows]

    def add_page(self, name: str, url: str, resource: str) -> str | None:
        pid = new_ulid()
        with self.db.transaction() as conn:
            created = conn.execute(
                "INSERT INTO browser_pages(page_id,name,url,resource) VALUES (?,?,?,?) "
                "ON CONFLICT(url,resource) DO NOTHING RETURNING page_id",
                (pid, name, url, resource),
            ).fetchone()
            return pid if created else None

    def grant(self, uid: int, aid: str, pid: str, access: str, actor: int) -> int | None:
        with self.db.transaction() as conn:
            row = conn.execute(
                "INSERT INTO browser_grants(user_id,agent_id,page_id,access) "
                "SELECT ?,?,?,? FROM browser_pages WHERE page_id=? "
                "ON CONFLICT(user_id,agent_id,page_id) DO UPDATE SET access=excluded.access,"
                "version=browser_grants.version+1 RETURNING version",
                (uid, aid, pid, access, pid),
            ).fetchone()
            if not row:
                return None
            version = int(row["version"])
            self._event(conn, actor, aid, "grant", "ok", version, 0)
            return version

    def shortcuts(self, uid: int, sid: str | None = None, *, history: bool = False) -> list[Row]:
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT v.* FROM browser_shortcuts s JOIN browser_shortcut_versions v "
                "ON s.shortcut_id=v.shortcut_id WHERE s.user_id=? AND s.disabled=0 "
                + ("" if history else "AND s.version=v.version ")
                + ("AND s.shortcut_id=? " if sid is not None else "")
                + "ORDER BY s.id,v.version DESC",
                (uid, sid) if sid is not None else (uid,),
            ).fetchall()
            return [dict(r) | {"steps": json.loads(r["steps"])} for r in rows]

    @staticmethod
    def _append(conn: Any, sid: str, version: int, data: Row) -> None:
        conn.execute(
            "INSERT INTO browser_shortcut_versions(shortcut_id,version,page_id,name,steps) "
            "VALUES (?,?,?,?,?)",
            (sid, version, data["page_id"], data["name"], json.dumps(data["steps"])),
        )

    def save(
        self,
        uid: int,
        aid: str,
        sid: str,
        version: int,
        data: Row | None,
        pid: str,
        policy_version: int,
    ) -> bool:
        with self.db.transaction() as conn:
            # Lock the active grant before changing the version pointer.
            if not conn.execute(
                "UPDATE browser_grants SET version=version WHERE user_id=? AND agent_id=? "
                "AND page_id=? AND access='control' AND version=? RETURNING version",
                (uid, aid, pid, policy_version),
            ).fetchone():
                return False
            if version == 0:
                conn.execute(
                    "INSERT INTO browser_shortcuts(shortcut_id,user_id) VALUES (?,?)", (sid, uid)
                )
            elif not conn.execute(
                "UPDATE browser_shortcuts SET version=version+1, disabled=? "
                "WHERE user_id=? AND shortcut_id=? AND version=? AND disabled=0 RETURNING version",
                (int(data is None), uid, sid, version),
            ).fetchone():
                return False
            if data is not None:
                self._append(conn, sid, version + 1, data)
            self._event(conn, uid, aid, "save" if data else "delete", "ok", policy_version, 0)
            return True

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
