"""Conversation links for explicitly published controlled goals."""

from __future__ import annotations

import asyncio
import hashlib
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel, Field

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.threads import ThreadRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.views import RemotePending, RemoteSnapshot
from octop.infra.run_control.commands import APPROVAL
from octop.infra.run_control.journal import State

from .goals import Goal, NewGoal
from .routing import Intent
from .session_dispatch import DispatchedSessionAgent, resolve_dispatched_agents

if TYPE_CHECKING:
    from octop.infra.db.services import SharedServices
    from octop.infra.server import AppRuntime

MessageSourceKind = Literal["chat_thread", "bot_group"]


class LinkedTaskPending(RemotePending):
    can_act: bool


class LinkedTaskMessage(BaseModel):
    link_id: int
    group_id: str
    source_kind: MessageSourceKind
    source_id: str
    agent_id: str | None
    title: str
    workspace_id: str
    project_id: str
    status: str
    generation: int
    requirements_version: int
    decider_id: int
    revoked: bool
    run_id: str
    pending: list[LinkedTaskPending]
    created_at: int
    result_excerpt: str | None = None
    strategy: Literal["single", "explicit", "partition"] = "single"
    dispatched_agents: list[DispatchedSessionAgent] = Field(default_factory=list)


class LinkedTaskMessageList(BaseModel):
    items: list[LinkedTaskMessage]


@dataclass(frozen=True)
class LinkedGoalSnapshot:
    goal: Goal
    link: DbRow
    view: RemoteSnapshot


def result_excerpt(db: DatabasePool, view: RemoteSnapshot) -> str | None:
    """Only expose the present revision's finished draft, not chat or tool logs."""
    delivery_ready = any(
        p.kind == "delivery" and p.requirements_version == view.requirements_version
        for p in view.pending
    )
    if view.status != "completed" and not (view.status == "waiting" and delivery_ready):
        return None
    ready = {
        step.step_id
        for step in view.steps
        if step.status == "completed"
        and step.generation == view.generation
        and step.requirements_version == view.requirements_version
        and (step.node_id.startswith("draft-") or step.node_id == "synthesis")
    }
    if not ready:
        return None
    placeholders = ", ".join("?" for _ in ready)
    with db.connect() as conn:
        row = conn.execute(
            f"""SELECT SUBSTR(content, 1, 601) AS excerpt FROM control_messages
                WHERE run_id=? AND message_id IN ({placeholders})
                ORDER BY id DESC LIMIT 1""",
            (view.run_id, *sorted(ready)),
        ).fetchone()
    text = row["excerpt"].strip() if row is not None else ""
    return (text[:597].rstrip() + "…" if len(text) > 600 else text) or None


