"""Read-only remote projections over the owner's canonical personal and free-room timelines.

The stable history ID is a subscription identity, never an executable turn ID. Replacing
a projection, changing the active approval or editing a transient draft rotates the epoch.
Committed messages retain their original DB order and need no duplicate remote log.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts
from octop.infra.history.attachment_text import (
    OFFLOAD_PLACEHOLDER_RE,
    extract_dumped_image_refs_from_text,
)
from octop.infra.run_control import ControlError, Event, Message, Pending, Snapshot
from octop.infra.utils.llm_text import strip_thinking

type Row = Mapping[str, Any]
_THREADS = """
    SELECT t.id,t.thread_id AS target_id,t.agent_id,t.user_id,t.created_at,
           COALESCE(NULLIF(t.title,''),a.name) AS title,t.last_active AS updated_at,
           t.pending_plan_path,t.conversation_mode
    FROM threads t JOIN users u ON t.user_id=u.id AND u.disabled=0
    JOIN agents a ON a.agent_id=t.agent_id AND a.user_id=t.user_id
    JOIN thread_history_projection p ON p.thread_id=t.thread_id AND p.status='ready'
    WHERE t.user_id=? AND a.enabled=1 AND a.kind<>'team' AND t.channel_type='dashboard'
    AND (t.user_group_id IS NULL OR EXISTS (
        SELECT 1 FROM user_group_member m JOIN user_group g ON g.user_group_id=m.user_group_id
        WHERE m.user_group_id=t.user_group_id AND m.user_id=t.user_id AND g.enabled=1))
"""
_ROOMS = """
    SELECT g.id,g.group_id AS target_id,g.name AS title,g.user_id,g.created_at,g.goal,
           COALESCE((SELECT MAX(m.created_at) FROM bot_group_messages m
                     WHERE m.group_id=g.group_id AND m.role<>'pass'),g.created_at) AS updated_at,
           (SELECT MAX(t.lease_until) FROM bot_group_turns t
             WHERE t.group_id=g.group_id AND t.finished=0 AND t.paused IS NULL) AS lease_until,
           (SELECT MIN(t.lease_until) FROM bot_group_turns t
             WHERE t.group_id=g.group_id AND t.finished=0 AND t.paused='stopped') AS stopping_until,
           (SELECT t.paused FROM bot_group_turns t JOIN bot_group_messages m
             ON m.group_id=t.group_id AND m.request_id=t.request_id
             WHERE m.group_id=g.group_id AND m.role='user' ORDER BY m.id DESC LIMIT 1) AS paused
    FROM bot_groups g JOIN users u ON u.id=g.user_id AND u.disabled=0
    WHERE g.user_id=? AND g.group_kind='chat' AND g.archived_at IS NULL
    AND (g.user_group_id IS NULL OR EXISTS (
        SELECT 1 FROM user_group_member m JOIN user_group ug ON ug.user_group_id=m.user_group_id
        WHERE m.user_group_id=g.user_group_id AND m.user_id=g.user_id AND ug.enabled=1))
