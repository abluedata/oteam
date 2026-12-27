"""Run private assignments as separate, owner-bound dashboard conversations."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.i18n import tr
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.thread_messages import ThreadMessageRepo
from octop.infra.db.repos.threads import clip_thread_title
from octop.infra.db.repos.users import UserRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.run_control import ControlError, Snapshot
from octop.infra.run_control.contracts import ExecutionBinding
from octop.infra.utils.locale import resolve_user_locale
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.assignment_copy import (
    AssignmentMounts,
    assignment_file_tools,
    bind_assignment,
)

from .goals import Goal, Goals
from .personal_acp import run_external
from .personal_experts import ExpertRef, assigned_expert, private_chief_thread
from .workspace_tools import workspace_tools

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.gateway.gateway import Gateway

    from .execution import Cancellation


logger = logging.getLogger(__name__)


class ExpertSessions:
    def __init__(self, gateway: Gateway, registry: AgentManager):
        from .parallel_chat import ParallelChat

        self.parallel_chat = ParallelChat(self)
        self.gateway = gateway
        self.registry = registry
        self._delivery: dict[str, str] = {}

    @staticmethod
    def receipt_key(snap: Snapshot) -> str:
        return f"handoff:{snap.run_id}:{snap.generation}:{snap.requirements_version}"

    def delivery_status(self, db: DatabasePool, tid: str, snap: Snapshot) -> str:
        key = self.receipt_key(snap)
        known = self._delivery.get(key)
        if known:
            return known
        # Projection may be unavailable after restart. Never infer success from execution alone.
        return (
            "appended" if ThreadMessageRepo(db).anchored_message(tid, None, key) else "unconfirmed"
        )

    async def report(
        self, db: DatabasePool, goal: Goal, snap: Snapshot, result: str | None
    ) -> None:
        key = self.receipt_key(snap)
        logger.info(
            "task=%s handoff=%s result=%s", goal.group_id, key, "completed" if result else "failed"
        )
        if len(self._delivery) >= 2048:
            self._delivery.pop(next(iter(self._delivery)))
        self._delivery[key] = "pending"
        owner = goal.owner_id

        def destination() -> tuple[str, str, str, str]:
            # A later link or the user's currently selected chat is never a reply address.
            with db.connect() as conn:
                link = conn.execute(
                    """SELECT source_id, agent_id, source_kind, created_by, source_message_id
                       FROM organization_message_links WHERE group_id=? ORDER BY id LIMIT 1""",
                    (goal.group_id,),
                ).fetchone()
            if not link or link["source_kind"] != "chat_thread" or link["created_by"] != owner:
                raise ControlError("forbidden")
            text = result or self._failure_report(db, goal, snap)
            return link["agent_id"], link["source_id"], link["source_message_id"] or "", text

        def authorize() -> None:
            if private_chief_thread(db, owner, tid).agent_id != chief or not Goals(db).allows(
                owner, goal.group_id, "execute"
            ):
                raise ControlError("forbidden")

        try:
            chief, tid, mid, text = await asyncio.to_thread(destination)
            await self.parallel_chat.wait_for_source(owner, tid, mid, goal.group_id)
            await self.registry.append_background_message(chief, tid, key, text, authorize)
        except Exception:
            self._delivery[key] = "append_failed"
            logger.warning("handoff %s append_failed", key)
            return

        self._delivery[key] = "appended"
        logger.info("handoff %s appended", key)
        # A completed callback or a legacy None result provides no client acknowledgement.
        try:
            thread = await asyncio.to_thread(private_chief_thread, db, owner, tid)
            pushed = await self.gateway.notify_dashboard_push(thread, chief, text, message_id=key)
        except Exception:
            pushed = False
        if pushed is False:
            self._delivery[key] = "push_failed"
            logger.warning("handoff %s push_failed", key)
        elif pushed is True:
            logger.info("handoff %s push_attempted", key)

    @staticmethod
    def _failure_report(db: DatabasePool, goal: Goal, snap: Snapshot) -> str:
        locale = resolve_user_locale(user_repo=UserRepo(db), user_id=goal.owner_id)
        parts = [tr("octop_bot.handoff_failed", locale)]
        names = {ref.agent_id: ref.name for ref in goal.plan.experts}
        steps = {
            step.step_id: step
            for step in snap.steps
            if step.generation == snap.generation
            and step.requirements_version == snap.requirements_version
        }
        if any(s.evidence == "expert_not_running" for s in steps.values()):
            parts.append(tr("octop_bot.expert_not_running", locale))
        elif any(s.evidence == "expert_unavailable" for s in steps.values()):
            parts.append(tr("octop_bot.expert_unavailable", locale))
        if any(s.evidence == "external_region_unsupported" for s in steps.values()):
            parts.append(tr("octop_bot.external_region", locale))
        for key in ("image_not_supported", "image_unavailable"):
            if any(s.evidence == key for s in steps.values()):
                parts.append(tr("octop_bot." + key, locale))
        for message in snap.messages:
            step = steps.get(message.message_id)
            name = names.get(message.speaker_id)
            if name and step and step.status == "completed" and step.node_id.startswith("draft-"):
                parts.append(tr("octop_bot.partial_result", locale, name=name, result=message.text))
        return "\n\n".join(parts)

    def _prepare(
        self,
        db: DatabasePool,
        owner: int,
        expert: ExpertRef,
        material: dict[str, Any],
        cancel: Cancellation,
    ) -> InboundMessage:
        row = assigned_expert(db, owner, expert)
        if cancel.workspace and row.kind == "managed":
            raise ControlError("external_forbidden")
        if self.registry.effective_managed_runner(row) != expert.runner:
            raise ControlError("external_forbidden")
        agent = row.agent_id
        model = ""
        if not expert.runner:
            model = (
                cancel.round_model.model
                if cancel.round_model
                else cancel.workspace_engine.model
                if cancel.workspace_engine
                else (
                    self.registry.providers.resolve_explicit_default_model(
                        row, self.registry.get_config(agent)
                    )
                    or self.registry.resolve_fallback_model_ref()
                    or ""
                )
            )
            if (
                not model
                or not self.registry.model_ref_allowed_for_user(owner, model)
                or (
                    (cancel.workspace_engine or cancel.round_model)
                    and not self.registry.is_auto_route_model_available(model)
                )
            ):
                raise ControlError("model_unavailable")
            if cancel.images and not self.registry.providers.is_model_ref_multimodal(model):
                raise ControlError("image_not_supported")
        locale = resolve_user_locale(user_repo=UserRepo(db), user_id=owner)
        task = material["assigned_deliverable"] or material["goal"]
        if cancel.workspace:
            if isinstance(cancel.workspace, AssignmentMounts):
                readonly_label = "只读" if locale.lower().startswith("zh") else "read-only"
                writable_label = "可写" if locale.lower().startswith("zh") else "read/write"
                mount_lines = "\n".join(
                    f"- {c.grant.alias}/ ({c.grant.name}, "
                    f"{readonly_label if c.grant.mode == 'read' else writable_label})"
                    for c in cancel.workspace.copies
                )
                text = tr(
                    "octop_bot.workspace_multi_assignment"
                    if material["assigned_deliverable"]
                    else "octop_bot.workspace_multi_single_assignment",
                    locale,
                    task=task,
                    goal=material["goal"],
                    mounts=mount_lines,
                )
            else:
                text = tr(
                    "octop_bot.workspace_assignment"
                    if material["assigned_deliverable"]
                    else "octop_bot.workspace_single_assignment",
                    locale,
                    task=task,
                    goal=material["goal"],
                    name=cancel.workspace.grant.name,
                )
                if cancel.workspace.grant.mode == "read":
                    text += "\n" + tr("octop_bot.workspace_readonly_note", locale)
        else:
            text = tr("octop_bot.assignment", locale, task=task, goal=material["goal"])
        if not cancel.workspace and not material["assigned_deliverable"]:
            text += "\n" + tr("octop_bot.expert_question_protocol", locale).format()
        if material.get("consultation"):
            text += tr("octop_bot.inputs", locale, inputs="\n\n".join(material["consultation"]))
        if material.get("public_evidence"):
            text += tr("octop_bot.public_evidence", locale, evidence=material["public_evidence"])
        if material.get("materials"):
            text += tr("octop_bot.referenced_material", locale, materials=material["materials"])
        if material["changes"]:
            text += tr("octop_bot.guidance", locale, changes="\n".join(material["changes"]))
        if material["previous"]:
            text += tr("octop_bot.inputs", locale, inputs="\n\n".join(material["previous"]))
        tid = "thr_" + new_ulid()
        key = ThreadRegistry.make_key(
            agent_id=agent,
            channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
            channel_subject_id=str(owner),
            channel_chat_type=f"assignment-{tid}",
        )
        if cancel.is_set() or not cancel.record:
            raise ControlError("stale")
        if expert.runner:
            cancel.expert_thread_id = tid
        else:
            cancel.record(
                ExecutionBinding(
                    runner="direct", model=model, session_id=tid, assignment=task[:800]
                )
            )
        self.gateway.thread_registry.create_thread(
            agent_id=agent,
            user_id=owner,
            thread_id=tid,
            session_key=key,
            channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
            title=clip_thread_title(f"{row.name} · {task}"),
        )
        return InboundMessage(
            tenant_id=agent,
            channel_id="personal-assignment",
            channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
            channel_session_id=key,
            channel_subject=ChannelSubject(subject_id=str(owner)),
            content=[TextContent(text=text), *cancel.images],
            allowed_tools=sorted(assignment_file_tools(cancel.workspace))
            if cancel.workspace
            else [],
            metadata={
                "session_key": key,
                "thread_id": tid,
                "model": model,
                "mcp_servers": [],
                "knowledge_base_ids": [],
                "skills": [],
                "conversation_mode": "craft" if cancel.workspace else "ask",
            },
        )

    async def _external(
        self,
        db: DatabasePool,
        owner: int,
        expert: ExpertRef,
        msg: InboundMessage,
        task: str,
        turn: str,
        cancel: Cancellation,
    ) -> str:
        tid = cancel.expert_thread_id
        if not tid or not expert.runner:
            raise ControlError("external_forbidden")

        def authorize() -> None:
            if cancel.is_set():
                raise ControlError("stale")
            assigned_expert(db, owner, expert)

        await self.registry.append_background_message(
            expert.agent_id, tid, f"{turn}:request", msg.text, authorize, assignment=True
        )
        logger.info("expert session=%s turn=%s request_appended", tid, turn)
        locale = await asyncio.to_thread(resolve_user_locale, user_repo=UserRepo(db), user_id=owner)
        role = tr("octop_bot.expert_role", locale, name=expert.name)
        try:
            if cancel.workspace:
                role += "\n" + tr("octop_bot.external_workspace", locale)
            async with workspace_tools(self.registry, expert, cancel, authorize):
                reply = await run_external(
                    db,
                    expert.runner,
                    f"{role}\n{msg.text}",
                    len(msg.text) < 600,
                    task[:800],
                    cancel,
                )
        except ControlError as exc:
            if not cancel.is_set():
                key = {
                    "external_region_unsupported": "external_region",
                    "image_not_supported": "image_not_supported",
                    "image_unavailable": "image_unavailable",
                }.get(exc.code, "expert_failed")
                await self.registry.append_background_message(
                    expert.agent_id,
                    tid,
                    f"{turn}:failed",
                    tr("octop_bot." + key, locale),
                    authorize,
                )
            raise
        await self.registry.append_background_message(
            expert.agent_id, tid, f"{turn}:reply", reply, authorize
        )
        return reply

    async def run(
        self,
        db: DatabasePool,
        owner: int,
        expert: ExpertRef,
        material: dict[str, Any],
        write: Callable[[str], None],
        cancel: Cancellation,
    ) -> str:
        msg = await asyncio.to_thread(self._prepare, db, owner, expert, material, cancel)
        tid = str(msg.metadata["thread_id"])
        processor, hub = self.gateway.processor, self.gateway.ws_hub
        loop = asyncio.get_running_loop()

        def interrupt() -> None:
            loop.call_soon_threadsafe(processor.cancel_agent_stream, expert.agent_id, tid)

        unbind = cancel.bind(interrupt)
        answer: list[str] = []
        completed = failed = False
        turn = new_ulid()
        logger.info(
            "expert session=%s turn=%s agent=%s dispatching changes=%d",
            tid,
            turn,
            expert.agent_id,
            len(material["changes"]),
        )
        hub.mark_turn_active(tid)
        try:
            await hub.push_to_thread(
                tid, {"type": "turn.started", "turn_id": turn, "phase": "streaming_text"}
            )
            await hub.push_to_thread(tid, {"type": "user", "turn_id": turn, "content": msg.text})
            if cancel.is_set():
                raise ControlError("stale")
            if expert.runner:
                reply = await self._external(
                    db,
                    owner,
                    expert,
                    msg,
                    material["assigned_deliverable"] or material["goal"],
                    turn,
                    cancel,
                )
                await hub.push_to_thread(tid, {"type": "token", "content": reply, "turn_id": turn})
                logger.info("expert session=%s turn=%s responded", tid, turn)
                await asyncio.to_thread(write, reply)
                return reply
            with bind_assignment(cancel.workspace, tid, expert.agent_id) as target:
                first = True
                async for chunk in processor.iter_turn_chunks(msg):
                    kind = chunk.get("type")
                    if first:
                        first = False
                        event = (
                            kind
                            if kind in {"error", "hitl_required", "token", "delta", "done"}
                            else "other"
                        )
                        logger.info(
                            "expert session=%s turn=%s processor_first_event=%s", tid, turn, event
                        )
                    if kind == "done":
                        completed = True
                    if kind in {"error", "hitl_required"}:
                        failed = True
                    if kind in {"tool_call_chunk", "tool_result"}:
                        if not cancel.workspace:
                            failed = True
                        else:
                            answer.clear()
                            await hub.push_to_thread(tid, {**chunk, "turn_id": turn})
                    if kind in {"token", "delta"} and not failed and not cancel.is_set():
                        piece = str(chunk.get("content") or chunk.get("text") or "")
                        if piece:
                            answer.append(piece)
                            await hub.push_to_thread(
                                tid, {"type": "token", "content": piece, "turn_id": turn}
                            )
            if cancel.workspace:
                await asyncio.to_thread(cancel.workspace.root)
            if target and target.write_failures:
                raise ControlError(next(iter(target.write_failures.values())))
            if cancel.is_set():
                raise ControlError("stale")
            if failed:
                raise ControlError("model_failed")
            reply = "".join(answer).strip()
            if not completed or not reply:
                raise ControlError("incomplete_output")
            logger.info("expert session=%s turn=%s responded", tid, turn)
            await asyncio.to_thread(write, reply)
            return reply
        except OctopError as exc:
            # The executor may stop between intake and saving the request/response.
            if exc.code in {ErrorCode.AGENT_NOT_RUNNING, ErrorCode.AGENT_FAILED}:
                raise ControlError("expert_not_running") from exc
            if exc.code == ErrorCode.AGENT_NOT_FOUND:
                raise ControlError("expert_unavailable") from exc
            raise
        finally:
            unbind()
            hub.mark_turn_idle(tid)
            await hub.push_to_thread(tid, {"type": "done", "turn_id": turn})