class MessageLinks:
    def __init__(
        self,
        runs: ControlAdapter,
        *,
        services: SharedServices | None = None,
        runtime: AppRuntime | None = None,
    ):
        self.runs = runs
        self.db = runs.org.db
        self.services = services
        self.runtime = runtime

    async def coordinate(
        self, user_id: int, source_id: str, instruction: str, command_id: str
    ) -> LinkedTaskMessage:
        def bind(db: DatabasePool, goal: Goal) -> None:
            thread = ThreadRepo(db).get(source_id)
            chief_id = SettingsRepo(db).get(chief_key(user_id))
            if (
                thread is None
                or thread.user_id != user_id
                or thread.contributed
                or thread.channel_type != ThreadRegistry.CHANNEL_DASHBOARD
                or thread.agent_id != chief_id
            ):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            self._insert(user_id, goal.group_id, "chat_thread", source_id, None, db=db)

        goal = NewGoal(
            command_id="chat:" + hashlib.sha256(f"{source_id}\0{command_id}".encode()).hexdigest(),
            intent=Intent(goal=instruction, visibility="private"),
            criteria="先写结论或交付内容，再简要说明做了什么、哪些未核实。不要声称执行过外部操作。",
        )
        snap = await self.runs.org.create(user_id, goal, bind_source=bind)
        return await asyncio.to_thread(
            self.link, user_id, snap.target_id, "chat_thread", source_id, None
        )

    def link(
        self,
        user_id: int,
        group_id: str,
        source_kind: MessageSourceKind,
        source_id: str,
        agent_id: str | None,
    ) -> LinkedTaskMessage:
        with self.db.transaction() as conn:
            goal = self.runs.org.goals.read(user_id, group_id)
            self._insert(user_id, group_id, source_kind, source_id, agent_id)
            row = conn.execute(
                """SELECT id, group_id, source_kind, source_id, agent_id, created_at
                   FROM organization_message_links
                   WHERE group_id=? AND source_kind=? AND source_id=?""",
                (group_id, source_kind, source_id),
            ).fetchone()
            if row is None:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            snapshot = self._snapshot(user_id, goal, row)
        return self._message(user_id, snapshot)

    def _insert(
        self,
        user_id: int,
        group_id: str,
        kind: MessageSourceKind,
        source_id: str,
        agent_id: str | None,
        *,
        db: DatabasePool | None = None,
    ) -> None:
        with (db or self.db).connect() as conn:
            conn.execute(
                """INSERT INTO organization_message_links
                   (group_id, source_kind, source_id, agent_id, created_by, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT (group_id, source_kind, source_id) DO NOTHING""",
                (group_id, kind, source_id, agent_id, user_id, int(time.time())),
            )

    def update_agent(
        self,
        user_id: int,
        group_id: str,
        agent_id: str,
        *,
        source_kind: MessageSourceKind | None = None,
        source_id: str | None = None,
    ) -> LinkedGoalSnapshot:
        """Return the committed link data for projection after the outer transaction."""
        with self.db.transaction() as conn:
            if not self.runs.org.goals.allows(user_id, group_id, "execute"):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            goal = self.runs.org.goals.read(user_id, group_id)
            if source_kind is not None and source_id is not None:
                self._insert(user_id, group_id, source_kind, source_id, agent_id)
            rows = conn.execute(
                """UPDATE organization_message_links SET agent_id=? WHERE group_id=?
                   RETURNING id, group_id, source_kind, source_id, agent_id, created_at""",
                (agent_id, group_id),
            ).fetchall()
            row = max(
                (
                    r
                    for r in rows
                    if (source_kind is None or r["source_kind"] == source_kind)
                    and (source_id is None or r["source_id"] == source_id)
                ),
                key=lambda r: r["id"],
                default=None,
            )
            if row is None:
                raise OctopError.localized(ErrorCode.NOT_FOUND)
            return self._snapshot(user_id, goal, row)

    def list_for_source(
        self, user_id: int, source_kind: MessageSourceKind, source_id: str
    ) -> LinkedTaskMessageList:
        with self.db.connect() as conn:
            rows = conn.execute(
                """SELECT id, group_id, source_kind, source_id, agent_id, created_at
                   FROM organization_message_links WHERE source_kind=? AND source_id=?
                   ORDER BY created_at, id""",
                (source_kind, source_id),
            ).fetchall()
        items = []
        for row in rows:
            try:
                goal = self.runs.org.goals.read(user_id, row["group_id"])
                items.append(self._message(user_id, self._snapshot(user_id, goal, row)))
            except OctopError as exc:
                if exc.code != ErrorCode.FORBIDDEN:
                    raise
        return LinkedTaskMessageList(items=items)

    def _snapshot(self, user_id: int, goal: Goal, link: DbRow) -> LinkedGoalSnapshot:
        with self.db.connect() as conn:
            # The checkpoint carries approval state separately from the run transcript.
            row = conn.execute(
                """SELECT state_json FROM control_runs WHERE computer_id='local'
                   AND target_type='team_task' AND target_id=? AND current_run=1""",
                (goal.group_id,),
            ).fetchone()
        if row is None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        snap = State.model_validate_json(row["state_json"]).view
        if (snap.target_type, snap.target_id) != ("team_task", goal.group_id):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        view = RemoteSnapshot.model_validate(self.runs.view(user_id, snap))
        return LinkedGoalSnapshot(goal, link, view)

    def project_dispatch(
        self, user_id: int, snapshot: LinkedGoalSnapshot, thread_id: str, *, reused: bool
    ) -> LinkedTaskMessage:
        message = self._message(user_id, snapshot, dispatch_thread_id=thread_id)
        target = next(
            (c for c in message.dispatched_agents if c.agent_id == message.agent_id), None
        )
        if target is None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        target.reused_session = reused
        return message

    def _message(
        self, user_id: int, snapshot: LinkedGoalSnapshot, *, dispatch_thread_id: str | None = None
    ) -> LinkedTaskMessage:
        goal, link, view = snapshot.goal, snapshot.link, snapshot.view
        actions = view.capabilities or []
        now = int(time.time())
        return LinkedTaskMessage(
            link_id=link["id"],
            group_id=goal.group_id,
            source_kind=link["source_kind"],
            source_id=link["source_id"],
            agent_id=link["agent_id"],
            title=goal.name,
            workspace_id=goal.workspace_id,
            project_id=goal.project_id,
            status=view.status,
            generation=view.generation,
            requirements_version=view.requirements_version,
            decider_id=goal.plan.decider,
            revoked=goal.revoked,
            run_id=view.run_id,
            pending=[
                LinkedTaskPending(
                    **ticket.model_dump(),
                    can_act=(
                        ticket.assignee_id == user_id
                        and APPROVAL[ticket.kind] in actions
                        and ticket.requirements_version == view.requirements_version
                        and (not ticket.expires_at or ticket.expires_at > now)
                        and bool(ticket.summary)
                    ),
                )
                for ticket in view.pending
            ],
            created_at=link["created_at"],
            result_excerpt=None if goal.revoked else result_excerpt(self.db, view),
            strategy=goal.plan.strategy,
            dispatched_agents=resolve_dispatched_agents(
                self.services or self.db,
                user_id,
                goal,
                link["agent_id"],
                agent_registry=self.runtime.agent_registry if self.runtime else None,
                ws_hub=self.runtime.gateway.ws_hub
                if self.runtime and self.runtime.gateway
                else None,
                dispatch_thread_id=dispatch_thread_id,
            ),
        )
