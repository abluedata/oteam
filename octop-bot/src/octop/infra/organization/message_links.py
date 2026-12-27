"""Conversation links for explicitly published controlled goals."""

from __future__ import annotations

import asyncio
import hashlib
import time
from collections.abc import Callable, Iterable
from typing import Any, Literal

from pydantic import BaseModel, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.views import RemotePending, RemoteSnapshot
from octop.infra.run_control import ControlError
from octop.infra.run_control.commands import APPROVAL
from octop.infra.run_control.contracts import Command
from octop.infra.run_control.journal import State
from octop.infra.workspaces.assignment_copy import open_assignment
from octop.infra.workspaces.delegation import assign_mount_grants, workspace_grant

from .goals import Goal, PersonalChatGoal, module_allowed
from .personal_actions import AssignmentBatch, PersonalAction, parent_material
from .personal_continuation import Continuation
from .personal_experts import live_expert, private_chief_thread
from .personal_materials import check_budget
from .personal_receipts import ExecutionStep, execution_steps, interruption_status, personal_request
from .personal_receipts import result_excerpt as result_excerpt
from .personal_routing import TaskOptions
from .project_messages import ordinary_messages, project_failure_reason
from .routing import Intent
from .workspace_engine import check_workspace_engine

MessageSourceKind = Literal["chat_thread", "bot_group"]


class LinkedTaskPending(RemotePending):
    can_act: bool


class WorkspaceMountSummary(BaseModel):
    workspace_id: str
    name: str
    alias: str = ""
    mode: Literal["read", "write"] = "write"
    merged_count: int = 0
    conflicts: list[str] = Field(default_factory=list, exclude_if=lambda value: not value)


class LinkedTaskMessage(BaseModel):
    ordinary: bool = Field(default=False, exclude_if=lambda v: not v)
    failure_reason: str = Field(default="", exclude_if=lambda v: not v)
    request_text: str = Field(default="", exclude_if=lambda v: not v)
    image_count: int = Field(default=0, exclude_if=lambda v: not v)
    parent_task_id: str = Field(default="", exclude_if=lambda v: not v)
    question_expired: bool = Field(default=False, exclude_if=lambda v: not v)
    interruption: str = Field(default="", exclude_if=lambda v: not v)
    question_id: str = Field(default="", exclude_if=lambda v: not v)
    question_text: str = Field(default="", exclude_if=lambda v: not v)
    delivery_status: str = Field(default="", exclude_if=lambda v: not v)
    delivery_error: str = Field(default="", exclude_if=lambda v: not v)
    selection_reason: str = Field(default="", exclude_if=lambda v: not v)
    selected_expert_ids: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)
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
    text_filename: str = Field(default="", exclude_if=lambda v: not v)
    question_history: list[str] = Field(default_factory=list, exclude_if=lambda v: not any(v))
    guidance_history: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)
    pending: list[LinkedTaskPending]
    created_at: int
    result_excerpt: str | None = None
    strategy: Literal["single", "explicit", "partition", "sequential"] = "single"

    def version_snapshot(self) -> dict[str, Any]:
        return self.model_dump(include={"run_id", "generation", "requirements_version"})


class LinkedTaskMessageList(BaseModel):
    items: list[LinkedTaskMessage]


