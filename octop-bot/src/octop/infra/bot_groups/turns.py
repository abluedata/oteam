"""Execute a room turn via the normal Octop gateway and per-member checkpoints."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any

from octop.i18n import tr
from octop.infra.bot_groups.calls import SETTLED, running_threads
from octop.infra.bot_groups.checks import run_checks
from octop.infra.bot_groups.service import (
    Goal,
    Group,
    Message,
    eligible_members,
    group_row,
    list_messages,
)
from octop.infra.bot_groups.turn_goals import (
    activate_goal_stage,
    advance_goal,
    block_orphan_goal_tasks,
    edit_turn_goal,
    goal_assignment,
    handle_goal_call_result,
    load_turn_goal,
    move_stage_to_review,
    read_room_goal_file,
    update_goal_task,
    wait_for_goal_owner,
)
from octop.infra.bot_groups.turn_speaking import (
    Spoken,
    collect_batch_results,
    has_call_batch,
    is_pass_reply,
    mentions,
    normalized_words,
    room_request,
    show_room_history,
    slot_message_id,
    speak_member_turn,
)
from octop.infra.bot_groups.workspace import require_artifacts, room_root
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_ulid

if TYPE_CHECKING:
    from octop.infra.server import AppRuntime

# Rounds of hand-offs in a row without progress before the turn pauses.
STALL_ROUNDS = 3

# Backward-compatible private helper aliases on the facade module.
_normalized = normalized_words
_is_pass = is_pass_reply
_activate = activate_goal_stage
_to_review = move_stage_to_review
_orphans = block_orphan_goal_tasks
_wait_for_owner = wait_for_goal_owner
_set_task = update_goal_task


class RoomTurn:
    def __init__(
        self,
        services: SharedServices,
        runtime: AppRuntime,
        user: User,
        group: Group,
        request_id: str,
        token: str,
        text: str,
        attachment_paths: list[str],
    ) -> None:
        self.services = services
        self.repo = services.repos.bot_group_repo
        self.runtime = runtime
        self.user = user
        self.group = group
        self.request_id = request_id
        self.token = token
        self.text = text
        self.attachment_paths = attachment_paths
        # Rounds in a row without new files, Goal changes or new words (in this process).
        self._stalls = 0
        self._said: set[str] = set()
        # A Goal run budgets member turns from its plan instead of the group's hop limit.
        self.hop_limit: int | None = None
        self.goal_lock = asyncio.Lock()
        self._goal_lock = self.goal_lock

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
    ) -> Spoken:
        return await speak_member_turn(
            self,
            agent_id,
            names,
            wrap=wrap,
            stage_index=stage_index,
            goal_note=goal_note,
            goal_slot=goal_slot,
            may_pass=may_pass,
            call=call,
            collect=collect,
            group_row_fn=group_row,
            eligible_members_fn=eligible_members,
        )

    def _message_id(self, slot: str) -> str | None:
        return slot_message_id(self.repo, self.group.group_id, self.request_id, slot)

    def _has_batch(self, batch: str) -> bool:
        return has_call_batch(self.repo, self.group.group_id, self.request_id, batch)

    def _results(self, batch: list[dict[str, Any]], names: dict[str, str]) -> list[dict[str, Any]]:
        return collect_batch_results(self.repo, self.group.group_id, self.request_id, batch, names)

    async def run(self, names: dict[str, str], explicit: list[str]) -> None:
        """Invite the owner's addressees, then run the hand-offs they make until settled."""
        group = self.group
        first = explicit or mentions(self.text, names)
        sequential = not first and group.reply_mode == "all_members"
        targets = first or (list(names) if sequential else [group.admin_id])
        if sequential:
            # Everyone answers in turn; members other than the administrator may pass.
            for key in targets:
                await self.speak(key, names, may_pass=key != group.admin_id and len(names) > 1)
        else:
            await asyncio.gather(*(self.speak(key, names) for key in targets))
        await self.drain(names)

    async def drain(self, names: dict[str, str]) -> None:
        """Run queued hand-offs and wake delegators whose batch settled, a round at a time.

        A member works on one thing at a time in a group. Each member turn started here
        counts against the group's hop limit; reaching it pauses the turn.
        """
        group_id, request_id = self.group.group_id, self.request_id
        while True:
            state = await asyncio.to_thread(self.repo.turn_state, group_id, request_id)
            if state is None or state["paused"]:
                return
            calls = await asyncio.to_thread(self.repo.calls, group_id, request_id)
            saved = {
                m["slot"]
                for m in await asyncio.to_thread(
                    self.repo.messages, group_id, request_id=request_id, internal=True
                )
            }
            by_id = {c["call_id"]: c for c in calls}
            batches: dict[str, list[dict[str, Any]]] = {}
            for c in calls:
                batches.setdefault(c["batch_id"], []).append(c)
            busy: set[str] = set()
            jobs: list[tuple[str, Any]] = []
            for key, rows in batches.items():
                owner = rows[0]["from_agent"]
                parent = by_id.get(rows[0]["parent_call_id"] or "")
                if (
                    owner is None
                    or owner in busy
                    or any(r["status"] not in SETTLED for r in rows)
                    or {f"collect:{key}", f"wrap:collect:{key}"} & saved
                    or (parent is not None and parent["status"] in SETTLED)
                ):
                    continue
                jobs.append(("collect", rows))
                busy.add(owner)
            for c in calls:
                # A "running" call at the start of a round was left by an interrupted process.
                if c["status"] in {"queued", "running"} and c["to_agent"] not in busy:
                    jobs.append(("call", c))
                    busy.add(c["to_agent"])
            if not jobs:
                return
            limit = self.hop_limit or state["max_hops"]
            granted = await asyncio.to_thread(
                self.repo.take_hops, group_id, request_id, self.token, len(jobs), limit
            )
            if not granted:
                await self.pause("limit", limit=limit)
                return
            before = await asyncio.to_thread(self._footprint)
            spoken = await asyncio.gather(
                *(self._run_job(kind, item, names) for kind, item in jobs[:granted])
            )
            if await asyncio.to_thread(self._footprint) != before or self._new_words(spoken):
                self._stalls = 0
            else:
                self._stalls += 1
                if self._stalls >= STALL_ROUNDS:
                    await self.pause("no_progress", rounds=STALL_ROUNDS)
                    return

    def _footprint(self) -> tuple[str, str]:
        """Hard signals of progress: the group's files and its Goal."""
        root = room_root(self.services, self.user.id, self.group.group_id)
        files = hashlib.sha256()
        if root.is_dir():
            for folder, dirs, names in sorted(os.walk(root)):
                dirs[:] = sorted(d for d in dirs if not d.startswith("."))
                for name in sorted(names):
                    path = Path(folder) / name
                    with suppress(OSError):
                        info = path.stat()
                        files.update(
                            f"{path.relative_to(root).as_posix()}|{info.st_size}|"
                            f"{info.st_mtime_ns}\n".encode()
                        )
        goal = self.repo.get(self.group.group_id, self.user.id) or {}
        return files.hexdigest(), str(goal.get("goal") or "")

    def _new_words(self, spoken: list[Spoken | None]) -> bool:
        """Whether a member said something it had not said before in this turn."""
        fresh = False
        for item in spoken:
            if item is None:
                continue
            key = hashlib.sha256(_normalized(item.text).encode()).hexdigest()
            if key not in self._said:
                self._said.add(key)
                fresh = True
        return fresh

    async def _run_job(self, kind: str, item: Any, names: dict[str, str]) -> Spoken | None:
        if kind == "call":
            call_id = item["call_id"]
            if not await asyncio.to_thread(
                self.repo.move_call, call_id, "running", only_from=("queued", "running")
            ):
                return None
            spoken = await self.speak(item["to_agent"], names, call=item)
            status = (
                "waiting"
                if spoken.created_batch
                else "done"
                if spoken.role == "assistant"
                else "failed"
            )
            await asyncio.to_thread(
                self.repo.move_call,
                call_id,
                status,
                result_message_id=spoken.message_id,
                only_from=("running",),
            )
            if item["goal_task_id"]:
                await self._after_goal_call(item, spoken)
            return spoken
        spoken = await self.speak(item[0]["from_agent"], names, collect=item)
        parent = item[0]["parent_call_id"]
        if parent and not spoken.created_batch:
            await asyncio.to_thread(
                self.repo.move_call,
                parent,
                "done" if spoken.role == "assistant" else "failed",
                result_message_id=spoken.message_id,
                only_from=("waiting",),
            )
        return spoken

    async def pause(self, reason: str, **values: Any) -> None:
        group_id, request_id = self.group.group_id, self.request_id
        if await asyncio.to_thread(self.repo.pause, group_id, request_id, reason):
            await asyncio.to_thread(
                self.repo.event,
                group_id,
                request_id,
                f"event:{reason}:{new_ulid()}",
                tr(f"bot_rooms.paused_{reason}", self.user.locale, **values),
            )

    async def run_goal(self, names: dict[str, str]) -> None:
        await advance_goal(self, names, assignment_fn=goal_assignment)

    def _goal(self) -> Goal | None:
        return load_turn_goal(self)

    async def _edit_goal(self, change: Callable[[Goal], bool]) -> Goal | None:
        return await edit_turn_goal(self, change)

    async def _after_goal_call(self, call: dict[str, Any], spoken: Spoken) -> None:
        await handle_goal_call_result(
            self,
            call,
            spoken,
            run_checks_fn=run_checks,
            assignment_fn=goal_assignment,
        )

    def _read_room_file(self, path: str) -> bytes | None:
        return read_room_goal_file(self, path)


