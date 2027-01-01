"""Coordinate task-scoped SOP work on the AI Team background queue."""

from __future__ import annotations

import asyncio
import logging
import threading
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.transaction import RunPool

from .common import AiTeamInputError, _task_row
from .events import (
    PipelineRunHandle,
    acquire_task_lease_in_conn,
    recover_ai_team_turn,
    release_task_lease,
    spawn_ai_team_task,
    task_event_hub,
    task_lease_heartbeat,
)
from .pipeline_guards import EXEC_STAGES, ExpiredPipelineLeaseError
from .sop_checks import sop_input_content
from .sop_models import sop_recheck_path
from .sop_runtime import SopExecution
from .sop_store import sop_conflict
from .sop_subflow import sub_decision_input, sub_decisions

type Data = dict[str, Any]
logger = logging.getLogger(__name__)


def _next_node(
    db: DatabasePool, user: int, snapshot: Data, runtime: Any, caller_user: Any
) -> tuple[SopExecution, str] | None:
    group = snapshot["group_id"]
    if any(s["status"] == "running" for s in snapshot["node_states"].values()):
        return None
    if snapshot["status"] not in ("signed_off", "blocked"):
        current = SopExecution(db, user, group, None, runtime=runtime, caller_user=caller_user)
        key = current.flow.next_automatic()
        if key and current.task["pipeline_stage"] not in EXEC_STAGES:
            return current, key
    stage = "approved" if snapshot["status"] == "signed_off" else "awaiting_human"
    task_event_hub.publish(group, "stage_changed", {"pipeline_stage": stage})
    return None


def dispatch_sop(
    db: DatabasePool, user: int, snapshot: Data, *, runtime: Any, caller_user: Any
) -> Data:
    if pending := _next_node(db, user, snapshot, runtime, caller_user):
        run, key = pending
        lease, snapshot = _reserve_node(run, key)
        spawn_ai_team_task(_perform(run, key, lease, feedback="", advance=True))
    return snapshot


async def dispatch_sop_async(
    db: DatabasePool, user: int, snapshot: Data, *, runtime: Any, caller_user: Any
) -> Data:
    pending = await asyncio.to_thread(_next_node, db, user, snapshot, runtime, caller_user)
    return await _enqueue(*pending) if pending else snapshot


def _reserve_node(run: SopExecution, key: str) -> tuple[tuple[str, str], Data]:
    run.flow.require_waiting(key)
    db, group = run.db, run.group
    scoped = RunPool(db)
    with scoped.transaction() as conn:
        task = _task_row(conn, scoped, group, run.user, lock=True)
        if task["pipeline_stage"] in EXEC_STAGES:
            raise AiTeamInputError("请先结束当前执行流程")
        lease = acquire_task_lease_in_conn(conn, db.dialect, group, "sop", {"node_id": key})
        run.flow.states[key].update(status="running", lease_request_id=lease[0])
        snapshot = run.save(transaction=scoped)
    task_event_hub.publish(
        group, "stage_changed", {"pipeline_stage": "executing", "request_id": lease[0]}
    )
    return lease, snapshot


async def _enqueue(
    run: SopExecution, key: str, *, feedback: str = "", advance: bool = True
) -> Data:
    lease, snapshot = await asyncio.to_thread(_reserve_node, run, key)
    spawn_ai_team_task(_perform(run, key, lease, feedback, advance))
    return snapshot


async def _perform_node(
    run: SopExecution, key: str, payload: Data, feedback: str, *, first_manual_check: bool
) -> AiTeamInputError | None:
    state = run.flow.states[key]
    state.pop("lease_request_id", None)
    state["status"] = "waiting"
    context = run.content
    if feedback and run.flow.nodes[key]["kind"] == "agent":
        context = run.outputs.get(key, context)
    try:
        await run.perform(run.flow, key, payload, context, feedback=feedback)
    except ExpiredPipelineLeaseError:
        raise
    except Exception as exc:
        if isinstance(exc, OctopError) and exc.code == ErrorCode.FORBIDDEN:
            raise
        if first_manual_check and isinstance(exc, AiTeamInputError):
            # Invalid initial input remains editable and cannot create a draft.
            run.generated.clear()
            return exc
        if not isinstance(exc, OctopError):
            logger.exception("SOP node %s failed for %s", key, run.group)
        reason = exc.message if isinstance(exc, OctopError) else "节点执行异常，请重试"
        run.record(run.flow, key, {"passed": False, "summary": reason}, run.content)
    return None