class MessageLinks:
    def __init__(self, runs: ControlAdapter):
        self.runs = runs
        self.db = runs.org.db

    def _check_expert_runtime(self, agent_id: str) -> None:
        sessions = self.runs.org.sessions
        if sessions and not live_expert(sessions.registry.get_agent, agent_id):
            raise ControlError("expert_unavailable")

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
        materials: str = "",
        proposal_id: str = "",
        parent_task_id: str = "",
        batch: AssignmentBatch | None = None,
        original: str = "",
        require_confirmation: Callable[[DatabasePool], bool] | None = None,
        continuation: Continuation | None = None,
    ) -> LinkedTaskMessage:
        if (
            execution
            and execution.round_model
            and not (continuation and parent_task_id and require_experts)
        ):
            raise ControlError("forbidden")
        if (
            execution
            and (execution.images or execution.text_file or execution.public_sources)
            and not require_experts
        ):
            raise ControlError("forbidden")
        action = None
        parent = ""
        if require_experts:
            if not source_message_id or not execution:
                raise ControlError("requires_private_text_turn")
            action = PersonalAction(
                user_id,
                source_id,
                source_message_id,
                original or instruction,
                materials,
                proposal_id,
                require_confirmation=require_confirmation,
                continuation=continuation,
            )
        if parent_task_id:
            if (
                not action
                or not (proposal_id or continuation)
                or not execution
                or execution.has_workspace
            ):
                raise ControlError("forbidden")
            parent = await asyncio.to_thread(
                parent_material, self.db, user_id, source_id, parent_task_id, execution.assistant
            )
        assignments = batch or AssignmentBatch()
        memory = assignments.memory(instruction, materials, parent)
        check_budget(instruction, memory)
        grants = None

        def bind(db: DatabasePool, goal: Goal) -> None:
            if grants is not None and grants != goal.plan.active_workspace_grants:
                raise ControlError("workspace_revoked")
            chief_id = private_chief_thread(db, user_id, source_id).agent_id
            # Fail closed when the caller explicitly requested multiple people.
            multi = (
                execution and execution.collaboration == "team" and goal.plan.strategy != "single"
            )
            if (require_experts or goal.plan.active_workspace_grants) and len(goal.plan.experts) < (
                2 if multi else 1
            ):
                raise ControlError("expert_unavailable")
            for ref in goal.plan.experts:
                self._check_expert_runtime(ref.agent_id)
            if action and execution:
                action.bind_creation(db, goal, execution, assignments, instruction, parent)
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
            materials=memory,
            batch_digest=assignments.digest(original),
            original_text=instruction if instruction != instruction.strip() else "",
            parent_task_id=parent_task_id,
            execution=execution or TaskOptions(),
            require_experts=require_experts,
            command_id="chat:" + hashlib.sha256(f"{source_id}\0{command_id}".encode()).hexdigest(),
            intent=Intent(goal=instruction, visibility="private"),
            criteria="只报告有实际依据的变更和未核实的内容。"
            if execution and execution.has_workspace
            else "先写结论或交付内容，再简要说明做了什么、哪些未核实。不要声称执行过外部操作。",
        )
        if goal.execution.has_workspace or require_experts:
            # Never hold the intake transaction across a provider call.
            await asyncio.to_thread(private_chief_thread, self.db, user_id, source_id)
            if not await asyncio.to_thread(module_allowed, self.db, user_id):
                raise ControlError("forbidden")
            prior = await asyncio.to_thread(
                self.runs.org.goals.previous_personal_job, user_id, goal
            )
            if prior:
                return await asyncio.to_thread(
                    self.read_link, user_id, prior, "chat_thread", source_id
                )
        if goal.execution.has_workspace:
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
            self.read_link, user_id, snap.target_id, "chat_thread", source_id
        )

    async def continue_turn(
        self,
        owner: int,
        source_id: str,
        text: str,
        message_id: str,
        *,
        task_id: str,
        expected: dict[str, Any] | None,
        action: str,
        question_id: str,
        inputs: TaskOptions | None = None,
        on_accept: Callable[[DatabasePool, Goal], None] | None = None,
    ) -> LinkedTaskMessage:
        return await Continuation(task_id, expected, inputs, on_accept).execute(
            self, owner, source_id, text, message_id, action, question_id
        )

    async def guide_turn(
        self,
        owner: int,
        source_id: str,
        text: str,
        message_id: str,
        *,
        task_id: str = "",
        materials: str = "",
        proposal_id: str = "",
        question_id: str = "",
        expected: dict[str, Any] | None = None,
        interrupt: bool = False,
        require_confirmation: Callable[[DatabasePool], bool] | None = None,
        continuation: Continuation | None = None,
    ) -> LinkedTaskMessage:
        if not task_id or not message_id or not text.strip() or len(text) > 4000:
            raise ControlError("clarification_required")
        item = next(
            (
                i
                for i in await asyncio.to_thread(self.personal_progress, owner, source_id)
                if i.group_id == task_id
            ),
            None,
        )
        if not item:
            raise ControlError("clarification_required")
        action = PersonalAction(
            owner,
            source_id,
            message_id,
            text,
            materials,
            proposal_id,
            expected,
            interrupt,
            require_confirmation,
            check_expert_runtime=self._check_expert_runtime,
            continuation=continuation,
        )
        cmd = Command(
            command_id="guide-" + hashlib.sha256(f"{source_id}\0{message_id}".encode()).hexdigest(),
            kind="append",
            question_id=question_id,
            text=text,
            target_type="team_task",
            target_id=task_id,
            run_id=item.run_id,
            generation=expected["generation"] if expected else item.generation,
        )
        await self.runs.org.submit(self.runs.org.principal(owner), cmd, action=action)
        return await asyncio.to_thread(self.read_link, owner, task_id, "chat_thread", source_id)

    def personal_progress(
        self, owner: int, source_id: str, *, limit: int | None = None
    ) -> list[LinkedTaskMessage]:
        chief = private_chief_thread(self.db, owner, source_id).agent_id
        if limit is not None:
            with self.db.connect() as conn:
                rows = conn.execute(
                    """SELECT l.id, l.group_id, l.source_kind, l.source_id, l.agent_id,
                              l.source_message_id, l.created_at FROM organization_message_links l
                       JOIN organization_goals o ON o.group_id=l.group_id
                       JOIN organization_workspaces w ON w.workspace_id=o.workspace_id
                       JOIN bot_groups g ON g.group_id=o.group_id
                       WHERE l.source_kind='chat_thread' AND l.source_id=? AND l.agent_id=?
                         AND o.owner_id=? AND w.scope_key=? AND o.revoked_at IS NULL
                         AND g.archived_at IS NULL ORDER BY l.created_at DESC, l.id DESC LIMIT ?""",
                    (source_id, chief, owner, f"xiao-o:{owner}", limit),
                ).fetchall()
            items = self._messages(owner, reversed(rows)).items
        else:
            items = self.list_for_source(owner, "chat_thread", source_id).items
        return [
            m for m in reversed(items) if m.personal_chat and not m.revoked and m.agent_id == chief
        ]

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
            return self.read_link(user_id, group_id, source_kind, source_id)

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

    def read_link(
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
        page = self._messages(user_id, rows)
        if source_kind == "chat_thread":
            for item in ordinary_messages(self.db, user_id, source_id):
                page.items.append(LinkedTaskMessage.model_validate(item))
            page.items.sort(key=lambda item: item.created_at)
        return page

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
        personal = goal.plan.personal_chat and not goal.revoked
        if personal:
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
                selected = [ref.name for ref in goal.plan.experts]
                reason = "personal_decomposition"
        question = snap.question if not goal.revoked and snap.status == "waiting" else None
        own_chat = personal and goal.owner_id == user_id and link["source_kind"] == "chat_thread"
        title, request = personal_request(self.db, goal) if own_chat else (goal.name, "")
        inputs = goal.plan.execution if own_chat else None
        history = [entry.text for entry in view.appends] if own_chat else []
        return LinkedTaskMessage(
            request_text=request,
            text_filename=inputs.text_file.filename if inputs and inputs.text_file else "",
            image_count=len(inputs.images) if inputs else 0,
            guidance_history=history,
            question_history=[entry.question for entry in snap.appends] if own_chat else [],
            question_expired=bool(question and question.expires_at <= now),
            question_id=question.id if question and question.expires_at > now else "",
            interruption=interruption_status(snap) if personal else "",
            question_text=question.text if question else "",
            parent_task_id=goal.plan.parent_task_id if not goal.revoked else "",
            selected_expert_ids=[ref.agent_id for ref in goal.plan.experts] if selected else [],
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
            title=title,
            workspace_id=goal.workspace_id,
            project_id=goal.project_id,
            status=view.status,
            failure_reason="" if personal else project_failure_reason(view),
            generation=view.generation,
            requirements_version=view.requirements_version,
            decider_id=goal.plan.decider,
            revoked=goal.revoked,
            run_id=view.run_id,
            can_stop="stop" in actions,
            personal_chat=goal.plan.personal_chat,
            can_guide=personal and "append" in actions and view.status in {"accepted", "running"},
            guidance=history[-1] if history else None,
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
            execution_steps=execution_steps(
                goal, snap, self.db, self.runs.org.workspace_activity(snap.run_id), request=request
            ),
            external_runners=goal.plan.external_runners if not goal.revoked else [],
            result_excerpt=excerpt,
            strategy=goal.plan.strategy,
        )