async def run_confirmed_goal(
    services: SharedServices, runtime: AppRuntime, user: User, group_id: str, goal: Goal
) -> None:
    digest = hashlib.sha256(goal.model_dump_json().encode()).hexdigest()
    await send_message(
        services,
        runtime,
        user,
        group_id,
        text=tr("bot_rooms.activation", user.locale, title=goal.title),
        mention_ids=[],
        request_id=f"goal-{digest}",
        goal_run=True,
    )


async def send_message(
    services: SharedServices,
    runtime: AppRuntime,
    user: User,
    group_id: str,
    *,
    text: str,
    mention_ids: list[str],
    request_id: str,
    goal_run: bool = False,
    attachment_paths: list[str] | None = None,
    owner_commands: bool = False,
) -> list[Message]:
    row = await asyncio.to_thread(group_row, services, user.id, group_id)
    group = Group.from_record(row)
    explicit = list(dict.fromkeys(mention_ids))
    if any(key not in group.member_ids for key in explicit):
        raise OctopError.localized(ErrorCode.TEAM_MEMBER_INVALID)
    repo = services.repos.bot_group_repo
    paths = list(dict.fromkeys(attachment_paths or ()))
    if not text.strip() and not paths:
        raise OctopError.localized(ErrorCode.SLASH_BAD_ARGS)
    if paths and not await asyncio.to_thread(repo.has_turn, group_id, request_id):
        await asyncio.to_thread(require_artifacts, services, user.id, group_id, paths)
    activate = None
    command = text.strip().casefold().rstrip("。.!！")
    resume = command in {"继续执行目标", "resume goal"}
    if (
        owner_commands
        and not explicit
        and not paths
        and (
            resume
            or command
            in {
                "激活",
                "激活目标",
                "确认激活",
                "开始执行",
                "activate",
                "activate goal",
                "start the plan",
            }
        )
        and row["goal"]
    ):
        goal = Goal.model_validate_json(row["goal"])
        previous_run = await asyncio.to_thread(repo.was_goal_run, group_id, request_id)
        if previous_run is not None:
            goal_run = previous_run
        elif resume and goal.status == "active":
            activate = (user.id, row["goal"], row["goal"])
            goal_run = True
        elif not resume and goal.status == "draft" and goal.criteria.strip() and goal.stages:
            # The saved draft is the plan the owner approved. A generated status
            # block cannot approve a plan or substitute different assignments.
            goal.status = "active"
            activate = (user.id, row["goal"], goal.model_dump_json())
            goal_run = True
        else:
            raise OctopError.localized(
                ErrorCode.SLASH_BAD_ARGS,
                details={"reason": tr("bot_rooms.no_activatable_goal", user.locale)},
            )
    token = new_ulid()
    inputs: list[Any] = [text, explicit, goal_run]
    if paths:
        inputs.append(paths)
    input_json = json.dumps(inputs, ensure_ascii=False)
    state = await asyncio.to_thread(
        repo.claim,
        group_id,
        request_id,
        input_json,
        text,
        token,
        activate=activate,
        goal_run=goal_run,
    )
    if state == "conflict":
        raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)
    if state in {"busy", "finished"}:
        return await asyncio.to_thread(
            list_messages, services, user.id, group_id, request_id=request_id
        )

    async def refresh_lease() -> None:
        while True:
            await asyncio.sleep(repo.LEASE_SECONDS / 3)
            if not await asyncio.to_thread(repo.lease, group_id, request_id, token):
                return

    heartbeat = asyncio.create_task(refresh_lease())
    finished = False
    try:
        members = await asyncio.to_thread(eligible_members, services, user.id, group.member_ids)
        turn = RoomTurn(services, runtime, user, group, request_id, token, text, paths)
        names = {key: row.name for key, row in members.items()}
        if goal_run:
            await turn.run_goal(names)
        else:
            await turn.run(names, explicit)
        finished = True
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat
        await asyncio.to_thread(
            repo.lease, group_id, request_id, token, close=True, finished=finished
        )
    return await asyncio.to_thread(
        list_messages, services, user.id, group_id, request_id=request_id
    )


