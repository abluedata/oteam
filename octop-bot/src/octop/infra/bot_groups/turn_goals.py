"""Goal lifecycle transitions, task dispatch, delivery checks, and review progression."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from functools import partial
from typing import TYPE_CHECKING, Any, Protocol

from octop.i18n import tr
from octop.infra.bot_groups.calls import SETTLED
from octop.infra.bot_groups.checks import run_checks
from octop.infra.bot_groups.goal import CheckResult, GoalStage, GoalTask, member_turn_budget
from octop.infra.bot_groups.service import Goal, Group
from octop.infra.bot_groups.turn_speaking import Spoken
from octop.infra.bot_groups.workspace import download_artifact
from octop.infra.db.services import SharedServices
from octop.infra.errors import OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_ulid

if TYPE_CHECKING:
    from octop.infra.db.repos.bot_groups import BotGroupRepo


class GoalTurnHost(Protocol):
    services: SharedServices
    repo: BotGroupRepo
    user: User
    group: Group
    request_id: str
    token: str
    hop_limit: int | None
    goal_lock: asyncio.Lock

    async def speak(
        self,
        agent_id: str,
        names: dict[str, str],
        *,
        wrap: bool = False,
        stage_index: int | None = None,
        goal_note: str | None = None,
        goal_slot: str | None = None,
        may_pass: bool = False,
        call: dict[str, Any] | None = None,
        collect: list[dict[str, Any]] | None = None,
    ) -> Spoken: ...

    async def drain(self, names: dict[str, str]) -> None: ...


def _find_stage(goal: Goal, stage_id: str) -> GoalStage | None:
    return next((s for s in goal.stages if s.id == stage_id), None)


def activate_goal_stage(goal: Goal, stage_id: str) -> bool:
    stage = _find_stage(goal, stage_id)
    if stage is None or stage.status != "pending":
        return False
    stage.status = "active"
    return True


def move_stage_to_review(goal: Goal, stage_id: str) -> bool:
    stage = _find_stage(goal, stage_id)
    if stage is None or stage.status != "active" or any(t.status != "passed" for t in stage.tasks):
        return False
    stage.status = "review"
    return True


def block_orphan_goal_tasks(
    goal: Goal,
    stage_id: str,
    open_tasks: set[str],
    note: str,
) -> bool:
    """Tasks marked in progress without an open hand-off cannot finish: block them."""
    stage = _find_stage(goal, stage_id)
    changed = False
    for task in stage.tasks if stage else []:
        if task.status in {"working", "fixing", "reviewing"} and task.id not in open_tasks:
            task.status, task.failures = "blocked", [note]
            changed = True
    return changed


def wait_for_goal_owner(goal: Goal) -> bool:
    if goal.status != "active":
        return False
    goal.status = "waiting_user"
    return True


def update_goal_task(goal: Goal, task_id: str, **fields: Any) -> bool:
    found = goal.task(task_id)
    if found is None:
        return False
    for key, value in fields.items():
        setattr(found[1], key, value)
    return True


def goal_assignment(
    goal: Goal,
    stage: GoalStage,
    task: GoalTask,
    kind: str,
    locale: str,
) -> str:
    """The whole assignment a member reads for a Goal task, fix or review."""
    folder = "/" + goal.folder()
    files = {d.id: d for d in task.deliverables}
    lines = [
        tr(
            "bot_rooms.goal_review_task" if kind == "goal_review" else "bot_rooms.goal_task",
            locale,
            goal=goal.title,
            stage=stage.title,
            task=task.task,
        )
    ]
    if task.deliverables:
        lines.append(tr("bot_rooms.goal_files", locale, folder=folder))
        for item in task.deliverables:
            sections = f" — {', '.join(item.sections)}" if item.sections else ""
            lines.append(f"- {folder}/{item.path} ({item.file_kind() or item.kind}){sections}")
    lines.append(tr("bot_rooms.goal_checks", locale))
    for check in task.checks:
        target = files.get(check.deliverable or "")
        path = f"{folder}/{target.path}" if target else ""
        lines.append(
            "- "
            + tr(
                f"bot_rooms.goal_check_{check.kind}",
                locale,
                path=path,
                items=", ".join(check.columns or (target.sections if target else None) or []),
                text=check.text or "",
            )
        )
    if goal.constraints:
        lines.append(tr("bot_rooms.goal_constraints", locale))
        lines.extend(f"- {item}" for item in goal.constraints)
    if kind == "goal_fix" and task.failures:
        lines.append(tr("bot_rooms.goal_fix", locale))
        lines.extend(f"- {item}" for item in task.failures)
    return "\n".join(lines)


def load_turn_goal(turn: GoalTurnHost) -> Goal | None:
    row = turn.repo.get(turn.group.group_id, turn.user.id)
    return Goal.model_validate_json(row["goal"]) if row and row["goal"] else None


async def edit_turn_goal(
    turn: GoalTurnHost,
    change: Callable[[Goal], bool],
) -> Goal | None:
    """Apply ``change`` to the saved Goal; retries when another writer got there first."""
    async with turn.goal_lock:
        for _ in range(5):
            row = await asyncio.to_thread(turn.repo.get, turn.group.group_id, turn.user.id)
            if not row or not row["goal"]:
                return None
            goal = Goal.model_validate_json(row["goal"])
            if not change(goal):
                return None
            if await asyncio.to_thread(
                turn.repo.set_goal,
                turn.group.group_id,
                turn.user.id,
                goal.model_dump_json(),
                row["goal"],
            ):
                return goal
    return None


def read_room_goal_file(turn: GoalTurnHost, path: str) -> bytes | None:
    try:
        return download_artifact(turn.services, turn.user.id, turn.group.group_id, path)[1]
    except OctopError:
        return None


async def assign_goal_task(
    turn: GoalTurnHost,
    goal: Goal,
    stage: GoalStage,
    task: GoalTask,
    kind: str,
    *,
    assignment_fn: Callable[[Goal, GoalStage, GoalTask, str, str], str] = goal_assignment,
) -> None:
    target = task.assignee_id or turn.group.admin_id
    if kind == "goal_review":
        target = task.reviewer() or turn.group.admin_id
    await asyncio.to_thread(
        turn.repo.add_call,
        turn.group.group_id,
        turn.request_id,
        turn.token,
        batch_id=f"goal:{task.id}:{new_ulid()}",
        kind=kind,
        from_agent=None,
        to_agent=target,
        parent_call_id=None,
        depth=1,
        task=assignment_fn(goal, stage, task, kind, turn.user.locale),
        goal_task_id=task.id,
    )
    status = "reviewing" if kind == "goal_review" else "fixing" if kind == "goal_fix" else "working"
    await edit_turn_goal(turn, lambda g: update_goal_task(g, task.id, status=status))


async def dispatch_stage_tasks(
    turn: GoalTurnHost,
    goal: Goal,
    stage_id: str,
    *,
    assignment_fn: Callable[[Goal, GoalStage, GoalTask, str, str], str] = goal_assignment,
) -> None:
    stage = next(s for s in goal.stages if s.id == stage_id)
    for task in stage.tasks:
        if task.status == "pending":
            await assign_goal_task(
                turn, goal, stage, task, "goal_task", assignment_fn=assignment_fn
            )


async def _handle_review_result(
    turn: GoalTurnHost,
    task: GoalTask,
    spoken: Spoken,
    *,
    assignment_fn: Callable[[Goal, GoalStage, GoalTask, str, str], str] = goal_assignment,
) -> None:
    verdict = task.verdict if spoken.role == "assistant" else None
    if verdict is None:
        # The reviewer must record a verdict with group_review; no verdict blocks the task.
        await edit_turn_goal(
            turn,
            lambda g: update_goal_task(
                g,
                task.id,
                status="blocked",
                failures=[tr("bot_rooms.goal_no_verdict", turn.user.locale)],
            ),
        )
        return
    if verdict == "pass":
        await edit_turn_goal(turn, lambda g: update_goal_task(g, task.id, status="passed"))
        return

    def send_back(g: Goal) -> bool:
        _, current = g.task(task.id) or (None, None)
        if current is None:
            return False
        current.verdict = None
        if current.fix_rounds < current.max_fix_rounds:
            current.fix_rounds += 1
            current.status = "pending"
        else:
            current.status = "blocked"
        return True

    updated = await edit_turn_goal(turn, send_back)
    found = updated.task(task.id) if updated else None
    if found is not None and found[1].status == "pending":
        assert updated is not None
        await assign_goal_task(
            turn, updated, found[0], found[1], "goal_fix", assignment_fn=assignment_fn
        )


async def handle_goal_call_result(
    turn: GoalTurnHost,
    call: dict[str, Any],
    spoken: Spoken,
    *,
    run_checks_fn: Callable[..., list[CheckResult]] = run_checks,
    assignment_fn: Callable[[Goal, GoalStage, GoalTask, str, str], str] = goal_assignment,
) -> None:
    """Check a delivery; send it back with the failures while fix rounds remain."""
    goal = await asyncio.to_thread(load_turn_goal, turn)
    found = goal.task(call["goal_task_id"]) if goal else None
    if goal is None or found is None:
        return
    _stage_row, task = found
    if call["kind"] == "goal_review":
        await _handle_review_result(turn, task, spoken, assignment_fn=assignment_fn)
        return
    if spoken.role != "assistant":
        results = task.results
        failures = [tr("bot_rooms.goal_no_delivery", turn.user.locale)]
    else:
        results = await asyncio.to_thread(
            run_checks_fn,
            task,
            goal.folder(),
            partial(read_room_goal_file, turn),
        )
        failures = [r.detail for r in results if r.passed is False]
    message = [spoken.message_id] if spoken.message_id else []

    def record(g: Goal) -> bool:
        _, current = g.task(task.id) or (None, None)
        if current is None:
            return False
        current.results = results
        current.failures = failures[:10]
        current.result_message_ids = [*current.result_message_ids, *message][-20:]
        if failures:
            current.status = "pending" if current.fix_rounds < current.max_fix_rounds else "blocked"
            if current.status == "pending":
                current.fix_rounds += 1
        else:
            current.status = "reviewing" if current.reviewer() else "passed"
        return True

    updated = await edit_turn_goal(turn, record)
    found = updated.task(task.id) if updated else None
    if updated is None or found is None:
        return
    stage, task = found
    if task.status == "pending":
        await assign_goal_task(turn, updated, stage, task, "goal_fix", assignment_fn=assignment_fn)
    elif task.status == "reviewing":
        await assign_goal_task(
            turn, updated, stage, task, "goal_review", assignment_fn=assignment_fn
        )


async def _admin_goal_turn(
    turn: GoalTurnHost,
    goal: Goal,
    stage_id: str | None,
    kind: str,
    names: dict[str, str],
) -> bool:
    """Wake the administrator about the Goal; returns whether the Goal changed."""
    index = next((i for i, s in enumerate(goal.stages) if s.id == stage_id), len(goal.stages))
    prefix = f"stage-{index}:wrap:goal-{kind}-" if stage_id else f"wrap:goal-{kind}-"
    saved = await asyncio.to_thread(
        turn.repo.messages, turn.group.group_id, request_id=turn.request_id, internal=True
    )
    attempt = sum(1 for m in saved if m["slot"].startswith(prefix))
    texts = {m["message_id"]: m["text"] for m in saved}
    stage = next((s for s in goal.stages if s.id == stage_id), None)
    brief = {
        "goal": goal.title,
        "criteria": goal.criteria,
        "folder": "/" + goal.folder(),
        "stage": stage.model_dump(mode="json") if stage else None,
        "latest_deliveries": {
            t.id: texts.get(t.result_message_ids[-1], "")[-2000:]
            for t in (stage.tasks if stage else [])
            if t.result_message_ids
        },
    }
    note = (
        tr(f"bot_rooms.goal_{kind}", turn.user.locale)
        + "\n\n"
        + json.dumps(brief, ensure_ascii=False)
    )
    before = goal.model_dump_json()
    await turn.speak(
        turn.group.admin_id,
        names,
        wrap=True,
        stage_index=index,
        goal_note=note,
        goal_slot=f"{prefix}{attempt}",
    )
    after = await asyncio.to_thread(load_turn_goal, turn)
    return after is not None and after.model_dump_json() != before


async def advance_goal(
    turn: GoalTurnHost,
    names: dict[str, str],
    *,
    assignment_fn: Callable[[Goal, GoalStage, GoalTask, str, str], str] = goal_assignment,
) -> None:
    """Advance the active Goal: dispatch tasks, check deliveries, ask for acceptance.

    Member work runs as hand-offs (``goal_task``/``goal_fix``) through ``drain``; the
    program checks each delivery and sends it back with the failures while fix rounds
    remain. The administrator is woken to accept a stage, to handle a blocked task and
    to complete the Goal; two wake-ups in a row that change nothing leave the Goal
    waiting for the owner.
    """
    idle = 0
    while True:
        goal = await asyncio.to_thread(load_turn_goal, turn)
        if goal is None or goal.status != "active":
            return
        turn.hop_limit = member_turn_budget(goal)
        stage = goal.current()
        if stage is None:
            changed = await _admin_goal_turn(turn, goal, None, "final", names)
        elif stage.status == "pending":
            await edit_turn_goal(turn, partial(activate_goal_stage, stage_id=stage.id))
            continue
        elif stage.status == "active":
            if any(t.status == "pending" for t in stage.tasks):
                await dispatch_stage_tasks(turn, goal, stage.id, assignment_fn=assignment_fn)
                continue
            if any(t.status in {"working", "fixing", "reviewing"} for t in stage.tasks):
                await turn.drain(names)
                state = await asyncio.to_thread(
                    turn.repo.turn_state, turn.group.group_id, turn.request_id
                )
                if state is None or state["paused"]:
                    return
                open_tasks = {
                    c["goal_task_id"]
                    for c in await asyncio.to_thread(
                        turn.repo.calls, turn.group.group_id, turn.request_id
                    )
                    if c["status"] not in SETTLED
                }
                note = tr("bot_rooms.goal_no_delivery", turn.user.locale)
                await edit_turn_goal(
                    turn,
                    partial(
                        block_orphan_goal_tasks,
                        stage_id=stage.id,
                        open_tasks=open_tasks,
                        note=note,
                    ),
                )
                continue
            if all(t.status == "passed" for t in stage.tasks):
                await edit_turn_goal(turn, partial(move_stage_to_review, stage_id=stage.id))
                continue
            changed = await _admin_goal_turn(turn, goal, stage.id, "blocked", names)
        else:
            changed = await _admin_goal_turn(turn, goal, stage.id, "review", names)
        idle = 0 if changed else idle + 1
        if idle >= 2:
            if await edit_turn_goal(turn, wait_for_goal_owner):
                await asyncio.to_thread(
                    turn.repo.event,
                    turn.group.group_id,
                    turn.request_id,
                    f"event:waiting_user:{new_ulid()}",
                    tr("bot_rooms.goal_waiting_user", turn.user.locale),
                )
            return


__all__ = [
    "GoalTurnHost",
    "activate_goal_stage",
    "advance_goal",
    "assign_goal_task",
    "block_orphan_goal_tasks",
    "dispatch_stage_tasks",
    "edit_turn_goal",
    "goal_assignment",
    "handle_goal_call_result",
    "load_turn_goal",
    "move_stage_to_review",
    "read_room_goal_file",
    "update_goal_task",
    "wait_for_goal_owner",
]
