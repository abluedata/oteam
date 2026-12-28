"""Independent private chat turns. Only the final history write shares the turn lock."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from octop.i18n import tr
from octop.infra.agents.bot_side import invoke_text_model, snapshot
from octop.infra.agents.personal_tools import personal_tools
from octop.infra.agents.private_context import prepare_private_context
from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.run_control import ControlError
from octop.infra.users.resource_policy import assert_token_quota_available

from .goals import module_allowed
from .manual_dispatch import declines_dispatch
from .parallel_guidance import guide_draft
from .parallel_messages import ParallelPreview, ParallelReply, ParallelRequest, history_exchange
from .personal_acp import run_external
from .personal_actions import action_key, fingerprint
from .personal_experts import chief_runner, private_task_thread, text_runners
from .personal_images import read_text_upload
from .personal_routing import external_allowed
from .task_choices import task_choices

if TYPE_CHECKING:
    from octop.infra.db.repos.threads import ThreadRow
    from octop.infra.db.services import SharedServices
    from octop.infra.users.identity import User

    from .expert_sessions import ExpertSessions

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class _Turn:
    request: ParallelRequest
    task: asyncio.Task[ParallelReply]
    timestamp: int

    def reply(self) -> ParallelReply | None:
        return self.task.result() if self.task.done() else None


class _Decision(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)


class _Answer(_Decision):
    action: Literal["answer", "clarify", "choose"]
    text: str = Field(min_length=1, max_length=12000)


class _Steer(_Decision):
    action: Literal["steer"]


class _Delegate(_Decision):
    action: Literal["delegate"]
    assistant: str = Field(min_length=1, max_length=256)
    refs: list[str] = Field(default_factory=list, max_length=24)


class _Multi(_Decision):
    action: Literal["batch", "team"]
    assistant_ids: list[str] = Field(min_length=2, max_length=5)
    assignments: list[str] = Field(default_factory=list, max_length=5)
    refs: list[str] = Field(default_factory=list, max_length=24)


class _FollowUp(_Decision):
    action: Literal["append", "reply", "reopen"]
    task_id: str = Field(min_length=1, max_length=256)
    question_id: str = Field(default="", max_length=256)
    refs: list[str] = Field(default_factory=list, max_length=24)


_DECISION: TypeAdapter[_Answer | _Steer | _Delegate | _Multi | _FollowUp] = TypeAdapter(
    _Answer | _Steer | _Delegate | _Multi | _FollowUp
)


class ParallelChat:
    """Bound outstanding work and coalesce transport retries per authenticated source."""

    def __init__(self, sessions: ExpertSessions):
        self.sessions = sessions
        self._turns: dict[tuple[int, str, str], _Turn] = {}
        self._writes: dict[tuple[int, str, str], asyncio.Task[None]] = {}
        self._followups: dict[tuple[int, str, str], str] = {}
        self._closing = False

    async def wait_for_source(self, owner: int, tid: str, mid: str, task_id: str) -> None:
        """A fast expert may finish before its originating instruction reaches history."""
        for key in reversed(self._writes):
            if key[:2] != (owner, tid):
                continue
            if self._turns[key].request.message_id == mid or self._followups.get(key) == task_id:
                await asyncio.shield(self._writes[key])
                return

    async def shutdown(self) -> None:
        self._closing = True
        jobs = [t.task for t in self._turns.values() if not t.task.done()]
        writes = list(self._writes.values())
        for job in [*jobs, *writes]:
            job.cancel()
        await asyncio.gather(*jobs, *writes, return_exceptions=True)

    def _authorize(
        self, services: SharedServices, owner: int, tid: str, chief: str | None = None
    ) -> ThreadRow:
        thread = private_task_thread(services.db, owner, tid)
        if (chief is not None and thread.agent_id != chief) or not module_allowed(
            services.db, owner
        ):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        row = self.sessions.registry.get_row(thread.agent_id)
        if not row or row.user_id != owner or not row.enabled or row.kind == "team":
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return thread

    async def pending(
        self, services: SharedServices, owner: int, tid: str, *, checking: list[str] | None = None
    ) -> list[ParallelPreview]:
        """Restore pending turns and acknowledge revisions already handed to the socket."""
        await asyncio.to_thread(self._authorize, services, owner, tid)
        previews = []
        ids = set(checking or ())
        for key, turn in self._turns.items():
            if key[:2] != (owner, tid):
                continue
            if turn.task.cancelled() or (turn.task.done() and turn.task.exception()):
                continue
            reply = turn.reply()
            if key not in self._writes and not (
                turn.request.message_id in ids and reply and reply.kind == "steered"
            ):
                continue
            previews.append(
                ParallelPreview(
                    message_id=turn.request.message_id,
                    text=turn.request.text,
                    timestamp=turn.timestamp,
                    attachment=turn.request.attachment.model_dump(exclude={"sha256"})
                    if turn.request.attachment
                    else None,
                    reply=reply,
                )
            )
        return previews

    def _paused(self, owner: int, tid: str, chief: str) -> bool:
        store = self.sessions.gateway.processor.hitl_coordinator.store
        return store.resolve_pending_for_thread(tid, agent_id=chief, user_id=owner) is not None

    async def submit(
        self, services: SharedServices, user: User, body: ParallelRequest
    ) -> ParallelReply:
        owner, tid = user.id, body.source_id
        thread = await asyncio.to_thread(self._authorize, services, owner, tid)
        chief = thread.agent_id
        if self._closing:
            raise ControlError("blocked")
        key = (owner, tid, body.command_id)
        cached = self._turns.get(key)
        if cached:
            if cached.request != body:
                raise ControlError("source_conflict")
            return await asyncio.shield(cached.task)
        if self._paused(owner, tid, chief):
            raise ControlError("blocked")
        if not self.sessions.gateway.ws_hub.is_turn_active(tid):
            return ParallelReply(kind="inactive", message_id=body.message_id)
        if sum(k[0] == owner and not t.task.done() for k, t in self._turns.items()) >= 8:
            raise ControlError("busy")
        if len(self._turns) >= 128:
            oldest = next((k for k in self._turns if k not in self._writes), None)
            if not oldest:
                raise ControlError("busy")
            del self._turns[oldest]
        previous = next((self._writes[k] for k in reversed(self._writes) if k[:2] == key[:2]), None)
        draft = self.sessions.gateway.ws_hub.public_draft(tid)
        task = asyncio.create_task(self._run(services, owner, thread, body, draft))
        self._turns[key] = _Turn(body, task, time.time_ns() // 1_000_000)

        async def persist() -> None:
            # Only history is serialized. A slow question cannot delay later replies.
            try:
                if previous:
                    await previous
                try:
                    result = await task
                except Exception:
                    self._turns.pop(key, None)
                    return
                # The socket persists steers using the drained human message ID.
                if result.kind != "steered":
                    await self._write(services, owner, thread, body, result)
            finally:
                self._writes.pop(key, None)
                self._followups.pop(key, None)

        self._writes[key] = asyncio.create_task(persist())
        return await asyncio.shield(task)

    def _read_only(self, thread: ThreadRow, body: ParallelRequest) -> bool:
        meta = self.sessions.gateway.steer.continuation_metadata(thread.thread_id)
        return (
            body.read_only
            or thread.conversation_mode in ("ask", "plan")
            or meta.get("conversation_mode") in ("ask", "plan")
            or meta.get("session_mode") in ("ask", "plan")
        )

    def _recent_answers(self, owner: int, body: ParallelRequest) -> list[dict[str, str]]:
        # Some replies are already visible to the user but still waiting for the
        # original socket to finish. They are context, never new reference IDs.
        answers = []
        for key in self._writes:
            if key[:2] != (owner, body.source_id):
                continue
            if key[2] == body.command_id:
                break
            turn = self._turns[key]
            if turn.task.done() and not turn.task.cancelled() and not turn.task.exception():
                answers.append(
                    {"question": turn.request.text[:800], "reply": turn.task.result().text[:800]}
                )
        return answers[-6:]

    def _context(
        self, services: SharedServices, owner: int, thread: ThreadRow, body: ParallelRequest
    ) -> tuple[dict[str, Any], dict[str, Any], str, str | None]:
        tid, chief, mid = thread.thread_id, thread.agent_id, body.message_id
        registry = self.sessions.registry
        if services.thread_message_repo.anchored_message(
            tid, None, mid
        ) or services.settings_repo.get(action_key(owner, tid, mid)):
            raise ControlError("source_conflict")
        assert_token_quota_available(services.user_policy_repo, services.usage_repo, owner)
        row = registry.get_row(chief)
        if not row or not registry.get_agent(chief):
            raise ControlError("model_unavailable")
        runner = registry.effective_managed_runner(row)
        model = (
            ""
            if runner
            else (
                body.model_ref
                or registry.get_thread_model(chief, tid)
                or thread.model_ref
                or row.default_model
            )
        )
        cfg: dict[str, Any] = {
            "octop_bot_browser": True,
            "thread_id": tid,
            "octop_bot_read_only": self._read_only(thread, body),
            # Auto and role aliases are not proof of an approved provider/model.
            "octop_auto_route": not model or "/" not in model,
            "personal_request": {"message_id": mid, "text": body.text},
        }
        if upload := body.upload:
            cfg["personal_request"]["attachments"] = [upload.model_dump()]
        briefing = prepare_private_context(
            registry,
            chief,
            {
                "user": str(owner),
                "agent_id": chief,
                "thread_id": tid,
                "configurable": cfg,
                "model": model,
                "messages": [body.text],
            },
        )
        if services.thread_message_repo.projection_status(tid) == "ready":
            _, conversation = snapshot(services, owner, chief, tid, None, owned_only=True)
            briefing["conversation"] = conversation[-12:]
        return cfg, briefing, model or "", runner

    async def _infer(
        self,
        services: SharedServices,
        owner: int,
        thread: ThreadRow,
        instruction: str,
        prompt: str,
        model: str,
        runner: str | None,
    ) -> str:
        registry = self.sessions.registry
        chief = thread.agent_id
        row = await asyncio.to_thread(registry.get_row, chief)
        if runner != await asyncio.to_thread(registry.effective_managed_runner, row):
            raise ControlError("stale")
        if not runner:
            return await invoke_text_model(
                services,
                registry,
                owner,
                chief,
                thread.thread_id,
                model,
                instruction,
                prompt,
                source="parallel_chat",
            )
        from .execution import Cancellation

        if row and row.kind == "managed":
            allowed = await asyncio.to_thread(text_runners, services.db, owner)
            selected = next((r for r in allowed if r == runner), None)
        else:
            selected = await asyncio.to_thread(chief_runner, services.db)
        if (
            not selected
            or selected != runner
            or not await asyncio.to_thread(external_allowed, services.db)
        ):
            raise ControlError("external_forbidden")

        def verify(_: object) -> None:
            self._authorize(services, owner, thread.thread_id, chief)
            if registry.effective_managed_runner(registry.get_row(chief)) != selected:
                raise ControlError("stale")

        signal = Cancellation(verify)
        try:
            return await run_external(
                services.db, selected, instruction + "\n" + prompt, False, "parallel_chat", signal
            )
        except asyncio.CancelledError:
            await asyncio.to_thread(signal.abort)
            raise

    async def _run(
        self,
        services: SharedServices,
        owner: int,
        thread: ThreadRow,
        body: ParallelRequest,
        draft: tuple[str, str, str] | None,
    ) -> ParallelReply:
        tid, chief = thread.thread_id, thread.agent_id
        cfg, briefing, model, runner = await asyncio.to_thread(
            self._context, services, owner, thread, body
        )
        if recent := self._recent_answers(owner, body):
            briefing["recent_answers"] = recent
        locale = cfg["locale"]
        if draft:
            briefing["in_progress"] = {"question": draft[1][:4000], "partial": draft[2][-4000:]}
        material = None
        if upload := body.upload:
            material = await read_text_upload(self.sessions.registry, chief, upload)
        prompt = json.dumps({"context": briefing, "request": body.text}, ensure_ascii=False)
        instruction = tr("octop_bot.parallel_prompt", locale)
        if draft:
            instruction += "\n" + tr("octop_bot.parallel_revision", locale)
        if briefing.get("tasks"):
            instruction += "\n" + tr("octop_bot.parallel_choose", locale)
        if cfg["personal_request"].get("task_refs"):
            instruction += "\n" + tr("octop_bot.task_refs_prompt", locale)
        if material is not None:
            instruction += "\n" + tr("octop_bot.parallel_file", locale)
        if "self" in briefing:
            instruction += "\n" + tr("octop_bot.expert_parallel", locale)
        try:
            raw = await self._infer(
                services,
                owner,
                thread,
                instruction,
                prompt,
                model,
                runner,
            )
            if material is not None:
                # Routing never sees file content. The reading pass cannot invoke a task tool.
                try:
                    decision = _Answer.model_validate_json(raw)
                except ValidationError:
                    decision = None
                if decision and decision.action == "answer":
                    data = {"request": body.text, "txt_material": material}
                    answer = await self._infer(
                        services,
                        owner,
                        thread,
                        tr("octop_bot.parallel_read_file", locale),
                        json.dumps(data, ensure_ascii=False),
                        model,
                        runner,
                    )
                    raw = json.dumps({"action": "answer", "text": answer.strip()})
        except (ControlError, OctopError):
            raise
        except Exception as exc:
            raise ControlError("model_unavailable") from exc

        def recheck() -> ThreadRow:
            current = self._authorize(services, owner, tid, chief)
            registry = self.sessions.registry
            if (
                registry.effective_managed_runner(registry.get_row(chief)) != runner
                or fingerprint(get_execution_engine(services.settings_repo).to_dict())
                != cfg["personal_request"]["dispatch_engine"]
            ):
                raise ControlError("stale")
            return current

        current = await asyncio.to_thread(recheck)
        if self._paused(owner, tid, chief) or self._closing:
            raise ControlError("blocked")
        result = await self._apply(
            services, owner, current, body, cfg, briefing, raw, draft[0] if draft else ""
        )
        result._material = material
        return result

    async def _apply(
        self,
        services: SharedServices,
        owner: int,
        thread: ThreadRow,
        body: ParallelRequest,
        cfg: dict[str, Any],
        briefing: dict[str, Any],
        raw: str,
        turn_id: str,
    ) -> ParallelReply:
        mid, locale = body.message_id, cfg["locale"]
        clarify = ParallelReply(
            kind="clarify", message_id=mid, text=tr("octop_bot.parallel_clarify", locale)
        )
        try:
            decision = _DECISION.validate_json(raw)
        except ValidationError:
            return clarify
        if isinstance(decision, _Answer):
            if decision.action == "answer":
                return ParallelReply(kind="answer", message_id=mid, text=decision.text)
            clarify.text = decision.text
            links = self.sessions.registry.personal_tasks
            if decision.action == "choose" and links and not self._read_only(thread, body):
                clarify.receipt = await asyncio.to_thread(
                    task_choices, links, owner, thread.thread_id, cfg["personal_request"]
                )
                if clarify.receipt:
                    clarify.tool = "octop_bot_progress"
                    clarify.text = tr("octop_bot.task_choice_notice", locale)
            return clarify
        if body.attachment and decision.action not in ("delegate", "reopen"):
            clarify.text = tr("octop_bot.parallel_file_unsupported", locale)
            return clarify
        if isinstance(decision, _Steer):
            if self._read_only(thread, body) or not await guide_draft(
                self.sessions, owner, body, turn_id
            ):
                return ParallelReply(
                    kind="clarify", message_id=mid, text=tr("octop_bot.revision_missed", locale)
                )
            return ParallelReply(
                kind="steered", message_id=mid, text=tr("octop_bot.revision_received", locale)
            )
        if (
            not briefing["can_dispatch"]
            or self._read_only(thread, body)
            or declines_dispatch(body.text, creating=decision.action not in ("append", "reply"))
        ):
            return clarify
        args: dict[str, Any] = {"refs": decision.refs}
        if isinstance(decision, (_Delegate, _Multi)):
            ids = (
                [decision.assistant] if isinstance(decision, _Delegate) else decision.assistant_ids
            )
            if not set(ids).issubset(cfg["personal_request"]["assistant_ids"]):
                return clarify
            tool = "octop_bot_delegate"
            if isinstance(decision, _Delegate):
                args["assistant"] = decision.assistant
            elif decision.action == "batch":
                if len(decision.assignments) != len(ids):
                    return clarify
                # The existing tool verifies the exact slices and restores shared constraints.
                args.update(assistant_ids=ids, assignments=decision.assignments)
            elif not decision.assignments:
                args.update(assistant_ids=ids, collaboration="team")
            else:
                return clarify
        else:
            item = next((t for t in briefing["tasks"] if t["task_id"] == decision.task_id), None)
            if not item or decision.action not in item["actions"]:
                return clarify
            self._followups[owner, thread.thread_id, body.command_id] = decision.task_id
            args["task_id"] = decision.task_id
            if decision.action == "reply":
                if not decision.question_id or item.get("question_id") != decision.question_id:
                    return clarify
                tool = "octop_bot_reply_task"
                args["question_id"] = decision.question_id
            else:
                if decision.question_id:
                    return clarify
                tool = "octop_bot_tell_task"
                args["mode"] = decision.action

        def authorize() -> None:
            self._authorize(services, owner, thread.thread_id, thread.agent_id)

        tools = personal_tools(self.sessions.registry, services, owner, authorize, lambda: cfg)
        receipt = await next(t for t in tools if t.name == tool).ainvoke(args)
        key: Literal["accepted", "proposal"]
        if receipt.get("type") == "dispatch_proposal":
            key = "proposal"
            text = tr("octop_bot.parallel_proposal", locale)
        elif receipt.get("started") and not receipt.get("accepted"):
            # A later item can lose its permission after an earlier one was accepted.
            key = "accepted"
            text = tr("octop_bot.parallel_partial", locale, count=receipt["started"])
        elif receipt.get("accepted") is True:
            key = "accepted"
            text = tr("octop_bot.parallel_accepted", locale)
            if decision.action == "batch":
                text = tr("octop_bot.parallel_batch", locale, count=receipt["count"])
        else:
            return clarify
        return ParallelReply(
            kind=key,
            message_id=mid,
            tool=tool,
            receipt=receipt,
            text=text,
        )

    async def _write(
        self,
        services: SharedServices,
        owner: int,
        thread: ThreadRow,
        body: ParallelRequest,
        result: ParallelReply,
    ) -> None:
        tid, chief = thread.thread_id, thread.agent_id
        reply_id = body.message_id + "-reply"

        def authorize() -> None:
            self._authorize(services, owner, tid, chief)

        try:
            while True:
                await self.sessions.gateway.ws_hub.wait_for_turn_idle(tid)
                if not self._paused(owner, tid, chief):
                    break
                # Pending approvals can resume over SSE without a new socket event.
                await asyncio.sleep(1)
            await self.sessions.registry.append_background_message(
                chief,
                tid,
                reply_id,
                result.text,
                authorize,
                exchange=history_exchange(owner, body, result),
            )
            await self.sessions.gateway.notify_dashboard_push(
                thread, chief, result.text, message_id=reply_id
            )
        except Exception:
            logger.warning("Could not persist or notify parallel reply %s", reply_id, exc_info=True)