async def recover_room_turns(services: SharedServices, runtime: AppRuntime) -> None:
    pending = await asyncio.to_thread(services.repos.bot_group_repo.unfinished)

    async def recover(turn: dict[str, Any]) -> None:
        try:
            raw_inputs = json.loads(turn["input_json"])
        except Exception:
            raw_inputs = None
        if isinstance(raw_inputs, dict) and str(raw_inputs.get("mode") or "").startswith(
            "ai_team_"
        ):
            from octop.infra.bot_groups.ai_team_domain.events import recover_ai_team_turn

            await asyncio.sleep(max(0, turn["lease_until"] - time.time() + 0.1))
            recover_ai_team_turn(services.db, turn, runtime=runtime)
            return
        await asyncio.sleep(max(0, turn["lease_until"] - time.time() + 0.1))
        user = runtime.user_manager.get_by_id(turn["user_id"])
        if user is None:
            return
        try:
            inputs = json.loads(turn["input_json"])
            text, explicit, goal_run = inputs[:3]
            await send_message(
                services,
                runtime,
                user,
                turn["group_id"],
                text=text,
                mention_ids=explicit,
                request_id=turn["request_id"],
                goal_run=goal_run,
                attachment_paths=inputs[3] if len(inputs) > 3 else None,
            )
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not resume Bot group %s turn %s", turn["group_id"], turn["request_id"]
            )

    await asyncio.gather(*(recover(turn) for turn in pending))


