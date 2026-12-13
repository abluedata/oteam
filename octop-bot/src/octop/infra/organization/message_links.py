"""Conversation links for explicitly published controlled goals."""

from __future__ import annotations

import time
from typing import Literal

from pydantic import BaseModel

from octop.infra.db.repos._base import DbRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.views import RemotePending, RemoteSnapshot
from octop.infra.run_control.commands import APPROVAL
from octop.infra.run_control.journal import State

from .goals import Goal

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


class LinkedTaskMessageList(BaseModel):
    items: list[LinkedTaskMessage]


class MessageLinks:
    def __init__(self, runs: ControlAdapter):
        self.runs = runs
        self.db = runs.org.db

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
            conn.execute(
                """INSERT INTO organization_message_links
                   (group_id, source_kind, source_id, agent_id, created_by, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT (group_id, source_kind, source_id) DO NOTHING""",
                (group_id, source_kind, source_id, agent_id, user_id, int(time.time())),
            )
            row = conn.execute(
                """SELECT id, group_id, source_kind, source_id, agent_id, created_at
                   FROM organization_message_links
                   WHERE group_id=? AND source_kind=? AND source_id=?""",
                (group_id, source_kind, source_id),
            ).fetchone()
            if row is None:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            return self._message(user_id, goal, row)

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
                items.append(self._message(user_id, goal, row))
            except OctopError as exc:
                if exc.code != ErrorCode.FORBIDDEN:
                    raise
        return LinkedTaskMessageList(items=items)

    def _message(self, user_id: int, goal: Goal, link: DbRow) -> LinkedTaskMessage:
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
        )
