"""The private chief chooses an explicit action. Only trusted turn data supplies text."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from functools import partial
from typing import TYPE_CHECKING, Any, Literal

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field

from octop.infra.agents.bot_dispatch import (
    ProposedQuestion,
    ProposedWorkspace,
    build_dispatch_proposal,
)
from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.media.private_text import TextUpload
from octop.infra.organization.dispatch_proposals import propose
from octop.infra.organization.goals import Goals
from octop.infra.organization.message_links import LinkedTaskMessage
from octop.infra.organization.personal_actions import AssignmentBatch, fingerprint
from octop.infra.organization.personal_experts import (
    chief_runner,
    personal_experts,
    resolve_experts,
)
from octop.infra.organization.personal_images import freeze_images, read_text_upload
from octop.infra.organization.personal_intent import (
    UnresolvedAssignments,
    distinct_jobs,
    independent_options,
    selected_options,
    validate_turn,
)
from octop.infra.organization.personal_materials import referenced_material
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.organization.research_context import authorize_sources
from octop.infra.run_control import ControlError
from octop.infra.workspaces.delegation import WorkspaceBinding, WorkspaceMode, authorized_workspaces

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.db.services import SharedServices


class DelegateWorkspace(BaseModel):
    model_config = ConfigDict(extra="forbid")
    workspace: str = Field(min_length=1, max_length=128)
    alias: str = Field(default="", max_length=64)
    mode: WorkspaceMode = "read"


def needs_confirmation(
    db: DatabasePool, owner: int, turn: dict[str, Any], options: TaskOptions
) -> bool:
    """Only the exact specialist and engine offered on this turn can run directly."""
    if options.has_workspace or options.external:
        return True
    leader = chief_runner(db)
    tid = turn.get("thread_id", "")
    if (
        turn.get("version") == 2
        and turn.get("can_dispatch") is True
        and turn.get("owner_id") == owner
        and options.assistant
        and options.collaboration == "single"
    ):
        roster = personal_experts(db, owner, bound=True, default_runner=leader, source_thread=tid)
        [ref] = resolve_experts(options, roster)
        if (
            turn.get("dispatch_engine")
            != fingerprint(get_execution_engine(SettingsRepo(db)).to_dict())
            or turn.get("dispatch_targets", {}).get(ref.agent_id) != ref.model_dump()
        ):
            raise ControlError("expert_unavailable")
        if ref.runner:
            return False
    model = turn.get("model")
    if leader or not model:
        return True
    raw = SettingsRepo(db).get(f"octop_bot:auto_dispatch_models:{owner}")
    try:
        allowed = json.loads(raw or "[]")
    except ValueError:
        return True
    if not isinstance(allowed, list) or model not in allowed:
        return True
    return any(
        ref.runner
        for ref in resolve_experts(
            options, personal_experts(db, owner, bound=True, source_thread=tid)
        )
    )


def progress(item: LinkedTaskMessage) -> dict[str, Any]:
    return {
        "task_id": item.group_id,
        "title": item.title,
        "workspace": item.workspace_name,
        "conflicts": item.workspace_conflicts,
        "status": item.status,
        "parent_task_id": item.parent_task_id,
        "requirements_version": item.requirements_version,
        "can_guide": item.can_guide and not item.workspace_name and not item.workspace_mounts,
        "delivery_status": item.delivery_status,
        "delivery_error": item.delivery_error,
        "selection_reason": item.selection_reason,
        "selected": item.selected_experts,
        "interruption": item.interruption,
        "question_expired": item.question_expired,
        "question_id": item.question_id,
        "question_text": item.question_text,
        "executors": list(
            dict.fromkeys(
                s.expert_name
                for s in item.execution_steps
                if s.expert_name and s.executor_ack == "responded"
            )
        ),
        "steps": [
            {
                "name": s.expert_name,
                "runner": s.runner,
                "step": s.node,
                "task": s.assignment,
                "status": s.status,
                "executor_ack": s.executor_ack,
                "error": s.error,
            }
            for s in item.execution_steps
        ],
        "result": item.result_excerpt,
    }


def personal_tools(
    registry: AgentManager,
    services: SharedServices,
    owner: int,
    require_owner: Callable[[], None],
    context: Callable[[], dict[str, Any]],
) -> list[StructuredTool]:
    db = services.db
    select = partial(selected_options, db, owner)

    def source(refs: list[str] | None) -> tuple[str, dict[str, Any], str]:
        require_owner()
        ctx = context()
        tid, turn = ctx.get("thread_id") or "", ctx.get("personal_request") or {}
        validate_turn(db, owner, tid, turn)
        return tid, turn, referenced_material(db, owner, tid, turn, refs or [])

    async def with_inputs(
        turn: dict[str, Any],
        materials: str,
        options: TaskOptions,
        public_sources: list[str] | None,
    ) -> TaskOptions:
        if not turn.get("attachments") and not public_sources:
            return options
        if turn.get("version") != 2 or not turn.get("chief_id") or not turn.get("thread_id"):
            raise ControlError("requires_private_text_turn")
        if options.collaboration != "single" or not options.assistant:
            raise ControlError("single_expert_required")
        sources = authorize_sources(public_sources or [], turn["text"], materials)
        attachments = turn.get("attachments") or []
        if len(attachments) == 1 and attachments[0].get("kind") == "file":
            upload = TextUpload.model_validate(attachments[0])
            if upload.message_id != turn["message_id"]:
                raise ControlError("source_conflict")
            await read_text_upload(registry, turn["chief_id"], upload)
            return TaskOptions.model_validate(
                {**options.model_dump(), "text_file": upload, "public_sources": sources}
            )
        images = await freeze_images(
            registry,
            owner,
            turn["chief_id"],
            turn["thread_id"],
            turn["message_id"],
            turn.get("attachments") or [],
            text=turn["text"],
        )
        return TaskOptions.model_validate(
            {**options.model_dump(), "images": images, "public_sources": sources}
        )

    def prepare(
        tid: str,
        turn: dict[str, Any],
        materials: str,
        options: TaskOptions,
        workspaces: list[ProposedWorkspace] | None = None,
        questions: list[ProposedQuestion] | None = None,
        title: str = "",
        summary: str = "",
        *,
        action: str = "create",
        item: LinkedTaskMessage | None = None,
        question_id: str = "",
        interrupt: bool = False,
    ) -> dict[str, Any]:
        text = str(turn["text"])
        card = build_dispatch_proposal(
            services,
            owner,
            title or text.strip()[:120],
            summary or text,
            workspaces,
            questions,
            options.collaboration,
        )
        if item:
            card.update(
                task_title=item.title,
                question_text=item.question_text,
                interrupt=interrupt,
                expected=item.version_snapshot(),
            )
        return propose(
            db,
            owner,
            tid,
            turn["message_id"],
            text,
            materials,
            options,
            card,
            action=action,
            task_id=item.group_id if item else "",
            question_id=question_id,
        )

    async def octop_bot_propose_dispatch(
        title: str,
        summary: str,
        assistant: str = "",
        refs: list[str] | None = None,
        public_sources: list[str] | None = None,
        assistant_ids: list[str] | None = None,
        workspaces: list[ProposedWorkspace] | None = None,
        questions: list[ProposedQuestion] | None = None,
        collaboration: Literal["single", "team"] = "single",
    ) -> dict[str, Any]:
        """Only for an explicit confirmation request, workspace or choices. Use delegate
        directly for ordinary handoffs, including first use or a new external expert."""
        try:
            tid, turn, materials = await asyncio.to_thread(source, refs)
            options = await asyncio.to_thread(
                select, tid, turn, assistant, assistant_ids, collaboration, bool(workspaces)
            )
            options = await with_inputs(turn, materials, options, public_sources)
            return await asyncio.to_thread(
                prepare, tid, turn, materials, options, workspaces, questions, title, summary
            )
        except ControlError as exc:
            return {"accepted": False, "reason": exc.code}

    async def octop_bot_delegate(
        assistant: str = "",
        collaboration: Literal["single", "team"] = "single",
        assistant_ids: list[str] | None = None,
        refs: list[str] | None = None,
        public_sources: list[str] | None = None,
        assignments: list[str] | None = None,
        workspace: str = "",
        workspaces: list[DelegateWorkspace] | None = None,
    ) -> dict[str, Any]:
        """Start NEW private work only. Pass one roster assistant ID, or for an explicit team
        pass 2-5 distinct assistant_ids for ONE joint result (team, no assignments).
        For authorized workspace batches the same team may handle each verbatim line.
        For separate deliverables in one sentence or many lines use collaboration=single,
        assignments=[verbatim job 1, verbatim job 2, ...] AND assistant_ids=[id1, id2, ...]
        in the same order. Omit assistant. Keep shared instructions outside the slices;
        the server applies the original prefix and suffix to each job. Use refs for
        earlier user material. When the user corrects an unstarted batch, reference
        ONE earlier message via refs, quote its original job slices unchanged, and use
        the updated recipients in assistant_ids. workspace is read-only. To request
        writes pass workspaces with mode=write. If a confirmation appears, stop. Never substitute
        an unavailable recipient. For follow-ups use octop_bot_tell_task, never this tool.
        Current uploaded images or a single TXT are passed automatically. To look up a public release pass
        public_sources=["owner/repo"], or use an exact public HTTPS URL from the user."""
        tasks = registry.personal_tasks
        if not tasks:
            return {"accepted": False, "reason": "requires_private_text_turn"}
        accepted: list[LinkedTaskMessage] = []

        def receipts() -> dict[str, list[str]]:
            return {
                "task_ids": [t.group_id for t in accepted],
                "statuses": [t.status for t in accepted],
            }

        try:
            tid, turn, materials = await asyncio.to_thread(source, refs)
            if workspace and workspaces:
                raise ControlError("conflicting_workspace_options")
            entries = [DelegateWorkspace(workspace=workspace)] if workspace else workspaces or []
            # Explicit workspace batches use the same team for each line,
            # with separate grants, copies and receipts checked below.
            if assignments is not None and not entries and collaboration == "team":
                return {
                    "accepted": False,
                    "reason": "requires_intact_text",
                    "expected_arguments": {
                        "collaboration": "team",
                        "assistant_ids": "two to five distinct eligible expert IDs",
                        "omit": ["assistant", "assignments"],
                    },
                }
            if assignments is not None and (turn.get("attachments") or public_sources):
                return {"accepted": False, "reason": "requires_intact_text"}
            recipients: tuple[str, ...] = ()
            excerpts: tuple[str, ...] = ()
            if assignments is not None and collaboration == "single" and not entries:
                parts, choices, excerpts = await asyncio.to_thread(
                    independent_options,
                    db,
                    owner,
                    tid,
                    turn,
                    assistant,
                    assistant_ids,
                    assignments,
                    materials,
                    context().get("locale") or "en",
                )
                if assistant_ids:
                    recipients = tuple(choice.assistant for choice in choices)
                options = choices[0]
            else:
                options = await asyncio.to_thread(
                    select, tid, turn, assistant, assistant_ids, collaboration, bool(entries)
                )
                parts = distinct_jobs(turn["text"], assignments)
                options = await with_inputs(turn, materials, options, public_sources)
                choices = [options] * len(parts)
            if entries:
                grants = await asyncio.to_thread(authorized_workspaces, db, owner)
                bindings = []
                for entry in entries:
                    matches = [g for g in grants if entry.workspace in (g.workspace_id, g.name)]
                    if len(matches) != 1:
                        raise ControlError("workspace_not_authorized")
                    bindings.append(
                        WorkspaceBinding(
                            workspace_id=matches[0].workspace_id, alias=entry.alias, mode=entry.mode
                        )
                    )
                options = TaskOptions.model_validate(
                    {**options.model_dump(), "workspace_bindings": bindings}
                )
                choices = [options] * len(parts)
            for choice in choices:
                if not await asyncio.to_thread(needs_confirmation, db, owner, turn, choice):
                    continue
                if assignments:
                    # Reformatting cannot resolve a genuine confirmation requirement.
                    return {"accepted": False, "reason": "requires_intact_text"}
                mounts = [
                    ProposedWorkspace(path_or_id=b.workspace_id, alias=b.alias, mode=b.mode)
                    for b in options.workspace_bindings
                ]
                return await asyncio.to_thread(prepare, tid, turn, materials, options, mounts)
            for i, (part, selected) in enumerate(zip(parts, choices, strict=True)):

                def confirm(tx: DatabasePool, option: TaskOptions = selected) -> bool:
                    # Recheck the same recipient in the transaction that records this part.
                    return needs_confirmation(tx, owner, turn, option)

                accepted.append(
                    await tasks.coordinate(
                        owner,
                        tid,
                        part,
                        f"turn-{turn['message_id']}:{i}",
                        selected,
                        require_experts=True,
                        source_message_id=turn["message_id"],
                        materials=materials,
                        batch=AssignmentBatch(parts, recipients, excerpts),
                        original=turn["text"],
                        require_confirmation=confirm,
                    )
                )
        except (ControlError, ValueError, OctopError) as exc:
            if isinstance(exc, OctopError):
                reason = "conflict" if exc.code == ErrorCode.THREAD_TURN_ACTIVE else "forbidden"
            else:
                reason = exc.code if isinstance(exc, ControlError) else "invalid"
            details: dict[str, Any] = {"accepted": False, "reason": reason}
            if accepted:
                return {**details, "started": len(accepted), **receipts()}
            if isinstance(exc, UnresolvedAssignments):
                details["unresolved_assignments"] = exc.positions
            if assignments and reason in {
                "assistant_required",
                "assignment_target_mismatch",
                "requires_intact_text",
            }:
                details["expected_arguments"] = {
                    "collaboration": "single",
                    "assistant_ids": "one eligible ID per assignment in order",
                    "assignments": "exact user text of each independent job, no omitted constraints",
                }
            return details
        return {
            "accepted": True,
            "count": len(accepted),
            **receipts(),
            "selections": [
                {
                    "task_id": t.group_id,
                    "selected": t.selected_experts,
                    "reason": t.selection_reason,
                }
                for t in accepted
            ],
        }

    async def guide(
        task_id: str,
        refs: list[str] | None,
        action: str,
        interrupt: bool = False,
        question_id: str = "",
        public_sources: list[str] | None = None,
    ) -> dict[str, Any]:
        tasks = registry.personal_tasks
        try:
            tid, turn, materials = await asyncio.to_thread(source, refs)
            if not tasks or not task_id:
                raise ControlError("clarification_required")
            expected = turn.get("tasks", {}).get(task_id)
            if turn.get("version") == 2 and not expected:
                raise ControlError("clarification_required")
            items = await asyncio.to_thread(tasks.personal_progress, owner, tid)
            item = next((i for i in items if i.group_id == task_id), None)
            if not item or item.workspace_mounts or item.workspace_name:
                raise ControlError("clarification_required")
            goal = await asyncio.to_thread(Goals(db).read, owner, task_id)
            options = goal.plan.execution or TaskOptions()
            if action == "reopen":
                if (
                    item.status != "completed"
                    or item.strategy != "single"
                    or len(goal.plan.experts) != 1
                    or interrupt
                ):
                    raise ControlError("reopen_unavailable")
                options = TaskOptions(
                    assistant=goal.plan.experts[0].agent_id, collaboration="single"
                )
                options = await with_inputs(turn, materials, options, public_sources)
            elif turn.get("attachments") or public_sources:
                raise ControlError("requires_completed_round")
            else:
                options = options.model_copy(
                    update={
                        "images": [],
                        "text_file": None,
                        "public_sources": [],
                        "round_model": None,
                    }
                )
            if action == "reply" and not question_id:
                raise ControlError("stale")
            updated = None
            if not interrupt and not materials and item.strategy == "single":
                try:
                    updated = await tasks.continue_turn(
                        owner,
                        tid,
                        turn["text"],
                        turn["message_id"],
                        task_id=task_id,
                        expected=expected or item.version_snapshot(),
                        action=action,
                        question_id=question_id,
                        inputs=options if action == "reopen" else None,
                    )
                except ControlError as exc:
                    if exc.code != "confirmation_required":
                        raise
            if updated is None and (
                action == "reopen"
                or goal.plan.external_runners
                or await asyncio.to_thread(needs_confirmation, db, owner, turn, options)
            ):
                if action == "append" and not item.can_guide:
                    raise ControlError(
                        "task_" + item.status
                        if item.status in {"completed", "failed"}
                        else "blocked"
                    )
                if action == "reply" and item.question_id != question_id:
                    raise ControlError("stale")
                if expected and expected != item.version_snapshot():
                    raise ControlError("stale")
                return await asyncio.to_thread(
                    prepare,
                    tid,
                    turn,
                    materials,
                    options,
                    action=action,
                    item=item,
                    question_id=question_id,
                    interrupt=interrupt,
                )
            if updated is None:
                updated = await tasks.guide_turn(
                    owner,
                    tid,
                    turn["text"],
                    turn["message_id"],
                    task_id=task_id,
                    materials=materials,
                    question_id=question_id,
                    expected=expected,
                    interrupt=interrupt,
                    require_confirmation=lambda tx: needs_confirmation(tx, owner, turn, options),
                )
            return {
                "accepted": True,
                "route": action,
                **(
                    {
                        "parent_task_id": updated.parent_task_id,
                        "creates_new_task": True,
                        "updates_original": False,
                    }
                    if action == "reopen"
                    else {}
                ),
                "task_id": updated.group_id,
                "status": updated.status,
                "requirements_version": updated.requirements_version,
                "executor_ack": updated.execution_steps[0].executor_ack
                if updated.strategy == "single" and updated.execution_steps
                else "unconfirmed",
                **({"interruption": updated.interruption} if interrupt else {}),
            }
        except ControlError as exc:
            return {"accepted": False, "reason": exc.code}

    async def octop_bot_tell_task(
        task_id: str,
        refs: list[str] | None = None,
        public_sources: list[str] | None = None,
        mode: Literal["append", "reopen"] = "append",
        interrupt: bool = False,
    ) -> dict[str, Any]:
        """Continue the same conversation with the same expert. Append to an active round.
        Use mode=reopen on the latest relevant completed task_id. Same-scope follow-ups
        run directly as linked rounds, preserving earlier results. Prior material carries
        over automatically. Supply refs only for additional sources. In reopen mode, new
        images are attached automatically and public_sources enables a fresh lookup of
        GitHub owner/repo or an exact public HTTPS URL supplied by the user.
        Ask when the target is ambiguous. An interrupt request is not proof of cancellation."""
        return await guide(task_id, refs, mode, interrupt, public_sources=public_sources)

    async def octop_bot_reply_task(
        task_id: str, question_id: str, refs: list[str] | None = None
    ) -> dict[str, Any]:
        """Answer one open expert question. This cannot approve execution or accept delivery."""
        return await guide(task_id, refs, "reply", question_id=question_id)

    async def octop_bot_progress() -> dict[str, Any]:
        """Read only this conversation's work. Report actual executors and selection_reason.
        A saved report does not confirm client receipt. Never re-dispatch."""
        await asyncio.to_thread(require_owner)
        ctx = context()
        tasks, tid = registry.personal_tasks, ctx.get("thread_id")
        if not tasks or not tid or not ctx.get("personal_request"):
            return {"status": "requires_private_chat"}
        items = await asyncio.to_thread(tasks.personal_progress, owner, tid)
        return (
            {"assignments": [progress(item) for item in items]}
            if items
            else {"status": "no_personal_task"}
        )

    actions = (
        octop_bot_delegate,
        octop_bot_tell_task,
        octop_bot_reply_task,
        octop_bot_propose_dispatch,
        octop_bot_progress,
    )
    return [StructuredTool.from_function(coroutine=action) for action in actions]