async def continue_turn(
    services: SharedServices, runtime: AppRuntime, user: User, group_id: str
) -> list[Message]:
    """Resume the latest turn that its hop limit or a lack of progress paused."""
    repo = services.repos.bot_group_repo
    await asyncio.to_thread(group_row, services, user.id, group_id)
    turn = await asyncio.to_thread(repo.paused_turn, group_id, user.id)
    if turn is None or not await asyncio.to_thread(repo.reopen, group_id, turn["request_id"]):
        raise OctopError.localized(
            ErrorCode.SLASH_BAD_ARGS,
            details={"reason": tr("bot_rooms.nothing_to_continue", user.locale)},
        )
    request_id = str(turn["request_id"])
    await asyncio.to_thread(
        repo.event,
        group_id,
        request_id,
        f"event:continued:{new_ulid()}",
        tr("bot_rooms.continued", user.locale),
    )
    inputs = json.loads(turn["input_json"])
    text, explicit, goal_run = inputs[:3]
    return await send_message(
        services,
        runtime,
        user,
        group_id,
        text=text,
        mention_ids=explicit,
        request_id=request_id,
        goal_run=goal_run,
        attachment_paths=inputs[3] if len(inputs) > 3 else None,
    )


async def stop_group(
    services: SharedServices, runtime: AppRuntime, user: User, group_id: str
) -> int:
    """Stop the group's running turns, their hand-offs and the members working now."""
    repo = services.repos.bot_group_repo
    await asyncio.to_thread(group_row, services, user.id, group_id)
    turns = await asyncio.to_thread(repo.stop, group_id, user.id)
    for agent_id, thread_id in running_threads(group_id):
        runtime.agent_registry.cancel_stream(agent_id, thread_id)
    for request_id in turns:
        await asyncio.to_thread(
            repo.event,
            group_id,
            request_id,
            f"event:stopped:{new_ulid()}",
            tr("bot_rooms.stopped", user.locale),
        )
    return len(turns)


__all__ = [
    "RoomTurn",
    "STALL_ROUNDS",
    "Spoken",
    "continue_turn",
    "goal_assignment",
    "mentions",
    "recover_room_turns",
    "room_request",
    "run_confirmed_goal",
    "send_message",
    "show_room_history",
    "stop_group",
]