"""
_THREAD_MESSAGES = (
    " FROM thread_messages WHERE thread_id=? AND role IN ('human','ai','user','assistant')"
)
_ROOM_MESSAGES = (
    " FROM bot_group_messages WHERE group_id=? AND role IN ('user','assistant','event','error')"
)


def _digest(*items: object) -> str:
    return hashlib.sha256(json.dumps(items, sort_keys=True).encode()).hexdigest()


def _history(kind: str, row: Row) -> str:
    return (
        "history:"
        + kind
        + ":"
        + _digest(row["user_id"], row["target_id"], row["id"], row["created_at"])[:32]
    )


def _json(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def _human(text: str) -> str:
    if OFFLOAD_PLACEHOLDER_RE.match(text):
        return ""
    return extract_dumped_image_refs_from_text(text)[0]


def _text(wire: str, human: bool) -> str:
    envelope = _json(wire)
    data = envelope.get("data", envelope)
    if not isinstance(data, dict):
        return ""
    extra = data.get("additional_kwargs")
    if isinstance(extra, dict) and extra.get("lc_source") == "read_file_media":
        return ""
    raw = data.get("content", data.get("text"))
    parts = []
    for block in raw if isinstance(raw, list) else [raw]:
        value = (
            block.get("text") if isinstance(block, dict) and block.get("type") == "text" else block
        )
        if isinstance(value, str) and not OFFLOAD_PLACEHOLDER_RE.match(value):
            parts.append(value)
    text = "".join(parts)
    return _human(text) if human else strip_thinking(text)


def _message(row: Row, source: Row, kind: str) -> Message | None:
    human = row["role"] in ("user", "human")
    if kind == "thread":
        text = _text(row["message_json"], human)
        speaker = source["agent_id"]
    else:
        text = _human(row["text"]) if human else strip_thinking(row["text"])
        speaker = row["agent_id"] or row["role"]
    if not text.strip():
        return None
    key = row["message_id"]
    if not key or not key.strip() or len(key) > 256:
        key = f"row:{row['id']}"
    return Message(
        message_id=key, speaker_id=f"user:{source['user_id']}" if human else speaker, text=text
    )


def _room_status(snap: Snapshot, row: Row) -> None:
    goal = _json(row["goal"])
    revision = goal.get("revision")
    if goal.get("status") == "waiting_user" or isinstance(revision, dict):
        reason = revision.get("reason") if isinstance(revision, dict) else None
        summary = reason if isinstance(reason, str) and reason.strip() else row["title"]
        snap.pending.append(
            Pending(
                pending_id="goal:" + _digest(goal)[:24],
                kind="decision",
                summary=summary,
                assignee_id=row["user_id"],
            )
        )
    if row["lease_until"] and row["lease_until"] > now_ts():
        snap.status = "running"
    elif row["stopping_until"] is not None:
        snap.status = "stopping" if row["stopping_until"] > now_ts() else "stop_unconfirmed"
    elif row["paused"] == "stopped":
        snap.status = "stopped"
    elif row["paused"] or goal.get("status") == "paused":
        snap.status = "paused"
    elif snap.pending:
        snap.status = "waiting"
    elif row["lease_until"] is not None:
        snap.status = "accepted"


def _room_drafts(conn: Any, target_id: str) -> list[Message]:
    rows = conn.execute(
        "SELECT d.request_id,d.slot,d.agent_id,d.text FROM bot_group_drafts d "
        "JOIN bot_group_turns t ON t.group_id=d.group_id AND t.request_id=d.request_id "
        "WHERE t.group_id=? AND t.finished=0 AND t.paused IS NULL AND t.lease_until>? "
        "ORDER BY d.request_id,d.slot",
        (target_id, now_ts()),
    ).fetchall()
    return [
        Message(
            message_id="draft:" + _digest(r["request_id"], r["slot"])[:24],
            speaker_id=r["agent_id"],
            text=text,
        )
        for r in rows
        if (text := strip_thinking(r["text"]))
    ]


class Conversations:
    def __init__(self, db: DatabasePool, gateway: Any = None):
        self.db = db
        self.gateway = gateway

    @contextmanager
    def _read(self) -> Iterator[Any]:
        # Pin the authorization, draft, cursor and text to the same view. SQLite's
        # deferred read transaction never acquires a writer lock on the polling path.
        with self.db.connect() as conn:
            if self.db.dialect == "postgresql":
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                yield conn
            elif conn.in_transaction:
                yield conn
            else:
                conn.execute("BEGIN")
                try:
                    yield conn
                finally:
                    conn.rollback()

    def _owned(
        self, conn: Any, user_id: int, target_type: str, target_id: str, run_id: str
    ) -> Row | None:
        if target_type == "thread":
            query = _THREADS + " AND t.thread_id=?"
        elif target_type == "group":
            query = _ROOMS + " AND g.group_id=?"
        else:
            return None
        row: Row | None = conn.execute(query, (user_id, target_id)).fetchone()
        if row is None or run_id != _history(target_type, row):
            return None
        return row

    def authorize(self, user_id: int, target_type: str, target_id: str, run_id: str) -> bool:
        with self.db.connect() as conn:
            return self._owned(conn, user_id, target_type, target_id, run_id) is not None

    def _thread_status(self, snap: Snapshot, row: Row) -> None:
        if self.gateway:
            if self.gateway.ws_hub.is_turn_active(snap.target_id):
                snap.status = "running"
            store = self.gateway.processor.hitl_coordinator.store
            item = store.resolve_pending_for_thread(
                snap.target_id, agent_id=row["agent_id"], user_id=row["user_id"]
            )
            if item and item.channel_type == "dashboard" and item.thread_id == snap.target_id:
                names = [
                    str(a["name"])[:120]
                    for a in item.action_requests
                    if isinstance(a.get("name"), str) and a["name"].strip()
                ]
                snap.pending.append(
                    Pending(
                        pending_id="hitl:" + _digest(item.pending_id, item.created_at)[:24],
                        kind="execution",
                        assignee_id=row["user_id"],
                        summary=", ".join(names) or row["title"],
                        expires_at=int(item.created_at + store.ttl_seconds),
                    )
                )
        if row["pending_plan_path"] and row["conversation_mode"] == "plan":
            snap.pending.append(
                Pending(
                    pending_id="plan:" + _digest(row["pending_plan_path"])[:24],
                    kind="prototype",
                    summary=row["title"],
                    assignee_id=row["user_id"],
                )
            )
        if snap.pending:
            snap.status = "waiting"

    def _status(self, kind: str, row: Row) -> Snapshot:
        history = _history(kind, row)
        snap = Snapshot(
            target_type=kind,
            target_id=row["target_id"],
            run_id=history,
            stream_id=history,
            status="completed",
        )
        if kind == "thread":
            self._thread_status(snap, row)
        else:
            _room_status(snap, row)
        return snap

    def targets(self, user_id: int) -> list[dict[str, Any]]:
        result = []
        with self._read() as conn:
            for kind, query in (("thread", _THREADS), ("group", _ROOMS)):
                for row in conn.execute(query, (user_id,)).fetchall():
                    snap = self._status(kind, row)
                    result.append(
                        {
                            "target_type": kind,
                            "target_id": snap.target_id,
                            "title": row["title"],
                            "run_id": snap.run_id,
                            "status": snap.status,
                            "pending_count": len(snap.pending),
                            "capabilities": ["pair"],
                            "updated_at": row["updated_at"] or row["created_at"],
                        }
                    )
        return sorted(result, key=lambda target: target["updated_at"], reverse=True)

    def _drafts(self, conn: Any, snap: Snapshot, row: Row) -> list[Message]:
        if snap.status != "running":
            return []
        if snap.target_type == "group":
            return _room_drafts(conn, snap.target_id)
        draft = self.gateway.ws_hub.public_draft(snap.target_id)
        if not draft:
            return []
        turn, question, answer = draft
        return [
            Message(
                message_id="draft:" + _digest(turn, speaker)[:24], speaker_id=speaker, text=text
            )
            for speaker, text in (
                (f"user:{row['user_id']}", _human(question)),
                (row["agent_id"], answer),
            )
            if text.strip()
        ]

    def _view(
        self, conn: Any, user_id: int, target_type: str, target_id: str, run_id: str
    ) -> tuple[Row, Snapshot, str]:
        source = self._owned(conn, user_id, target_type, target_id, run_id)
        if source is None:
            raise ControlError("forbidden")
        snap = self._status(target_type, source)
        snap.messages = self._drafts(conn, snap, source)
        if target_type == "thread":
            table = _THREAD_MESSAGES
            query = "SELECT id,message_id,role,message_json,created_at" + table + " ORDER BY seq"
        else:
            table = _ROOM_MESSAGES
            query = "SELECT id,message_id,role,text,agent_id,created_at" + table + " ORDER BY id"
        metadata = conn.execute(
            "SELECT COUNT(*) AS head,MIN(id) AS first_pk" + table, (target_id,)
        ).fetchone()
        # A legacy rebuild replaces all physical row IDs. Do not append its new text to old
        # messages even when the total and public IDs happen to be unchanged.
        snap.epoch = int(_digest(snap.model_dump(), metadata["first_pk"])[:12], 16) + 1
        snap.through_seq = metadata["head"]
        return source, snap, query

    def snapshot(
        self, user_id: int, target_type: str, target_id: str, run_id: str
    ) -> dict[str, Any]:
        with self._read() as conn:
            source, snap, query = self._view(conn, user_id, target_type, target_id, run_id)
            rows = conn.execute(query, (target_id,)).fetchall()
            committed = [m for r in rows if (m := _message(r, source, target_type))]
            drafts = snap.messages
            # The final projection can be committed just before the hub goes idle.
            if (
                drafts
                and len(committed) >= len(drafts)
                and all(
                    (a.speaker_id, a.text) == (b.speaker_id, b.text)
                    for a, b in zip(committed[-len(drafts) :], drafts, strict=True)
                )
            ):
                drafts = []
            snap.messages = committed + drafts
            return {**snap.model_dump(), "capabilities": ["pair"]}

    def events(
        self,
        user_id: int,
        target_type: str,
        target_id: str,
        run_id: str,
        after_seq: int,
        epoch: int = 1,
    ) -> list[dict[str, Any]]:
        with self._read() as conn:
            source, snap, query = self._view(conn, user_id, target_type, target_id, run_id)
            if epoch != snap.epoch or not 0 <= after_seq <= snap.through_seq:
                raise ControlError("snapshot_required")
            if after_seq == snap.through_seq:
                return []
            if snap.messages:
                raise ControlError("snapshot_required")
            rows = conn.execute(query + " LIMIT 200 OFFSET ?", (target_id, after_seq)).fetchall()
            events = []
            for seq, row in enumerate(rows, after_seq + 1):
                message = _message(row, source, target_type)
                if not message:
                    raise ControlError("snapshot_required")
                events.append(
                    Event(
                        target_id=target_id,
                        target_type=target_type,
                        run_id=run_id,
                        stream_id=snap.stream_id,
                        epoch=epoch,
                        status=snap.status,
                        seq=seq,
                        kind="delta",
                        occurred_at=row["created_at"],
                        speaker_id=message.speaker_id,
                        message_id=message.message_id,
                        delta=message.text,
                    ).model_dump()
                )
            return events
