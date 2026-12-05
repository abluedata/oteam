"""Persistence of Bot rooms, their public timeline, and retryable turns."""

from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts
from octop.infra.utils.ulid import new_ulid


@dataclass(frozen=True)
class ImportedTimeline:
    source_key: str
    memory: str
    goal: str | None
    messages: Iterable[dict[str, Any]]


def _read_key(user_id: int, group_id: str) -> str:
    return f"bot-room-read:{user_id}:{group_id}"


class BotGroupRepo:
    LEASE_SECONDS = 120

    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def list_by_owner(self, user_id: int) -> list[dict[str, Any]]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM bot_groups WHERE user_id=? ORDER BY id", (user_id,)
            ).fetchall()
        return [dict(row) for row in rows]

    def list_chat_by_owner(self, user_id: int) -> list[dict[str, Any]]:
        """List only native free multi-bot chat rooms (excludes ai-team deliverable tasks)."""
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM bot_groups WHERE user_id=? AND COALESCE(group_kind, 'chat')='chat' ORDER BY id",
                (user_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_by_id(self, group_id: str) -> dict[str, Any] | None:
        with self._db.connect() as conn:
            row = conn.execute("SELECT * FROM bot_groups WHERE group_id=?", (group_id,)).fetchone()
        return dict(row) if row else None

    def get(self, group_id: str, user_id: int) -> dict[str, Any] | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM bot_groups WHERE group_id=? AND user_id=?", (group_id, user_id)
            ).fetchone()
        return dict(row) if row else None

    def published_reply(
        self, thread_id: str, raw: str, visible: str, timestamp_ms: int
    ) -> str | None:
        """Resolve a member checkpoint's Goal-bearing answer to its published room text."""
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT text FROM bot_group_messages WHERE thread_id=? AND role='assistant' "
                "AND text IN (?,?) ORDER BY abs(created_at-?),id DESC LIMIT 1",
                (thread_id, raw, visible, timestamp_ms // 1000),
            ).fetchone()
        return str(row["text"]) if row else None

    def create(
        self,
        user_id: int,
        name: str,
        admin: str,
        members: list[str],
        mode: str,
        *,
        imported: ImportedTimeline | None = None,
    ) -> str:
        group_id = new_ulid()
        with self._db.transaction() as conn:
            if imported is not None:
                # Claim before publication. A second worker sees the same committed owner/group.
                conn.execute(
                    "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE "
                    "SET value=excluded.value WHERE NOT EXISTS(SELECT 1 FROM bot_groups "
                    "WHERE group_id=settings.value AND user_id=?)",
                    (imported.source_key, group_id, user_id),
                )
                row = conn.execute(
                    "SELECT value FROM settings WHERE key=?", (imported.source_key,)
                ).fetchone()
                assert row is not None
                if row["value"] != group_id:
                    return str(row["value"])
            conn.execute(
                "INSERT INTO bot_groups(group_id,user_id,name,admin_id,member_ids,reply_mode,"
                "created_at) VALUES(?,?,?,?,?,?,?)",
                (group_id, user_id, name, admin, json.dumps(members), mode, now_ts()),
            )
            if imported is not None:
                conn.execute(
                    "UPDATE bot_groups SET memory=?, goal=? WHERE group_id=?",
                    (imported.memory, imported.goal, group_id),
                )
                self._insert_messages(conn, group_id, imported.messages)
            self._mark_read(conn, group_id, user_id)
        return group_id

    def activity(self, user_id: int) -> list[dict[str, Any]]:
        """Replies after the owner's read cursor and the latest visible message, per group."""
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT g.group_id, r.value IS NULL AS no_cursor, "
                "(SELECT COUNT(*) FROM bot_group_messages m "
                "WHERE m.group_id=g.group_id AND m.role IN ('assistant','error') "
                "AND m.id>CAST(r.value AS INTEGER)) AS unread_count, "
                "(SELECT MAX(m.id) FROM bot_group_messages m WHERE m.group_id=g.group_id "
                "AND m.role!='pass') AS last_pk "
                "FROM bot_groups g LEFT JOIN settings r ON r.key=? || g.group_id "
                "WHERE g.user_id=? ORDER BY g.id",
                (_read_key(user_id, ""), user_id),
            ).fetchall()
            groups = [dict(row) for row in rows]
            last_ids = [g["last_pk"] for g in groups if g["last_pk"] is not None]
            latest: dict[int, dict[str, Any]] = {}
            if last_ids:
                marks = ",".join("?" for _ in last_ids)
                latest = {
                    int(row["id"]): dict(row)
                    for row in conn.execute(
                        "SELECT id,message_id,group_id,request_id,slot,role,agent_id,text,"
                        f"thread_id,created_at FROM bot_group_messages WHERE id IN ({marks})",
                        tuple(last_ids),
                    ).fetchall()
                }
        # Groups from before read tracking start reading at their latest message,
        # so history stays read and later replies count.
        for group in groups:
            if group.pop("no_cursor"):
                self.mark_read(group["group_id"], user_id)
        for group in groups:
            pk = group.pop("last_pk")
            group["unread_count"] = int(group["unread_count"] or 0)
            group["last_message"] = latest.get(int(pk)) if pk is not None else None
        return groups

    def mark_read(self, group_id: str, user_id: int) -> None:
        with self._db.transaction() as conn:
            self._mark_read(conn, group_id, user_id)

    @staticmethod
    def _mark_read(conn: Any, group_id: str, user_id: int) -> None:
        conn.execute(
            "INSERT INTO settings(key,value) SELECT ?, CAST(COALESCE(MAX(m.id),0) AS TEXT) "
            "FROM bot_groups g LEFT JOIN bot_group_messages m ON m.group_id=g.group_id "
            "WHERE g.group_id=? AND g.user_id=? GROUP BY g.group_id "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (_read_key(user_id, group_id), group_id, user_id),
        )

    def update(
        self,
        group_id: str,
        user_id: int,
        name: str,
        admin: str,
        members: list[str],
        mode: str,
        max_hops: int = 8,
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET name=?,admin_id=?,member_ids=?,reply_mode=?,max_hops=? "
                "WHERE group_id=? AND user_id=?",
                (name, admin, json.dumps(members), mode, max_hops, group_id, user_id),
            )

    def delete(self, group_id: str, user_id: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM settings WHERE (key LIKE ? OR key LIKE ?) AND value = ? AND EXISTS "
                "(SELECT 1 FROM bot_groups WHERE group_id = ? AND user_id = ?)",
                (
                    f"bot-room-im:{user_id}:%",
                    f"bot-room-im-sent:{user_id}:%",
                    group_id,
                    group_id,
                    user_id,
                ),
            )
            conn.execute(
                "DELETE FROM settings WHERE key=? AND EXISTS "
                "(SELECT 1 FROM bot_groups WHERE group_id=? AND user_id=?)",
                (_read_key(user_id, group_id), group_id, user_id),
            )
            conn.execute(
                "DELETE FROM bot_groups WHERE group_id=? AND user_id=?", (group_id, user_id)
            )

    def im_sessions(self, user_id: int) -> list[dict[str, Any]]:
        """External conversations seen on the user's own channel instances."""
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT s.session_key, s.channel_subject_id, s.channel_chat_type, "
                "c.channel_id, c.kind, c.name FROM sessions s "
                "JOIN channels c ON c.channel_id=s.channel_id AND c.agent_id=s.agent_id "
                "JOIN agents a ON a.agent_id=c.agent_id "
                "WHERE s.user_id=? AND c.user_id=? AND a.user_id=? AND c.kind=s.channel_type "
                "AND s.channel_subject_id IS NOT NULL ORDER BY s.updated_at DESC",
                (user_id, user_id, user_id),
            ).fetchall()
        return [dict(row) for row in rows]

    def unlink_im(self, key: str, group_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM settings WHERE key=? AND value=?", (key, group_id))

    def claim_im_reply(self, owner: int, binding: str, group_id: str, request_id: str) -> bool:
        """Only a finished turn on the still-linked conversation may emit a reply once."""
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "INSERT INTO settings(key,value) SELECT ?, t.group_id FROM bot_group_turns t "
                    "JOIN settings b ON b.key=? AND b.value=t.group_id "
                    "WHERE t.group_id=? AND t.request_id=? AND t.finished=1 "
                    "ON CONFLICT(key) DO NOTHING",
                    (
                        f"bot-room-im-sent:{owner}:{group_id}:{request_id}",
                        binding,
                        group_id,
                        request_id,
                    ),
                ).rowcount
            )

    def set_memory(self, group_id: str, user_id: int, memory: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET memory=? WHERE group_id=? AND user_id=?",
                (memory, group_id, user_id),
            )

    def set_goal(self, group_id: str, user_id: int, goal: str, previous: str | None) -> bool:
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "UPDATE bot_groups SET goal=? WHERE group_id=? AND user_id=? "
                    "AND COALESCE(goal,'')=?",
                    (goal, group_id, user_id, previous or ""),
                ).rowcount
            )

    def messages(
        self,
        group_id: str,
        *,
        after_id: str | None = None,
        request_id: str | None = None,
        recent: int | None = None,
        internal: bool = False,
    ) -> list[dict[str, Any]]:
        sql = (
            "SELECT m.*, (SELECT t.input_json FROM bot_group_turns t WHERE m.role='user' "
            "AND t.group_id=m.group_id AND t.request_id=m.request_id) AS turn_input "
            "FROM bot_group_messages m WHERE group_id=?"
        )
        params: list[Any] = [group_id]
        if not internal:
            sql += " AND role!='pass'"
        if after_id:
            sql += " AND id>(SELECT id FROM bot_group_messages WHERE message_id=? AND group_id=?)"
            params.extend((after_id, group_id))
        if request_id:
            sql += " AND request_id=?"
            params.append(request_id)
        if recent:
            sql += " ORDER BY id DESC LIMIT ?"
            params.append(recent)
        else:
            sql += " ORDER BY id"
        with self._db.connect() as conn:
            rows = conn.execute(sql, tuple(params)).fetchall()
        result = []
        for row in reversed(rows) if recent else rows:
            entry = dict(row)
            raw = entry.pop("turn_input")
            inputs = json.loads(raw) if raw else []
            entry["attachment_paths"] = inputs[3] if len(inputs) > 3 else []
            result.append(entry)
        return result

    def import_messages(self, group_id: str, messages: list[dict[str, Any]]) -> None:
        """Add a finished timeline moved from another server, keeping its turns and times.

        Each message carries ``request_id``, ``slot``, ``role``, ``agent_id``, ``text`` and
        ``created_at``. A request already present is skipped, so a retried move adds nothing.
        """
        with self._db.transaction() as conn:
            self._insert_messages(conn, group_id, messages)

    @staticmethod
    def _insert_messages(conn: Any, group_id: str, messages: Iterable[dict[str, Any]]) -> None:
        for message in messages:
            conn.execute(
                "INSERT INTO bot_group_turns(group_id,request_id,input_json,lease_until,"
                "finished) VALUES(?,?,'[]',0,1) ON CONFLICT(group_id,request_id) DO NOTHING",
                (group_id, message["request_id"]),
            )
            conn.execute(
                "INSERT INTO bot_group_messages(message_id,group_id,request_id,slot,role,"
                "agent_id,text,created_at) VALUES(?,?,?,?,?,?,?,?) "
                "ON CONFLICT(group_id,request_id,slot) DO NOTHING",
                (
                    new_ulid(),
                    group_id,
                    message["request_id"],
                    message["slot"],
                    message["role"],
                    message["agent_id"],
                    message["text"],
                    message["created_at"],
                ),
            )

    def has_turn(self, group_id: str, request_id: str) -> bool:
        with self._db.connect() as conn:
            return (
                conn.execute(
                    "SELECT 1 FROM bot_group_turns WHERE group_id=? AND request_id=?",
                    (group_id, request_id),
                ).fetchone()
                is not None
            )

    def was_goal_run(self, group_id: str, request_id: str) -> bool | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT input_json FROM bot_group_turns WHERE group_id=? AND request_id=?",
                (group_id, request_id),
            ).fetchone()
        if row is None:
            return None
        inputs = json.loads(row["input_json"])
        return len(inputs) > 2 and inputs[2] is True

    def claim(
        self,
        group_id: str,
        request_id: str,
        input_json: str,
        text: str,
        token: str,
        *,
        goal_run: bool = False,
        activate: tuple[int, str, str] | None = None,
    ) -> str:
        ts = now_ts()
        deadline = ts + self.LEASE_SECONDS
        with self._db.transaction() as conn:
            if goal_run:
                # Serialize dispatch across clients, including activation from the goal editor.
                conn.execute("UPDATE bot_groups SET goal=goal WHERE group_id=?", (group_id,))
                others = conn.execute(
                    "SELECT input_json FROM bot_group_turns WHERE group_id=? AND request_id<>? AND finished=0",
                    (group_id, request_id),
                ).fetchall()
                if any(json.loads(other["input_json"])[2:3] == [True] for other in others):
                    return "conflict"
            created = conn.execute(
                "INSERT INTO bot_group_turns(group_id,request_id,input_json,lease_token,lease_until)"
                " VALUES(?,?,?,?,?) ON CONFLICT(group_id,request_id) DO NOTHING",
                (group_id, request_id, input_json, token, deadline),
            ).rowcount
            if created:
                if activate is not None:
                    owner, draft, approved = activate
                    if not conn.execute(
                        "UPDATE bot_groups SET goal=? WHERE group_id=? AND user_id=? AND goal=?",
                        (approved, group_id, owner, draft),
                    ).rowcount:
                        conn.execute(
                            "DELETE FROM bot_group_turns WHERE group_id=? AND request_id=?",
                            (group_id, request_id),
                        )
                        return "conflict"
                conn.execute(
                    "INSERT INTO bot_group_messages(message_id,group_id,request_id,slot,role,text,"
                    "created_at) VALUES(?,?,?,'user','user',?,?)",
                    (new_ulid(), group_id, request_id, text, ts),
                )
                return "acquired"
            row = conn.execute(
                "SELECT input_json,finished FROM bot_group_turns WHERE group_id=? AND request_id=?",
                (group_id, request_id),
            ).fetchone()
            if row["input_json"] != input_json:
                return "conflict"
            if row["finished"]:
                return "finished"
            resumed = conn.execute(
                "UPDATE bot_group_turns SET lease_token=?,lease_until=? WHERE group_id=? AND "
                "request_id=? AND finished=0 AND lease_until<=?",
                (token, deadline, group_id, request_id, ts),
            ).rowcount
        return "acquired" if resumed else "busy"

    def unfinished(self) -> list[dict[str, Any]]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT t.*,g.user_id FROM bot_group_turns t JOIN bot_groups g "
                "ON g.group_id=t.group_id WHERE t.finished=0 ORDER BY t.lease_until"
            ).fetchall()
        return [dict(row) for row in rows]

    def begin_reply(
        self, group_id: str, request_id: str, token: str, slot: str, agent_id: str
    ) -> bool:
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "INSERT INTO bot_group_drafts(group_id,request_id,slot,agent_id,text) "
                    "SELECT group_id,request_id,?,?,' ' FROM bot_group_turns WHERE group_id=? "
                    "AND request_id=? AND lease_token=? AND finished=0 ON CONFLICT(group_id,request_id,slot) "
                    "DO NOTHING",
                    (slot, agent_id, group_id, request_id, token),
                ).rowcount
            )

    def lease(
        self,
        group_id: str,
        request_id: str,
        token: str,
        *,
        close: bool = False,
        finished: bool = False,
    ) -> bool:
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "UPDATE bot_group_turns SET lease_until=?,finished=? "
                    "WHERE group_id=? AND request_id=? AND lease_token=? AND finished=0",
                    (
                        0 if close else now_ts() + self.LEASE_SECONDS,
                        int(finished),
                        group_id,
                        request_id,
                        token,
                    ),
                ).rowcount
            )

    def draft(
        self, group_id: str, request_id: str, token: str, slot: str, agent_id: str, text: str
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO bot_group_drafts(group_id,request_id,slot,agent_id,text) "
                "SELECT group_id,request_id,?,?,? FROM bot_group_turns WHERE group_id=? "
                "AND request_id=? AND lease_token=? AND finished=0 ON CONFLICT(group_id,request_id,slot) "
                "DO UPDATE SET text=excluded.text",
                (slot, agent_id, text, group_id, request_id, token),
            )

    def drafts(self, group_id: str, user_id: int) -> list[dict[str, Any]]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT d.agent_id,d.request_id,d.text FROM bot_group_drafts d JOIN bot_group_turns t "
                "ON t.group_id=d.group_id AND t.request_id=d.request_id JOIN bot_groups g ON g.group_id=d.group_id "
                "WHERE g.group_id=? AND g.user_id=? AND t.lease_until>? AND t.finished=0 ORDER BY d.agent_id",
                (group_id, user_id, now_ts()),
            ).fetchall()
        return [dict(r) for r in rows]

    def reply(
        self,
        group_id: str,
        request_id: str,
        token: str,
        slot: str,
        role: str,
        agent_id: str,
        text: str,
        thread_id: str | None,
        *,
        draft_slot: str | None = None,
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO bot_group_messages(message_id,group_id,request_id,slot,role,agent_id,"
                "text,thread_id,created_at) SELECT ?,group_id,request_id,?,?,?,?,?,? FROM "
                "bot_group_turns WHERE group_id=? AND request_id=? AND lease_token=? AND finished=0"
                " ON CONFLICT(group_id,request_id,slot) DO NOTHING",
                (
                    new_ulid(),
                    slot,
                    role,
                    agent_id,
                    text,
                    thread_id,
                    now_ts(),
                    group_id,
                    request_id,
                    token,
                ),
            )
            conn.execute(
                "DELETE FROM bot_group_drafts WHERE group_id=? AND request_id=? AND slot=? AND EXISTS "
                "(SELECT 1 FROM bot_group_turns WHERE group_id=? AND request_id=? AND lease_token=?)",
                (group_id, request_id, draft_slot or slot, group_id, request_id, token),
            )

    # -- delegation records (bot_group_calls) ----------------------------------------------

    OPEN_CALL = ("queued", "running", "waiting")

    def add_call(
        self,
        group_id: str,
        request_id: str,
        token: str,
        *,
        batch_id: str,
        kind: str,
        from_agent: str | None,
        to_agent: str,
        parent_call_id: str | None,
        depth: int,
        task: str,
        expect: str = "",
        goal_task_id: str | None = None,
    ) -> str | None:
        """Record a hand-off while this process still holds the turn's lease."""
        call_id = new_ulid()
        with self._db.transaction() as conn:
            created = conn.execute(
                "INSERT INTO bot_group_calls(call_id,group_id,request_id,batch_id,kind,from_agent,"
                "to_agent,parent_call_id,depth,task,expect,goal_task_id,status,created_at) "
                "SELECT ?,group_id,request_id,?,?,?,?,?,?,?,?,?,'queued',? FROM bot_group_turns "
                "WHERE group_id=? AND request_id=? AND lease_token=? AND finished=0",
                (
                    call_id,
                    batch_id,
                    kind,
                    from_agent,
                    to_agent,
                    parent_call_id,
                    depth,
                    task,
                    expect,
                    goal_task_id,
                    now_ts(),
                    group_id,
                    request_id,
                    token,
                ),
            ).rowcount
        return call_id if created else None

    def calls(self, group_id: str, request_id: str | None = None) -> list[dict[str, Any]]:
        sql = "SELECT * FROM bot_group_calls WHERE group_id=?"
        params: list[Any] = [group_id]
        if request_id is not None:
            sql += " AND request_id=?"
            params.append(request_id)
        with self._db.connect() as conn:
            rows = conn.execute(sql + " ORDER BY id", tuple(params)).fetchall()
        return [dict(row) for row in rows]

    def open_calls(self, group_id: str) -> list[dict[str, Any]]:
        """Unsettled hand-offs of the group's turns that are still running."""
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT c.* FROM bot_group_calls c JOIN bot_group_turns t "
                "ON t.group_id=c.group_id AND t.request_id=c.request_id "
                "WHERE c.group_id=? AND t.finished=0 AND c.status IN (?,?,?) ORDER BY c.id",
                (group_id, *self.OPEN_CALL),
            ).fetchall()
        return [dict(row) for row in rows]

    def move_call(
        self,
        call_id: str,
        status: str,
        *,
        result_message_id: str | None = None,
        only_from: tuple[str, ...] = OPEN_CALL,
    ) -> bool:
        """Change an open call's state; a settled call never changes again."""
        settled = status in {"done", "failed", "stopped"}
        marks = ",".join("?" for _ in only_from)
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "UPDATE bot_group_calls SET status=?,"
                    "result_message_id=COALESCE(?,result_message_id),settled_at=? "
                    f"WHERE call_id=? AND status IN ({marks})",
                    (
                        status,
                        result_message_id,
                        now_ts() if settled else None,
                        call_id,
                        *only_from,
                    ),
                ).rowcount
            )

    def take_hops(self, group_id: str, request_id: str, token: str, wanted: int, limit: int) -> int:
        """Reserve up to ``wanted`` member turns under the turn's limit; returns how many."""
        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT hops FROM bot_group_turns WHERE group_id=? AND request_id=? "
                "AND lease_token=? AND finished=0",
                (group_id, request_id, token),
            ).fetchone()
            if row is None:
                return 0
            granted = max(0, min(wanted, limit - int(row["hops"])))
            if granted:
                conn.execute(
                    "UPDATE bot_group_turns SET hops=hops+? WHERE group_id=? AND request_id=? "
                    "AND lease_token=?",
                    (granted, group_id, request_id, token),
                )
        return granted

    def turn_state(self, group_id: str, request_id: str) -> dict[str, Any] | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT t.hops,t.paused,t.finished,g.max_hops FROM bot_group_turns t "
                "JOIN bot_groups g ON g.group_id=t.group_id WHERE t.group_id=? AND t.request_id=?",
                (group_id, request_id),
            ).fetchone()
        return dict(row) if row else None

    def pause(self, group_id: str, request_id: str, reason: str) -> bool:
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "UPDATE bot_group_turns SET paused=? WHERE group_id=? AND request_id=? "
                    "AND paused IS NULL",
                    (reason, group_id, request_id),
                ).rowcount
            )

    def stop(self, group_id: str, user_id: int) -> list[str]:
        """Stop the group's running turns and their open hand-offs; returns the turns."""
        with self._db.transaction() as conn:
            if not conn.execute(
                "SELECT 1 FROM bot_groups WHERE group_id=? AND user_id=?", (group_id, user_id)
            ).fetchone():
                return []
            turns = [
                str(row["request_id"])
                for row in conn.execute(
                    "SELECT request_id FROM bot_group_turns WHERE group_id=? AND finished=0",
                    (group_id,),
                ).fetchall()
            ]
            for request_id in turns:
                conn.execute(
                    "UPDATE bot_group_turns SET paused='stopped' WHERE group_id=? AND request_id=?",
                    (group_id, request_id),
                )
                conn.execute(
                    "UPDATE bot_group_calls SET status='stopped',settled_at=? WHERE group_id=? "
                    "AND request_id=? AND status IN (?,?,?)",
                    (now_ts(), group_id, request_id, *self.OPEN_CALL),
                )
        return turns

    def paused_turn(self, group_id: str, user_id: int) -> dict[str, Any] | None:
        """The owner's latest turn, when its limit or a lack of progress paused it."""
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT t.request_id,t.input_json,t.paused FROM bot_group_turns t "
                "JOIN bot_groups g ON g.group_id=t.group_id WHERE t.group_id=? AND g.user_id=? "
                "AND t.paused IN ('limit','no_progress') AND t.request_id=(SELECT m.request_id "
                "FROM bot_group_messages m WHERE m.group_id=? AND m.role='user' "
                "ORDER BY m.id DESC LIMIT 1)",
                (group_id, user_id, group_id),
            ).fetchone()
        return dict(row) if row else None

    def reopen(self, group_id: str, request_id: str) -> bool:
        """Let a paused turn run again with a fresh hop allowance."""
        with self._db.transaction() as conn:
            return bool(
                conn.execute(
                    "UPDATE bot_group_turns SET paused=NULL,hops=0,finished=0,lease_until=0 "
                    "WHERE group_id=? AND request_id=? AND paused IN ('limit','no_progress')",
                    (group_id, request_id),
                ).rowcount
            )

    def event(self, group_id: str, request_id: str, slot: str, text: str) -> None:
        """A system line in the timeline (pause, stop, continue). Idempotent per slot."""
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO bot_group_messages(message_id,group_id,request_id,slot,role,text,"
                "created_at) SELECT ?,group_id,request_id,?,'event',?,? FROM bot_group_turns "
                "WHERE group_id=? AND request_id=? ON CONFLICT(group_id,request_id,slot) DO NOTHING",
                (new_ulid(), slot, text, now_ts(), group_id, request_id),
            )
