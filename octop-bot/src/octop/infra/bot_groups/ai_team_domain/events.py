"""Real-time SSE event hub and DB-backed task lease & crash recovery helpers."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import threading
import time
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _insert_group_message, _json_object, _now, assert_legacy_task
from .event_hub import TaskEventHub as TaskEventHub
from .event_hub import task_event_hub as task_event_hub
from .pipeline_guards import DRAFT_STAGES, apply_pipeline_stage

LEASE_SECONDS = 120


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
    suffix = " FOR UPDATE" if db_dialect in ("postgres", "postgresql") else ""
    row = conn.execute(
        "SELECT control_scope FROM bot_groups WHERE group_id = ?" + suffix,
        (group_id,),
    ).fetchone()
    assert_legacy_task(conn, row)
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
        "WHERE group_id = ? AND finished = 0 AND lease_until <= ? AND request_id LIKE ?",
        (group_id, ts, "ai-team:%"),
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
    on_lease_lost: Callable[[], None] | None = None,
) -> AsyncIterator[None]:
    """Periodically extend the DB task lease; actively self-cancel if lost or past hard deadline."""
    if lease_info is None:
        yield
        return

    req_id, token = lease_info
    stop_evt = asyncio.Event()
    deadline_mono = time.monotonic() + max(10.0, LEASE_SECONDS - 5.0)

    async def _beat() -> None:
        nonlocal deadline_mono
        while not stop_evt.is_set():
            wait_s = min(interval, max(0.5, deadline_mono - time.monotonic()))
            try:
                await asyncio.wait_for(stop_evt.wait(), timeout=wait_s)
                break
            except TimeoutError:
                refreshed: bool | None = None
                with contextlib.suppress(Exception):
                    refreshed = await asyncio.to_thread(
                        refresh_task_lease, db, group_id, req_id, token
                    )
                if refreshed is True:
                    deadline_mono = time.monotonic() + max(10.0, LEASE_SECONDS - 5.0)
                    continue
                if refreshed is False or time.monotonic() >= deadline_mono:
                    if on_lease_lost is not None:
                        with contextlib.suppress(Exception):
                            on_lease_lost()
                    break

    beat_task = asyncio.create_task(_beat())
    try:
        yield
    finally:
        stop_evt.set()
        beat_task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await beat_task


def refresh_task_lease(db: DatabasePool, group_id: str, request_id: str, token: str) -> bool:
    now = _now()
    with db.transaction() as conn:
        res = conn.execute(
            "UPDATE bot_group_turns SET lease_until = ? "
            "WHERE group_id = ? AND request_id = ? AND lease_token = ? "
            "AND finished = 0 AND lease_until > ?",
            (now + LEASE_SECONDS, group_id, request_id, token, now),
        )
        return bool(res.rowcount)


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
    run_exited: threading.Event = field(default_factory=threading.Event)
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
_EXITING_RUNS: dict[tuple[int, str], list[PipelineRunHandle]] = {}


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
        prev = _PIPELINE_RUNS.get(key)
        if prev is not None and not prev.run_exited.is_set():
            _EXITING_RUNS.setdefault(key, []).append(prev)
        _PIPELINE_RUNS[key] = handle

    def _cleanup(_done: asyncio.Task[Any]) -> None:
        handle.run_exited.set()
        with _PIPELINE_RUNS_LOCK:
            if _PIPELINE_RUNS.get(key) is handle:
                _PIPELINE_RUNS.pop(key, None)
            exiting = _EXITING_RUNS.get(key)
            if exiting:
                _EXITING_RUNS[key] = [h for h in exiting if not h.run_exited.is_set()]
                if not _EXITING_RUNS[key]:
                    _EXITING_RUNS.pop(key, None)

    task.add_done_callback(_cleanup)
    return handle


def mark_pipeline_run_exited(db: DatabasePool, group_id: str, request_id: str) -> None:
    """Mark the whole pipeline run (all stages & child processes) completely exited."""
    key = (id(db), group_id)
    with _PIPELINE_RUNS_LOCK:
        cur = _PIPELINE_RUNS.get(key)
        if cur is not None and cur.request_id == request_id:
            cur.run_exited.set()
            _PIPELINE_RUNS.pop(key, None)
        exiting = _EXITING_RUNS.get(key)
        if exiting:
            for item in exiting:
                if item.request_id == request_id:
                    item.run_exited.set()
            _EXITING_RUNS[key] = [h for h in exiting if not h.run_exited.is_set()]
            if not _EXITING_RUNS[key]:
                _EXITING_RUNS.pop(key, None)


async def await_previous_pipeline_exit(
    db: DatabasePool,
    group_id: str,
    *,
    exclude_request_id: str = "",
    timeout: float = 15.0,
) -> None:
    """Wait until any prior in-process pipeline run for *group_id* has fully exited."""
    key = (id(db), group_id)
    with _PIPELINE_RUNS_LOCK:
        candidates: list[PipelineRunHandle] = list(_EXITING_RUNS.get(key, ()))
        cur = _PIPELINE_RUNS.get(key)
        if cur is not None:
            candidates.append(cur)
    pending = [
        h.run_exited
        for h in candidates
        if h.request_id != exclude_request_id and not h.run_exited.is_set()
    ]
    for evt in pending:
        await asyncio.to_thread(evt.wait, timeout)


def cancel_running_pipeline(db: DatabasePool, group_id: str) -> bool:
    key = (id(db), group_id)
    with _PIPELINE_RUNS_LOCK:
        handle = _PIPELINE_RUNS.get(key)
        if handle is not None and not handle.run_exited.is_set():
            _EXITING_RUNS.setdefault(key, []).append(handle)
        _PIPELINE_RUNS.pop(key, None)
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


def _interrupt_sop_node(
    conn: Any, run: Any, version: int, now: int, key: str, request_id: str
) -> bool:
    """Record lost execution without inferring an exit code or replaying external actions."""
    states = json.loads(run["node_states_json"])
    # A repair and its rechecks share one lease. The original turn names the repair.
    key = next((k for k, s in states.items() if s.get("lease_request_id") == request_id), key)
    state = states.get(key, {})
    if state.get("status") != "running" or state.get("lease_request_id", request_id) != request_id:
        return False
    node = next(n for n in json.loads(run["graph_json"])["nodes"] if n["id"] == key)
    reason = "节点执行中断，结果尚未确认。请核对已有更改后手动重跑。"
    receipt = new_ulid()
    state.pop("lease_request_id", None)
    state.setdefault("receipt_versions", {})[receipt] = version
    state.update(
        status="failed",
        summary=reason,
        exit_code=None,
        attempt=state["attempt"] + 1,
        last_receipt_id=receipt,
        deliverable_version=version,
    )
    conn.execute(
        "UPDATE task_sop_runs SET status='blocked', node_states_json=?, updated_at=? WHERE run_id=?",
        (json.dumps(states), now, run["run_id"]),
    )
    conn.execute(
        """INSERT INTO sop_node_receipts
           (receipt_id,run_id,group_id,node_id,attempt,node_kind,check_id,passed,summary,created_at)
           VALUES (?,?,?,?,?,?,?,0,?,?)""",
        (
            receipt,
            run["run_id"],
            run["group_id"],
            key,
            state["attempt"],
            node["kind"],
            node["check_id"],
            reason,
            now,
        ),
    )
    conn.execute(
        """INSERT INTO sop_transitions
           (transition_id,run_id,group_id,from_node_id,action,actor_user_id,actor_name,reason,receipt_id,created_at)
           VALUES (?,?,?,?,'interrupted',0,'系统',?,?,?)""",
        (new_ulid(), run["run_id"], run["group_id"], key, reason, receipt, now),
    )
    return True


def recover_ai_team_turn(
    db: DatabasePool,
    turn: dict[str, Any],
    runtime: Any | None = None,
    *,
    failed_token: str | None = None,
) -> None:
    gid = str(turn["group_id"])
    req_id = str(turn["request_id"])
    sop_stage = ""
    with db.transaction() as conn:
        # Enforce canonical lock order: bot_groups FIRST, then bot_group_turns.
        suffix = " FOR UPDATE" if db.dialect in ("postgres", "postgresql") else ""
        row = conn.execute(
            "SELECT approver_user_id, pipeline_stage, current_version FROM bot_groups "
            "WHERE group_id = ? AND group_kind = 'task' AND control_scope = ''" + suffix,
            (gid,),
        ).fetchone()
        now = _now()
        released = conn.execute(
            "UPDATE bot_group_turns SET finished = 1, lease_until = 0 "
            "WHERE group_id = ? AND request_id = ? AND finished = 0 "
            "AND (lease_until <= ? OR lease_token = ?)",
            (gid, req_id, now, failed_token),
        )
        if row is None:
            return
        sop_node = ""
        if req_id.startswith("ai-team:sop:"):
            lease = conn.execute(
                "SELECT input_json FROM bot_group_turns WHERE group_id=? AND request_id=? AND finished=1",
                (gid, req_id),
            ).fetchone()
            if lease is None:
                return
            sop_node = _json_object(lease["input_json"]).get("node_id", "")
            if not sop_node:
                return
        elif not released.rowcount or row["pipeline_stage"] not in DRAFT_STAGES:
            return
        other_active = conn.execute(
            "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ?",
            (gid, now),
        ).fetchone()
        if other_active and not sop_node:
            return
        run = conn.execute(
            "SELECT * FROM task_sop_runs WHERE group_id=?" + suffix, (gid,)
        ).fetchone()
        if run is not None:
            if sop_node and not _interrupt_sop_node(
                conn, run, row["current_version"], now, sop_node, req_id
            ):
                return
            if other_active:
                return
            sop_stage = row["pipeline_stage"]
            if sop_stage in DRAFT_STAGES:
                sop_stage = "approved" if run["status"] == "signed_off" else "awaiting_human"
                apply_pipeline_stage(conn, gid, sop_stage)
        elif sop_node:
            return
        else:
            conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'error', error_message = ? WHERE group_id = ?",
                ("服务重启中断了任务，请重新运行。", gid),
            )
            approver_uid = int(row["approver_user_id"])
    if sop_stage:
        task_event_hub.publish(gid, "stage_changed", {"pipeline_stage": sop_stage})
        return
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    from .pipeline import retry_failed_task_async

    async def _recover_run() -> None:
        try:
            await retry_failed_task_async(db, gid, caller_user_id=approver_uid, runtime=runtime)
        except OctopError as exc:
            err_msg = str(exc.message or exc)
            with db.transaction() as c2:
                r2 = c2.execute(
                    "SELECT pipeline_stage FROM bot_groups WHERE group_id = ?" + suffix,
                    (gid,),
                ).fetchone()
                has_active = c2.execute(
                    "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ?",
                    (gid, _now()),
                ).fetchone()
                if r2 is not None and r2["pipeline_stage"] == "error" and not has_active:
                    c2.execute(
                        "UPDATE bot_groups SET error_message = ? WHERE group_id = ?",
                        (err_msg[:300], gid),
                    )
            task_event_hub.publish(
                gid, "error", {"pipeline_stage": "error", "error_message": err_msg[:300]}
            )

    spawn_ai_team_task(_recover_run())
