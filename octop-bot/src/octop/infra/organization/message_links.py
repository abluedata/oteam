"""Conversation links for explicitly published controlled goals."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from collections.abc import Iterable
from typing import Literal

from pydantic import BaseModel, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.views import RemotePending, RemoteSnapshot
from octop.infra.run_control import ControlError
from octop.infra.run_control.commands import APPROVAL
from octop.infra.run_control.contracts import Command, Snapshot
from octop.infra.run_control.journal import State
from octop.infra.workspaces.assignment_copy import open_assignment
from octop.infra.workspaces.delegation import assign_mount_grants, workspace_grant

from .adaptive import REVIEWS, Assignment, control_outputs, resolve_nodes, review
from .goals import Goal, PersonalChatGoal, module_allowed
from .personal_experts import private_chief_thread
from .personal_intent import check_target, dispatch_block
from .personal_routing import TaskOptions
from .routing import Intent
from .workspace_engine import check_workspace_engine

MessageSourceKind = Literal["chat_thread", "bot_group"]


class LinkedTaskPending(RemotePending):
    can_act: bool


class ExecutionStep(BaseModel):
    node: str
    agent: str
    expert_name: str = Field(default="", exclude_if=lambda name: not name)
    role: str = Field(default="", exclude_if=lambda role: not role)
    status: str
    runner: str = ""
    model: str = ""
    session_id: str = ""
    effort: str = ""
    assignment: str = ""
    error: str = ""
    after: list[int] = Field(default_factory=list, exclude_if=lambda x: not x)
    feedback: str = Field(default="", exclude_if=lambda x: not x)


def execution_steps(goal: Goal, snap: Snapshot, db: DatabasePool) -> list[ExecutionStep]:
    if goal.revoked or not goal.plan.personal_chat:
        return []
    with db.connect() as conn:
        outputs = control_outputs(snap, conn)
    nodes = {n.node_id: n for n in resolve_nodes(goal.plan, snap, outputs) if n.kind == "Agent"}
    experts = {r.agent_id: r.name for r in goal.plan.experts}
    result = []
    for step in snap.steps:
        node = nodes.get(step.node_id)
        if (
            not node
            or step.generation != snap.generation
            or step.requirements_version != snap.requirements_version
        ):
            continue
        info = ExecutionStep(
            node=step.node_id,
            agent=node.agent,
            expert_name=experts.get(node.agent, ""),
            status=step.status,
            error=step.evidence if step.status == "failed" and step.evidence.isidentifier() else "",
            **(step.execution.model_dump() if step.execution else {}),
        )
        if isinstance(node, Assignment) and node.job:
            info.role = node.job.role
            info.after = node.job.after
            info.assignment = node.job.task
        if step.node_id in REVIEWS and step.node_id in outputs:
            verdict = review(outputs[step.node_id])
            info.feedback = verdict.fixed_gap or verdict.summary
        result.append(info)
    return result


class WorkspaceMountSummary(BaseModel):
    workspace_id: str
    name: str
    alias: str = ""
    mode: Literal["read", "write"] = "write"
    merged_count: int = 0
    conflicts: list[str] = Field(default_factory=list, exclude_if=lambda value: not value)


class LinkedTaskMessage(BaseModel):
    delivery_status: str = Field(default="", exclude_if=lambda v: not v)
    delivery_error: str = Field(default="", exclude_if=lambda v: not v)
    selection_reason: str = Field(default="", exclude_if=lambda v: not v)
    selected_experts: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)
    workspace_name: str = Field(default="", exclude_if=lambda value: not value)
    workspace_conflicts: list[str] = Field(default_factory=list, exclude_if=lambda value: not value)
    workspace_mounts: list[WorkspaceMountSummary] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    execution_steps: list[ExecutionStep] = Field(
        default_factory=list, exclude_if=lambda items: not items
    )
    external_runners: list[str] = Field(default_factory=list, exclude_if=lambda items: not items)
    link_id: int
    group_id: str
    source_kind: MessageSourceKind
    source_id: str
    source_message_id: str | None = Field(default=None, exclude_if=lambda value: not value)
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
    can_stop: bool
    personal_chat: bool
    can_guide: bool
    guidance: str | None
    pending: list[LinkedTaskPending]
    created_at: int
    result_excerpt: str | None = None
    strategy: Literal["single", "explicit", "partition"] = "single"


class LinkedTaskMessageList(BaseModel):
    items: list[LinkedTaskMessage]


def result_excerpt(db: DatabasePool, view: RemoteSnapshot, *, merged: bool = False) -> str | None:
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
        and (
            step.node_id in {"synthesis", "revision"}
            or (not merged and step.node_id.startswith("draft-"))
        )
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
    def __init__(self, runs: ControlAdapter):
        self.runs = runs
        self.db = runs.org.db

    async def coordinate(
        self,
        user_id: int,
        source_id: str,
        instruction: str,
        command_id: str,
        execution: TaskOptions | None = None,
        *,
        require_experts: bool = False,
        source_message_id: str | None = None,
    ) -> LinkedTaskMessage:
        blocked = dispatch_block(instruction, workspace=bool(execution and execution.has_workspace))
        if blocked:
            raise ControlError(blocked)
        grants = None

        def bind(db: DatabasePool, goal: Goal) -> None:
            if grants is not None and grants != goal.plan.active_workspace_grants:
                raise ControlError("workspace_revoked")
            chief_id = private_chief_thread(db, user_id, source_id).agent_id
            logging.getLogger(__name__).info(
                "chief request=%s candidate_task=%s experts=%s reasons=%s",
                source_message_id,
                goal.group_id,
                [ref.agent_id for ref in goal.plan.experts],
                goal.plan.reasons,
            )
            minimum = 1 if goal.plan.strategy == "single" else 2
            if (require_experts or goal.plan.active_workspace_grants) and len(
                goal.plan.experts
            ) < minimum:
                raise ControlError("expert_unavailable")
            self._insert(
                db,
                user_id,
                goal.group_id,
                "chat_thread",
                source_id,
                chief_id,
                source_message_id=source_message_id,
            )

        goal = PersonalChatGoal(
            execution=execution or TaskOptions(),
            require_experts=require_experts,
            command_id="chat:" + hashlib.sha256(f"{source_id}\0{command_id}".encode()).hexdigest(),
            intent=Intent(goal=instruction, visibility="private"),
            criteria="只报告有实际依据的变更和未核实的内容。"
            if execution and execution.has_workspace
            else "先写结论或交付内容，再简要说明做了什么、哪些未核实。不要声称执行过外部操作。",
        )
        if goal.execution.has_workspace:
            # Never hold the intake transaction across a provider call.
            await asyncio.to_thread(private_chief_thread, self.db, user_id, source_id)
            if not await asyncio.to_thread(module_allowed, self.db, user_id):
                raise ControlError("forbidden")
            prior = await asyncio.to_thread(
                self.runs.org.goals.previous_workspace_job, user_id, goal
            )
            if prior:
                return await asyncio.to_thread(
                    self._read_link, user_id, prior, "chat_thread", source_id
                )
            resolved = await asyncio.to_thread(
                lambda: [
                    (workspace_grant(self.db, user_id, b.workspace_id), b)
                    for b in goal.execution.requested_bindings
                ]
            )
            grants = assign_mount_grants(resolved)
            sessions = self.runs.org.sessions
            if not sessions:
                raise ControlError("expert_unavailable")
            goal.workspace_engine = await check_workspace_engine(
                self.db, user_id, sessions.registry
            )
        snap = await self.runs.org.create(user_id, goal, bind_personal_chat=bind)
        return await asyncio.to_thread(
            self._read_link, user_id, snap.target_id, "chat_thread", source_id
        )

    async def guide_turn(
        self, owner: int, source_id: str, text: str, message_id: str
    ) -> LinkedTaskMessage:
        items = await asyncio.to_thread(self.personal_progress, owner, source_id)
        gid = check_target(text, [item.group_id for item in items])
        item = next(i for i in items if i.group_id == gid)
        if not item.can_guide or item.workspace_mounts or item.workspace_name:
            raise ControlError("clarification_required")
        cmd = Command(
            command_id="guide-" + hashlib.sha256(f"{source_id}\0{message_id}".encode()).hexdigest(),
            kind="append",
            text=text,
            target_type="team_task",
            target_id=gid,
            run_id=item.run_id,
            generation=item.generation,
            requirements_version=item.requirements_version,
        )
        await self.runs.org.submit(self.runs.org.principal(owner), cmd)
        return await asyncio.to_thread(self._read_link, owner, gid, "chat_thread", source_id)

    def personal_progress(self, owner: int, source_id: str) -> list[LinkedTaskMessage]:
        chief = private_chief_thread(self.db, owner, source_id).agent_id
        items = self.list_for_source(owner, "chat_thread", source_id).items
        private = [
            m for m in reversed(items) if m.personal_chat and not m.revoked and m.agent_id == chief
        ]
        return private

    def link(
        self,
        user_id: int,
        group_id: str,
        source_kind: MessageSourceKind,
        source_id: str,
        agent_id: str | None,
        source_message_id: str | None = None,
    ) -> LinkedTaskMessage:
        with self.db.transaction() as conn:
            goal = self.runs.org.goals.read(user_id, group_id)
            if goal.plan.visibility == "private" and self.db.dialect == "postgresql":
                # Serialize concurrent first links. SQLite already holds the write lock.
                conn.execute(
                    "SELECT id FROM organization_goals WHERE group_id=? FOR UPDATE", (group_id,)
                )
            self._insert(
                self.db,
                user_id,
                group_id,
                source_kind,
                source_id,
                agent_id,
                source_message_id=source_message_id,
            )
            return self._read_link(user_id, group_id, source_kind, source_id)

    @staticmethod
    def _insert(
        db: DatabasePool,
        user_id: int,
        group_id: str,
        kind: MessageSourceKind,
        source_id: str,
        agent_id: str | None,
        *,
        source_message_id: str | None = None,
    ) -> None:
        anchor = (source_message_id or "").strip() or None
        with db.connect() as conn:
            conn.execute(
                """INSERT INTO organization_message_links
                   (group_id, source_kind, source_id, agent_id, source_message_id, created_by, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT (group_id, source_kind, source_id) DO NOTHING""",
                (group_id, kind, source_id, agent_id, anchor, user_id, int(time.time())),
            )

    def _read_link(
        self, user_id: int, group_id: str, source_kind: MessageSourceKind, source_id: str
    ) -> LinkedTaskMessage:
        with self.db.connect() as conn:
            row = conn.execute(
                """SELECT id, group_id, source_kind, source_id, agent_id, source_message_id, created_at
                   FROM organization_message_links
                   WHERE group_id=? AND source_kind=? AND source_id=?""",
                (group_id, source_kind, source_id),
            ).fetchone()
        if row is None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return self._message(user_id, row)

    def list_for_source(
        self, user_id: int, source_kind: MessageSourceKind, source_id: str
    ) -> LinkedTaskMessageList:
        with self.db.connect() as conn:
            rows = conn.execute(
                """SELECT id, group_id, source_kind, source_id, agent_id, source_message_id, created_at
                   FROM organization_message_links WHERE source_kind=? AND source_id=?
                   ORDER BY created_at, id""",
                (source_kind, source_id),
            ).fetchall()
        return self._messages(user_id, rows)

    def list_personal(self, user_id: int) -> LinkedTaskMessageList:
        with self.db.connect() as conn:
            rows = conn.execute(
                """SELECT l.id, l.group_id, l.source_kind, l.source_id, l.agent_id,
                          l.source_message_id, l.created_at
                   FROM organization_message_links l
                   JOIN organization_goals o ON o.group_id=l.group_id
                   JOIN organization_workspaces w ON w.workspace_id=o.workspace_id
                   JOIN bot_groups g ON g.group_id=o.group_id
                   WHERE w.scope_key=? AND o.owner_id=? AND g.archived_at IS NULL
                     AND l.source_kind='chat_thread' ORDER BY l.id DESC""",
                (f"xiao-o:{user_id}", user_id),
            ).fetchall()
        return self._messages(user_id, rows)

    def _messages(self, user_id: int, rows: Iterable[DbRow]) -> LinkedTaskMessageList:
        items = []
        for row in rows:
            try:
                items.append(self._message(user_id, row))
            except OctopError as exc:
                if exc.code != ErrorCode.FORBIDDEN:
                    raise
        return LinkedTaskMessageList(items=items)

    def _message(self, user_id: int, link: DbRow) -> LinkedTaskMessage:
        goal = self.runs.org.goals.read(user_id, link["group_id"])
        with self.db.connect() as conn:
            # Only the original conversation can display private work, including old links.
            if goal.plan.visibility == "private":
                first = conn.execute(
                    "SELECT id FROM organization_message_links WHERE group_id=? ORDER BY id LIMIT 1",
                    (goal.group_id,),
                ).fetchone()
                if first is None or first["id"] != link["id"]:
                    raise OctopError.localized(ErrorCode.FORBIDDEN)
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
        excerpt = None
        conflicts: list[str] = []
        grants = [] if goal.revoked else goal.plan.active_workspace_grants
        mount_summaries: list[WorkspaceMountSummary] = []
        if not goal.revoked:
            excerpt = result_excerpt(
                self.db, view, merged=goal.plan.personal_chat and goal.plan.strategy == "partition"
            )
            receipt_by_wid = {}
            if grants and view.status == "completed":
                copy = open_assignment(self.db, user_id, grants, snap)
                receipt = copy.receipt()
                conflicts = receipt.conflicts
                excerpt = "\n\n".join(filter(None, [receipt.report, excerpt]))[:600]
                receipt_by_wid = {m.workspace_id: m for m in receipt.mounts}
            if len(grants) > 1 or any(g.mode == "read" for g in grants):
                for g in grants:
                    mr = receipt_by_wid.get(g.workspace_id)
                    mount_summaries.append(
                        WorkspaceMountSummary(
                            workspace_id=g.workspace_id,
                            name=g.name,
                            alias=g.alias,
                            mode=g.mode,
                            merged_count=mr.merged_count if mr else 0,
                            conflicts=mr.conflicts if mr else [],
                        )
                    )
        delivery = ""
        reason = ""
        selected = []
        if goal.plan.personal_chat and not goal.revoked:
            if self.runs.org.sessions and snap.status in {"completed", "failed"}:
                delivery = self.runs.org.sessions.delivery_status(self.db, link["source_id"], snap)
            if goal.plan.strategy == "single":
                selected = [ref.name for ref in goal.plan.experts]
                reason = next(
                    (
                        r
                        for r in goal.plan.reasons
                        if r in {"capability_match", "explicit_expert", "roster_default"}
                    ),
                    "",
                )
            elif goal.plan.experts:
                reason = "personal_decomposition"
        return LinkedTaskMessage(
            selected_experts=selected,
            selection_reason=reason,
            delivery_status=delivery,
            delivery_error=delivery if delivery in {"append_failed", "push_failed"} else "",
            workspace_conflicts=conflicts,
            workspace_mounts=mount_summaries,
            workspace_name=", ".join(g.name for g in grants) if grants else "",
            link_id=link["id"],
            group_id=goal.group_id,
            source_kind=link["source_kind"],
            source_id=link["source_id"],
            source_message_id=link["source_message_id"] or None,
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
            can_stop="stop" in actions,
            personal_chat=goal.plan.personal_chat,
            can_guide=goal.plan.personal_chat
            and not goal.revoked
            and "append" in actions
            and view.status in {"accepted", "running"},
            guidance=view.appends[-1].text
            if goal.plan.personal_chat and not goal.revoked and view.appends
            else None,
            pending=[
                LinkedTaskPending(
                    **ticket.model_dump(),
                    can_act=(
                        ticket.assignee_id == user_id
                        and APPROVAL[ticket.kind] in actions
                        and (not ticket.expires_at or ticket.expires_at > now)
                        and bool(ticket.summary)
                    ),
                )
                for ticket in view.pending
                if not goal.revoked
                and view.status == "waiting"
                and ticket.requirements_version == view.requirements_version
            ],
            created_at=link["created_at"],
            execution_steps=execution_steps(goal, snap, self.db),
            external_runners=goal.plan.external_runners if not goal.revoked else [],
            result_excerpt=excerpt,
            strategy=goal.plan.strategy,
        )