async def _perform(
    request: SopExecution,
    key: str,
    lease: tuple[str, str],
    feedback: str,
    advance: bool,
    payload: Data | None = None,
    recheck: str | None = None,
    first_manual_check: bool = False,
) -> Data:
    db, user, group = request.db, request.user, request.group
    runtime, caller_user = request.runtime, request.caller_user
    task = asyncio.current_task()
    assert task is not None
    handle = PipelineRunHandle(*lease, task, threading.Event())
    try:
        path = sop_recheck_path(request.flow.graph, recheck) if recheck else None
        async with task_lease_heartbeat(db, group, lease, on_lease_lost=handle.cancel):
            while True:
                run = await asyncio.to_thread(
                    SopExecution,
                    db,
                    user,
                    group,
                    request.team,
                    runtime=runtime,
                    caller_user=caller_user,
                    lease=lease,
                    handle=handle,
                )
                invalid = await _perform_node(
                    run, key, payload or {}, feedback, first_manual_check=first_manual_check
                )
                next_key = run.flow.next_automatic(path) if path else None
                if next_key:
                    # Commit this result and hand the lease to the next node atomically.
                    run.flow.states[next_key].update(status="running", lease_request_id=lease[0])
                snapshot = await asyncio.to_thread(run.save)
                if not next_key:
                    break
                key, payload, feedback = next_key, None, ""
    except (asyncio.CancelledError, Exception):
        await asyncio.to_thread(
            recover_ai_team_turn,
            db,
            {"group_id": group, "request_id": lease[0]},
            failed_token=lease[1],
        )
        raise
    await asyncio.to_thread(release_task_lease, db, group, *lease)
    if advance:
        return await dispatch_sop_async(
            db, user, snapshot, runtime=runtime, caller_user=caller_user
        )
    task_event_hub.publish(group, "stage_changed", {"pipeline_stage": "awaiting_human"})
    if invalid:
        raise invalid
    return snapshot


def _validate_sub_submission(run: SopExecution, key: str, payload: Data) -> None:
    """Reject stale or unauthorized responses before reserving or resetting the node."""
    choices = sub_decisions(payload)
    if not choices:
        return
    state = run.flow.states[key]
    if (
        payload.get("expected_run_rev", run.row["run_rev"]) != run.row["run_rev"]
        or payload.get("expected_deliverable_version", run.delivery_version) != run.delivery_version
        or (state.get("sub_decisions") and state["deliverable_version"] != run.delivery_version)
    ):
        raise sop_conflict("流程或交付物已更新，请刷新后重新确认")
    for prompt in state.get("sub_decisions", []):
        sub_decision_input(
            prompt,
            choices.get(prompt["node_id"]),
            is_approver=run.user == run.task["approver_user_id"],
        )


async def _execute(
    run: SopExecution, node_id: str, payload: Data | None, *, rerun: bool = False
) -> Data:
    kind = run.flow.node(node_id)["kind"]
    if kind == "sub":
        _validate_sub_submission(run, node_id, payload or {})
    if rerun:
        run.flow.reset(node_id)
        run.log("rerun", node_id)
        if kind == "human":
            return await asyncio.to_thread(run.save)
    elif run.flow.prepare_repeat(node_id, run.delivery_version):
        run.log("rerun", node_id)
    if kind == "agent" and not sop_input_content(payload or {}, {}):
        return await _enqueue(run, node_id)
    if kind in ("sub", "check", "preview"):
        first_check = kind != "sub" and node_id not in run.attempts
        lease, _ = await asyncio.to_thread(_reserve_node, run, node_id)
        return await _perform(
            run,
            node_id,
            lease,
            feedback="",
            advance=False,
            payload=payload,
            first_manual_check=first_check,
        )
    await run.perform(run.flow, node_id, payload or {}, run.content)
    return await asyncio.to_thread(run.save)


async def execute_sop_node(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    node_id: str,
    *,
    payload: Data | None = None,
    team_id: str | None = None,
    runtime: Any = None,
    caller_user: Any = None,
) -> Data:
    run = await asyncio.to_thread(
        SopExecution,
        db,
        caller_user_id,
        group_id,
        team_id,
        runtime=runtime,
        caller_user=caller_user,
    )
    return await _execute(run, node_id, payload)


async def trigger_sop_rework(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    node_id: str,
    *,
    reason: str = "",
    edge_id: str | None = None,
    fix_payload: Data | None = None,
    auto_recheck: bool = True,
    team_id: str | None = None,
    runtime: Any = None,
    caller_user: Any = None,
) -> Data:
    run = await asyncio.to_thread(
        SopExecution,
        db,
        caller_user_id,
        group_id,
        team_id,
        runtime=runtime,
        caller_user=caller_user,
    )
    flow = run.flow
    edge = flow.rework_edge(node_id, run.counts, edge_id=edge_id)
    target, eid = edge["to"], edge["id"]
    run.counts[eid] = run.counts.get(eid, 0) + 1
    run.log("rework", node_id, reason, flow.states[node_id]["last_receipt_id"], target, eid)
    feedback = f"\n请根据检查结果修复：{flow.states[node_id]['summary']}\n{reason}"
    flow.reset(target)
    kind = flow.nodes[target]["kind"]
    if kind == "human":
        return await asyncio.to_thread(run.save)
    if kind == "agent" and not sop_input_content(fix_payload or {}, {}):
        return await _enqueue(run, target, feedback=feedback, advance=auto_recheck)
    # A manual fix can also reach a slow subflow on its automatic recheck path.
    lease, _ = await asyncio.to_thread(_reserve_node, run, target)
    return await _perform(
        run,
        target,
        lease,
        feedback=feedback,
        advance=False,
        payload=fix_payload,
        recheck=node_id if auto_recheck else None,
    )


async def rerun_sop_from_node(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    node_id: str,
    *,
    payload: Data | None = None,
    team_id: str | None = None,
    runtime: Any = None,
    caller_user: Any = None,
) -> Data:
    run = await asyncio.to_thread(
        SopExecution,
        db,
        caller_user_id,
        group_id,
        team_id,
        runtime=runtime,
        caller_user=caller_user,
    )
    return await _execute(run, node_id, payload, rerun=True)
