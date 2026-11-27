"""Real-time SSE event hub and DB-backed task lease & crash recovery helpers."""

from __future__ import annotations

import asyncio
import contextlib
import json
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _now

LEASE_SECONDS = 120


class TaskEventHub:
    """Thread-safe process-local pub/sub hub for task pipeline SSE streams."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]] = {}

    @asynccontextmanager
    async def subscribe(self, group_id: str) -> AsyncIterator[asyncio.Queue[dict[str, Any]]]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
        entry = (loop, queue)
        with self._lock:
            self._subs.setdefault(group_id, set()).add(entry)
        try:
            yield queue
        finally:
            with self._lock:
                group_subs = self._subs.get(group_id)
                if group_subs is not None:
                    group_subs.discard(entry)
                    if not group_subs:
                        self._subs.pop(group_id, None)

    def publish(self, group_id: str, event_type: str, payload: dict[str, Any] | None = None) -> None:
        evt = {
            "type": event_type,
            "group_id": group_id,
            "ts": _now(),
            **(payload or {}),
        }
        with self._lock:
            targets = list(self._subs.get(group_id, ()))
        for loop, queue in targets:
            with suppress(RuntimeError):
                def _deliver(q: asyncio.Queue[dict[str, Any]] = queue, item: dict[str, Any] = evt) -> None:
                    if q.full():
                        with suppress(asyncio.QueueEmpty):
                            q.get_nowait()
                    with suppress(asyncio.QueueFull):
                        q.put_nowait(item)

                loop.call_soon_threadsafe(_deliver)


task_event_hub = TaskEventHub()


def has_active_task_lease(db: DatabasePool, group_id: str) -> bool:
    """Return True when the task currently holds an unexpired active execution lease."""
    now = _now()
    with db.connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ? LIMIT 1",
            (group_id, now),
        ).fetchone()
    return row is not None


def acquire_task_lease_in_conn(
    conn: Any,
    db_dialect: str,
    group_id: str,
    kind: str,
    payload: dict[str, Any] | None = None,
) -> tuple[str, str]:
    """Acquire an exclusive DB-backed execution lease inside an existing transaction."""
    ts = _now()
    request_id = f"ai-team:{kind}:{new_ulid().lower()}"
    token = new_ulid()
    input_json = json.dumps({"mode": f"ai_team_{kind}", **(payload or {})}, ensure_ascii=False)
    if db_dialect == "postgres":
        conn.execute(
            "SELECT group_id FROM bot_groups WHERE group_id = ? FOR UPDATE",
            (group_id,),
        ).fetchone()
    active = conn.execute(
        "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ? LIMIT 1",
        (group_id, ts),
    ).fetchone()
    if active is not None:
        raise OctopError(
            ErrorCode.THREAD_TURN_ACTIVE,
            "任务流水线正在执行中，请等待当前阶段完成",
        )
    conn.execute(
        "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
        "WHERE group_id = ? AND finished = 0 AND lease_until <= ? AND request_id LIKE 'ai-team:%'",
        (group_id, ts),
    )
    conn.execute(
        """
        INSERT INTO bot_group_turns(group_id, request_id, input_json, lease_token, lease_until, finished)
        VALUES (?, ?, ?, ?, ?, 0)
        """,
        (group_id, request_id, input_json, token, ts + LEASE_SECONDS),
    )
    return request_id, token


def acquire_task_lease(
    db: DatabasePool,
    group_id: str,
    kind: str,
    payload: dict[str, Any] | None = None,
) -> tuple[str, str]:
    """Acquire an exclusive DB-backed execution lease for an ai-team task."""
    with db.transaction() as conn:
        return acquire_task_lease_in_conn(conn, db.dialect, group_id, kind, payload)


@asynccontextmanager
async def task_lease_heartbeat(
    db: DatabasePool,
    group_id: str,
    lease_info: tuple[str, str] | None,
    interval: float = 30.0,
) -> AsyncIterator[None]:
    """Periodically extend the DB task lease while an async pipeline is executing."""
    if lease_info is None:
        yield
        return

    req_id, token = lease_info
    stop_evt = asyncio.Event()

    async def _beat() -> None:
        while not stop_evt.is_set():
            try:
                await asyncio.wait_for(stop_evt.wait(), timeout=interval)
                break
            except TimeoutError:
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(refresh_task_lease, db, group_id, req_id, token)

    beat_task = asyncio.create_task(_beat())
    try:
        yield
    finally:
        stop_evt.set()
        beat_task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await beat_task


def refresh_task_lease(db: DatabasePool, group_id: str, request_id: str, token: str) -> None:
    with db.transaction() as conn:
        conn.execute(
            "UPDATE bot_group_turns SET lease_until = ? "
            "WHERE group_id = ? AND request_id = ? AND lease_token = ? AND finished = 0",
            (_now() + LEASE_SECONDS, group_id, request_id, token),
        )


def release_task_lease(db: DatabasePool, group_id: str, request_id: str, token: str) -> None:
    with db.transaction() as conn:
        conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
            "WHERE group_id = ? AND request_id = ? AND lease_token = ?",
            (group_id, request_id, token),
        )


def recover_ai_team_turn(db: DatabasePool, turn: dict[str, Any]) -> None:
    """Close interrupted ai-team turns on startup recovery and halt stuck tasks safely."""
    gid = str(turn["group_id"])
    rid = str(turn["request_id"])
    ts = _now()
    recovery_msg_added = False
    with db.transaction() as conn:
        conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 WHERE group_id = ? AND request_id = ?",
            (gid, rid),
        )
        g_row = conn.execute(
            "SELECT pipeline_stage FROM bot_groups WHERE group_id = ?",
            (gid,),
        ).fetchone()
        if g_row is not None and str(g_row["pipeline_stage"] or "") in (
            "planning",
            "executing",
            "checking",
        ):
            conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'restart' WHERE group_id = ?",
                (gid,),
            )
            rec_rid = f"ai-team-recovery-{ts}-{new_ulid().lower()[:6]}"
            conn.execute(
                """
                INSERT INTO bot_group_turns(group_id, request_id, input_json, lease_token, lease_until, finished)
                VALUES (?, ?, '[]', NULL, 0, 1)
                ON CONFLICT(group_id, request_id) DO NOTHING
                """,
                (gid, rec_rid),
            )
            conn.execute(
                """
                INSERT INTO bot_group_messages(message_id, group_id, request_id, slot, role, agent_id, text, created_at)
                VALUES (?, ?, ?, ?, 'assistant', 'ai-planner', ?, ?)
                ON CONFLICT(group_id, request_id, slot) DO NOTHING
                """,
                (
                    new_ulid(),
                    gid,
                    rec_rid,
                    f"system:recovery:{ts}",
                    "⚠️ 检测到上次任务执行因服务重启中断，已自动释放任务锁并保存当前状态，请人工接管或重新触发。",
                    ts,
                ),
            )
            recovery_msg_added = True
    if recovery_msg_added:
        task_event_hub.publish(gid, "halted", {"pipeline_stage": "halted", "reason": "recovery"})
