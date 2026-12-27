"""In-process registry of Dashboard WebSocket connections."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from threading import Lock
from typing import Any

from octop.infra.utils.llm_text import strip_thinking

logger = logging.getLogger(__name__)

SendFn = Callable[[dict[str, Any]], Awaitable[None]]


def stamp_thread_id(frame: dict[str, Any], thread_id: str) -> dict[str, Any]:
    """Return *frame* with ``thread_id`` set so clients can drop cross-talk."""
    tid = thread_id.strip()
    if not tid or frame.get("thread_id") == tid:
        return frame
    stamped = dict(frame)
    stamped["thread_id"] = tid
    return stamped


@dataclass
class _Draft:
    turn_id: str
    question: str = ""
    parts: list[str] = field(default_factory=list)
    length: int = 0
    step_start: int = 0


class WebSocketHub:
    """Maps connection ids to async send callbacks for Dashboard sockets.

    Tracks per-thread subscriptions (chat) and optional per-user bindings
    (dashboard-wide toasts). Reconnecting clients resume live chunks via
    in-memory "turn active" flags. Each connection is bound to at most one
    thread at a time.
    """

    def __init__(self) -> None:
        self._connections: dict[str, SendFn] = {}
        self._thread_subscribers: dict[str, set[str]] = {}
        self._conn_thread: dict[str, str] = {}
        self._user_conns: dict[int, set[str]] = {}
        self._conn_user: dict[str, int] = {}
        self._active_turns: set[str] = set()
        self._idle: dict[str, asyncio.Event] = {}
        self._draft_lock = Lock()
        self._drafts: dict[str, _Draft] = {}

    def register(
        self,
        connection_id: str,
        send_fn: SendFn,
        *,
        user_id: int | None = None,
    ) -> None:
        self._unbind_user(connection_id)
        self._connections[connection_id] = send_fn
        if user_id is None:
            return
        self._conn_user[connection_id] = user_id
        self._user_conns.setdefault(user_id, set()).add(connection_id)

    def unregister(self, connection_id: str) -> None:
        self.unsubscribe_connection(connection_id)
        self._unbind_user(connection_id)
        self._connections.pop(connection_id, None)

    def _unbind_user(self, connection_id: str) -> None:
        user_id = self._conn_user.pop(connection_id, None)
        if user_id is None:
            return
        conns = self._user_conns.get(user_id)
        if conns is None:
            return
        conns.discard(connection_id)
        if not conns:
            self._user_conns.pop(user_id, None)

    def subscribe(self, thread_id: str, connection_id: str) -> None:
        """Add *connection_id* as a subscriber for *thread_id*.

        Switching threads unsubscribes this connection from the previous
        thread. Other connections on the same thread keep receiving.
        """
        tid = thread_id.strip()
        if not tid or connection_id not in self._connections:
            return
        prev = self._conn_thread.get(connection_id)
        if prev == tid:
            return
        if prev is not None:
            self._drop_subscriber(prev, connection_id)
        self._thread_subscribers.setdefault(tid, set()).add(connection_id)
        self._conn_thread[connection_id] = tid

    def unsubscribe_connection(self, connection_id: str) -> None:
        tid = self._conn_thread.pop(connection_id, None)
        if tid is not None:
            self._drop_subscriber(tid, connection_id)

    def _drop_subscriber(self, thread_id: str, connection_id: str) -> None:
        conns = self._thread_subscribers.get(thread_id)
        if conns is None:
            return
        conns.discard(connection_id)
        if not conns:
            self._thread_subscribers.pop(thread_id, None)

    def mark_turn_active(self, thread_id: str) -> None:
        tid = thread_id.strip()
        if tid:
            with self._draft_lock:
                self._active_turns.add(tid)
                self._drafts.pop(tid, None)

    def mark_turn_idle(self, thread_id: str) -> None:
        tid = thread_id.strip()
        with self._draft_lock:
            self._active_turns.discard(tid)
            self._drafts.pop(tid, None)
            idle = self._idle.pop(tid, None)
        if idle:
            idle.set()

    async def wait_for_turn_idle(self, thread_id: str) -> None:
        """The history projection finishes after the agent releases its stream lock."""
        tid = thread_id.strip()
        while True:
            with self._draft_lock:
                if tid not in self._active_turns:
                    return
                idle = self._idle.setdefault(tid, asyncio.Event())
            await idle.wait()

    def public_draft(self, thread_id: str) -> tuple[str, str, str] | None:
        """Only the current question and visible token text, never raw frames or tool data."""
        with self._draft_lock:
            draft = self._drafts.get(thread_id.strip())
            if draft is None:
                return None
            turn_id, question, text = draft.turn_id, draft.question, "".join(draft.parts)
        return turn_id, question, strip_thinking(text)

    def _capture_draft(self, tid: str, frame: dict[str, Any]) -> None:
        kind = frame.get("type")
        retry = kind == "model.retry" or (
            kind == "turn.retrying" and frame.get("phase") == "waiting"
        )
        if not retry and kind not in ("turn.started", "user", "token", "tool_result"):
            return
        if frame.get("thread_id", tid) != tid:
            return
        turn_id = frame.get("turn_id")
        with self._draft_lock:
            if tid not in self._active_turns:
                return
            if kind == "turn.started":
                # Fall back to durable history when the live cache is full.
                if isinstance(turn_id, str) and 0 < len(turn_id) <= 256 and len(self._drafts) < 64:
                    self._drafts[tid] = _Draft(turn_id)
                return
            draft = self._drafts.get(tid)
            if (
                draft is None
                or (turn_id and turn_id != draft.turn_id)
                or frame.get("team_snapshot")
            ):
                return
            if kind == "tool_result":
                draft.step_start = len(draft.parts)
                return
            if retry:
                del draft.parts[draft.step_start :]
                draft.length = len(draft.question) + sum(map(len, draft.parts))
                return
            content = frame.get("content")
            if not isinstance(content, str) or not content:
                return
            if kind == "user":
                draft = self._drafts[tid] = _Draft(draft.turn_id, question=content)
            draft.length += len(content)
            if draft.length > 65_536 or len(draft.parts) >= 8192:
                self._drafts.pop(tid)
            elif kind == "token":
                draft.parts.append(content)

    def is_turn_active(self, thread_id: str) -> bool:
        return thread_id.strip() in self._active_turns

    def has_subscribers(self, thread_id: str) -> bool:
        """True when at least one Dashboard socket is bound to *thread_id*."""
        tid = thread_id.strip()
        return bool(tid and self._thread_subscribers.get(tid))

    async def push(self, connection_id: str, frame: dict[str, Any]) -> bool | None:
        """Report whether the send callback returned normally, or None if absent."""
        send_fn = self._connections.get(connection_id)
        if send_fn is None:
            logger.debug("ws hub: connection %s not found", connection_id)
            return None
        try:
            await send_fn(frame)
        except Exception:
            logger.exception("ws hub: push failed for %s", connection_id)
            return False
        return True

    async def push_to_thread(self, thread_id: str, frame: dict[str, Any]) -> None:
        tid = thread_id.strip()
        self._capture_draft(tid, frame)
        conns = self._thread_subscribers.get(tid)
        if not conns:
            logger.debug("ws hub: no subscriber for thread %s", thread_id)
            return
        outbound = stamp_thread_id(frame, tid)
        targets = list(conns)
        if len(targets) == 1:
            await self.push(targets[0], outbound)
            return
        await asyncio.gather(*(self.push(conn_id, outbound) for conn_id in targets))

    async def push_to_user(self, user_id: int, frame: dict[str, Any]) -> bool | None:
        """Return False for any callback error, None for no attempts, otherwise True."""
        conns = self._user_conns.get(user_id)
        if not conns:
            logger.debug("ws hub: no subscriber for user %s", user_id)
            return None
        targets = list(conns)
        if len(targets) == 1:
            return await self.push(targets[0], frame)
        results = await asyncio.gather(*(self.push(conn_id, frame) for conn_id in targets))
        if False in results:
            return False
        return True if any(results) else None

    async def push_json(self, connection_id: str, payload: str) -> None:
        try:
            frame = json.loads(payload)
        except (TypeError, ValueError):
            logger.warning("ws hub: invalid json for %s", connection_id)
            return
        if isinstance(frame, dict):
            await self.push(connection_id, frame)

    @property
    def connection_count(self) -> int:
        return len(self._connections)


__all__ = ["SendFn", "WebSocketHub", "stamp_thread_id"]
