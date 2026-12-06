"""Real-time SSE event hub and DB-backed task lease & crash recovery helpers."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import threading
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _insert_group_message, _now

LEASE_SECONDS = 120


class TaskEventHub:
    """Thread-safe process-local pub/sub hub for task pipeline SSE streams."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[
            str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]
        ] = {}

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

    def publish(
        self, group_id: str, event_type: str, payload: dict[str, Any] | None = None
    ) -> None:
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

                def _deliver(
                    q: asyncio.Queue[dict[str, Any]] = queue, item: dict[str, Any] = evt
                ) -> None:
                    if q.full():
                        with suppress(asyncio.QueueEmpty):
                            q.get_nowait()
                    with suppress(asyncio.QueueFull):
                        q.put_nowait(item)

                loop.call_soon_threadsafe(_deliver)


task_event_hub = TaskEventHub()


def _append_group_msg(
    db: DatabasePool,
    *,
    group_id: str,
    role: str,
    agent_id: str | None,
    slot: str,
    text: str,
    request_id: str | None = None,
    created_at: int | None = None,
) -> None:
    with db.transaction() as conn:
        _insert_group_message(
            conn,
            group_id,
            role=role,
            agent_id=agent_id,
            slot=slot,
            text=text,
            request_id=request_id,
            created_at=created_at,
        )
    task_event_hub.publish(group_id, "message_appended", {"slot": slot, "agent_id": agent_id})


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
    if db_dialect in ("postgres", "postgresql"):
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


_BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()
_TIMER_TASKS: set[asyncio.Task[Any]] = set()
_PIPELINE_RUNS_LOCK = threading.Lock()


@dataclass
class PipelineRunHandle:
    """In-process handle for cancelling an active AI team drafting pipeline."""

    request_id: str
    token: str
    task: asyncio.Task[Any]
    cancel_event: threading.Event
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _cancel_hooks: list[Callable[[], None]] = field(default_factory=list)

    def add_cancel_hook(self, hook: Callable[[], None]) -> Callable[[], None]:
        with self._lock:
            if self.cancel_event.is_set():
                already = True
            else:
                already = False
                self._cancel_hooks.append(hook)
        if already:
            with contextlib.suppress(Exception):
                hook()
            return lambda: None

        def _remove() -> None:
            with self._lock, contextlib.suppress(ValueError):
                self._cancel_hooks.remove(hook)

        return _remove

    def cancel(self) -> None:
        with self._lock:
            self.cancel_event.set()
            hooks = list(self._cancel_hooks)
            self._cancel_hooks.clear()
        for hook in hooks:
            with contextlib.suppress(Exception):
                hook()
        if not self.task.done():
            with contextlib.suppress(RuntimeError):
                loop = self.task.get_loop()
                try:
                    running = asyncio.get_running_loop()
                except RuntimeError:
                    running = None
                if running is loop:
                    self.task.cancel()
                else:
                    loop.call_soon_threadsafe(self.task.cancel)


_PIPELINE_RUNS: dict[tuple[int, str], PipelineRunHandle] = {}


def _track_task(coro: Coroutine[Any, Any, Any], tasks: set[asyncio.Task[Any]]) -> asyncio.Task[Any]:
    task = asyncio.create_task(coro)
    tasks.add(task)

    def finished(done: asyncio.Task[Any]) -> None:
        tasks.discard(done)
        if not done.cancelled() and (error := done.exception()) is not None:
            logging.getLogger(__name__).error("AI team background task failed", exc_info=error)

    task.add_done_callback(finished)
    return task


def spawn_ai_team_task(coro: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
    return _track_task(coro, _BACKGROUND_TASKS)


def register_pipeline_run(
    db: DatabasePool,
    group_id: str,
    request_id: str,
    token: str,
    task: asyncio.Task[Any],
    cancel_event: threading.Event,
) -> PipelineRunHandle:
    key = (id(db), group_id)
    handle = PipelineRunHandle(
        request_id=request_id,
        token=token,
        task=task,
        cancel_event=cancel_event,
    )
    with _PIPELINE_RUNS_LOCK:
        _PIPELINE_RUNS[key] = handle

    def _cleanup(done: asyncio.Task[Any]) -> None:
        with _PIPELINE_RUNS_LOCK:
            if _PIPELINE_RUNS.get(key) is handle:
                _PIPELINE_RUNS.pop(key, None)

    task.add_done_callback(_cleanup)
    return handle


def cancel_running_pipeline(db: DatabasePool, group_id: str) -> bool:
    key = (id(db), group_id)
    with _PIPELINE_RUNS_LOCK:
        handle = _PIPELINE_RUNS.pop(key, None)
    if handle is None:
        return False
    handle.cancel()
    return True


def spawn_execution_timer(coro: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
    return _track_task(coro, _TIMER_TASKS)


async def _drain_tasks(*sets: set[asyncio.Task[Any]], timeout: float) -> None:
    loop = asyncio.get_running_loop()
    async with asyncio.timeout(timeout):
        while tasks := {
            task for group in sets for task in group if task.get_loop() is loop and not task.done()
        }:
            await asyncio.wait(tasks)


async def drain_background_tasks(timeout: float = 10.0, *, include_timers: bool = False) -> None:
    sets = (_BACKGROUND_TASKS, _TIMER_TASKS) if include_timers else (_BACKGROUND_TASKS,)
    await _drain_tasks(*sets, timeout=timeout)


async def drain_execution_timers(timeout: float = 5.0) -> None:
    await _drain_tasks(_TIMER_TASKS, timeout=timeout)


def recover_ai_team_turn(
    db: DatabasePool, turn: dict[str, Any], runtime: Any | None = None
) -> None:
    gid = str(turn["group_id"])
    with db.transaction() as conn:
        released = conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
            "WHERE group_id = ? AND request_id = ? AND finished = 0 AND lease_until <= ?",
            (gid, turn["request_id"], _now()),
        )
        if not released.rowcount:
            return
        row = conn.execute(
            "SELECT approver_user_id, pipeline_stage FROM bot_groups WHERE group_id = ?", (gid,)
        ).fetchone()
        if row is None or row["pipeline_stage"] not in ("planning", "executing", "checking"):
            return
        if conn.execute(
            "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ?",
            (gid, _now()),
        ).fetchone():
            return
        conn.execute(
            "UPDATE bot_groups SET pipeline_stage = 'error', error_message = ? WHERE group_id = ?",
            ("服务重启中断了任务，请重新运行。", gid),
        )
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    from .pipeline import retry_failed_task_async

    spawn_ai_team_task(
        retry_failed_task_async(
            db, gid, caller_user_id=int(row["approver_user_id"]), runtime=runtime
        )
    )
