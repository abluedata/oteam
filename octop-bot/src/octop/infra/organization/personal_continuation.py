"""Reuse only an accepted one-expert text assignment, without synthesizing a confirmation."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.run_control import ControlRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError, Snapshot
from octop.infra.run_control.journal import State

from .dispatch_proposals import prior_acceptance
from .goals import Goal, Goals
from .personal_actions import PersonalAction, action_key, fingerprint
from .personal_experts import assigned_expert, chief_runner, private_task_thread
from .personal_routing import MAX_PRIVATE_TEXT, TaskOptions

if TYPE_CHECKING:
    from .message_links import LinkedTaskMessage, MessageLinks


def single_text_task(goal: Goal) -> bool:
    plan = goal.plan
    return bool(
        plan.personal_chat
        and not goal.revoked
        and plan.strategy == "single"
        and len(plan.experts) == 1
        and not plan.active_workspace_grants
        and not plan.workspace_engine
        and plan.execution
        and not plan.execution.has_workspace
        and not plan.execution.external
        and plan.execution.mode == "auto"
        and plan.execution.assistant == plan.experts[0].agent_id
    )


def _scope(db: DatabasePool, goal: Goal, tid: str, mid: str, memory: str) -> str:
    # Bind the original input, expert, runner and engine revision. No credentials
    # or copies of the user's text are stored in the continuation receipt.
    return fingerprint(
        goal.owner_id,
        tid,
        mid,
        goal.group_id,
        goal.plan.model_dump(),
        SettingsRepo(db).get(action_key(goal.owner_id, tid, mid)),
        memory,
        get_execution_engine(SettingsRepo(db)).to_dict(),
    )


def remember_scope(db: DatabasePool, goal: Goal, action: PersonalAction, memory: str) -> None:
    if not single_text_task(goal):
        return
    if goal.plan.external_runners and not (
        action.proposal_id or action.continuation or action.require_confirmation
    ):
        return
    value = _scope(db, goal, action.tid, action.mid, memory)
    if SettingsRepo(db).get_or_insert("private-scope:" + goal.group_id, value) != value:
        raise ControlError("conflict")


@dataclass(frozen=True)
class Continuation:
    task_id: str
    expected: dict[str, Any] | None
    inputs: TaskOptions | None = None
    on_accept: Callable[[DatabasePool, Goal], None] | None = None

    async def execute(
        self,
        links: MessageLinks,
        owner: int,
        tid: str,
        text: str,
        mid: str,
        action: str,
        question_id: str,
    ) -> LinkedTaskMessage:
        if (
            action not in {"append", "reply", "reopen"}
            or not self.task_id
            or not mid
            or not text.strip()
            or len(text) > MAX_PRIVATE_TEXT
            or bool(question_id) != (action == "reply")
        ):
            raise ControlError("invalid")
        if action != "reopen":
            return await links.guide_turn(
                owner,
                tid,
                text,
                mid,
                task_id=self.task_id,
                expected=self.expected,
                question_id=question_id,
                continuation=self,
            )
        goal = await asyncio.to_thread(links.runs.org.goals.read, owner, self.task_id)
        if not single_text_task(goal):
            raise ControlError("confirmation_required")
        return await links.coordinate(
            owner,
            tid,
            text,
            "continue:" + mid,
            TaskOptions(
                assistant=goal.plan.experts[0].agent_id,
                collaboration="single",
                round_model=self.inputs.round_model if self.inputs else None,
                text_file=self.inputs.text_file if self.inputs else None,
                images=self.inputs.images if self.inputs else [],
                public_sources=self.inputs.public_sources if self.inputs else [],
            ),
            require_experts=True,
            source_message_id=mid,
            parent_task_id=self.task_id,
            continuation=self,
        )

    def check(
        self,
        db: DatabasePool,
        action: PersonalAction,
        *,
        snap: Snapshot | None = None,
        child: Goal | None = None,
    ) -> None:
        """Called in the receipt transaction, after checking for an identical replay."""
        owner, tid = action.owner, action.tid
        if action.materials or action.interrupt or action.proposal_id:
            raise ControlError("confirmation_required")
        chief = private_task_thread(db, owner, tid)
        goal = Goals(db).read(owner, self.task_id)
        with db.connect() as conn:
            row = conn.execute(
                """SELECT l.source_kind,l.source_id,l.agent_id,l.created_by,l.source_message_id,g.memory
                   FROM organization_message_links l JOIN bot_groups g ON g.group_id=l.group_id
                   WHERE l.group_id=? ORDER BY l.id LIMIT 1""",
                (self.task_id,),
            ).fetchone()
            if (
                not row
                or row["source_kind"] != "chat_thread"
                or row["source_id"] != tid
                or row["created_by"] != owner
                or row["agent_id"] != chief.agent_id
                or goal.owner_id != owner
                or goal.revoked
            ):
                raise ControlError("forbidden")
            if snap is None:
                raw = ControlRepo(conn, db.dialect).current("local", "team_task", self.task_id)
                if not raw:
                    raise ControlError("stale")
                snap = State.model_validate_json(raw).view
        if (snap.target_type, snap.target_id) != ("team_task", self.task_id) or (
            self.expected is not None
            and any(
                self.expected.get(k) != getattr(snap, k)
                for k in ("run_id", "generation", "requirements_version")
            )
        ):
            raise ControlError("stale")
        if not single_text_task(goal) or not row["source_message_id"]:
            raise ControlError("confirmation_required")
        if child and (
            snap.status != "completed"
            or not single_text_task(child)
            or child.plan.parent_task_id != self.task_id
            or child.plan.experts != goal.plan.experts
            or child.plan.chief_runner != goal.plan.chief_runner
        ):
            raise ControlError("confirmation_required")
        assigned_expert(db, owner, goal.plan.experts[0])
        if goal.plan.chief_runner != chief_runner(db):
            raise ControlError("confirmation_required")
        repo = SettingsRepo(db)
        mid = row["source_message_id"]
        accepted = repo.get(action_key(owner, tid, mid)) or ""
        if not accepted.startswith("accepted:"):
            raise ControlError("confirmation_required")
        key = "private-scope:" + self.task_id
        bound = repo.get(key)
        current = _scope(db, goal, tid, mid, row["memory"])
        if bound is None and prior_acceptance(
            db, goal, chief.agent_id, tid, mid, row["memory"], accepted
        ):
            bound = repo.get_or_insert(key, current)
        if bound != current:
            raise ControlError("confirmation_required")
        if self.on_accept:
            self.on_accept(db, child or goal)
