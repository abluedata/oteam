"""One chat outcome across stream retries, steering and approval pauses."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from weakref import WeakValueDictionary

from langgraph.errors import GraphRecursionError

from octop.infra.agents.model_recovery import model_scope
from octop.infra.agents.providers.health import provider_status, transient_model_failure
from octop.infra.gateway.process.usage_record import UsageTracker, record_turn_usage
from octop.infra.utils.ulid import new_ulid


@dataclass
class ChatTurn:
    id: str
    agent_id: str
    thread_id: str
    user_id: int
    expected: str | None
    usage: UsageTracker = field(default_factory=UsageTracker)
    recovery: dict[str, Any] = field(default_factory=dict)
    result: dict[str, Any] = field(default_factory=dict)
    stopped: bool = False
    paused: bool = False
    finished: bool = False

    def __post_init__(self) -> None:
        self.result.update(
            id=self.id,
            started_at=time.time(),
            status="running",
            phase="started",
            resume_count=0,
            can_resume=False,
        )

    def bind(self, request: dict[str, Any]) -> None:
        # The private object is removed by AgentManager before request coercion.
        request["_octop_turn"] = self.recovery
        request["metadata"] = {**(request.get("metadata") or {}), "octop_turn_id": self.id}
        self.recovery["turn_id"] = self.id

    def bind_dashboard(
        self, request: dict[str, Any], meta: dict[str, Any], team_host: bool
    ) -> None:
        self.recovery["manual_allowed"] = (
            not team_host and not meta.get("_bridge_peer") and bool(meta.get("_turn_id"))
        )
        self.recovery["options"] = {
            k: meta[k]
            for k in (
                "mcp_servers",
                "skills",
                "knowledge_base_ids",
                "model",
                "reasoning_mode",
                "reasoning_effort",
            )
            if k in meta
        }
        # Revalidate private Bot scope on the normal API path. Never replay a
        # previous approval policy or overwrite the thread's current mode.
        if meta.get("octop_bot_browser"):
            self.recovery["options"]["bot_browser"] = True
        self.recovery["needs_vision"] = bool(meta.get("_needs_vision"))
        config = request.setdefault("configurable", {})
        if meta.get("_resume_of"):
            request["messages"] = []
            config.pop("personal_request", None)
            # Preserve the original private delegation key for idempotent 小 O tasks.
            if meta.get("octop_bot_browser") and self.recovery.get("personal_request"):
                config["personal_request"] = self.recovery["personal_request"]
        elif config.get("personal_request"):
            self.recovery["personal_request"] = config["personal_request"]
        self.bind(request)

    def observe_im(self, chunk: dict[str, Any]) -> None:
        if chunk.get("type") == "token":
            self.recovery["sent_partial"] = True
        elif chunk.get("type") == "state_update" and chunk.get("node") == "model":
            self.recovery.pop("sent_partial", None)
        elif chunk.get("type") == "turn.retrying":
            self.progress(chunk)

    def progress(self, chunk: dict[str, Any]) -> None:
        count = self.result["resume_count"]
        if chunk["phase"] == "resuming":
            count += 1
            self.recovery.update(count=count)
            self.recovery.pop("checkpoint", None)
        self.result.update(
            phase=chunk["phase"],
            resume_count=count,
            max_attempts=self.recovery.get("maximum"),
            interruption=self.recovery.get("interruption"),
            retry_after=chunk.get("delay", 0),
        )
        chunk.update(self.result, turn_id=self.id)

    def finish(self, error: Exception | None = None) -> None:
        self.finished = True
        self.result.update(phase="ended", status="done", ended_at=time.time())
        if self.stopped:
            self.result.update(status="aborted", reason="user_cancelled")
        elif isinstance(error, GraphRecursionError):
            self.result.update(
                status="limit_reached",
                reason="recursion_limit",
                recursion_limit=self.recovery.get("recursion_limit"),
            )
        elif error is not None:
            code = provider_status(error)
            self.result.update(
                status="failed",
                reason="provider_error"
                if code
                else "stream_chunk_timeout"
                if type(error).__name__ == "StreamChunkTimeoutError"
                else "connection_error"
                if transient_model_failure(error)
                else "execution_error",
                provider_status=code,
            )
        if (
            error
            and not self.stopped
            and self.recovery.get("manual_allowed")
            and self.recovery.get("checkpoint")
        ):
            self.result.update(
                can_resume=True,
                _checkpoint=self.recovery["checkpoint"],
                _owner=self.user_id,
                _scope=self.recovery.get("scope"),
                _options=self.recovery.get("options", {}),
                _needs_vision=self.recovery.get("needs_vision", False),
                _personal_request=self.recovery.get("personal_request"),
            )
        self.result["usage_state"] = (
            "unknown"
            if not self.usage.usage
            else "partial"
            if error or self.stopped or self.result["resume_count"]
            else "known"
        )

    def user_event(self, text: str | None, channel: str) -> dict[str, Any]:
        return {"type": "user", "turn_id": self.id, "content": text or "", "source": channel}

    def event(self) -> dict[str, Any]:
        return {
            "type": "turn",
            "turn_id": self.id,
            "result": {k: v for k, v in self.result.items() if not k.startswith("_")},
        }

    def encode(self) -> str:
        return json.dumps(self.result)


def resumable_result(row: Any, agent_id: str, user_id: int, expected: str) -> dict[str, Any] | None:
    if not expected or not row or row.agent_id != agent_id or row.user_id != user_id:
        return None
    previous: dict[str, Any] = json.loads(row.last_turn_json or "{}")
    if (
        previous.get("id") != expected
        or previous.get("_owner") != user_id
        or not previous.get("can_resume")
        or not previous.get("_checkpoint")
    ):
        return None
    return previous


class ResumeRejected(ValueError):
    """The previous turn is no longer resumable under the current scope."""


class ChatTurns:
    def __init__(
        self, threads: Any, usage_repo: Any, observe: Callable[..., Awaitable[None]]
    ) -> None:
        self.active: dict[str, ChatTurn] = {}
        self._locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self._thread_registry = threads
        self._usage_repo = usage_repo
        self._observe = observe

    async def abort(self, turn: ChatTurn) -> None:
        if not turn.finished:
            turn.stopped = True
            await self.finish(turn.thread_id, turn.id)

    async def begin(
        self,
        agent_id: str,
        thread_id: str,
        user_id: int,
        *,
        turn_id: str = "",
        resume: str = "",
        request: dict[str, Any] | None = None,
    ) -> ChatTurn:
        async with self._locks.setdefault(thread_id, asyncio.Lock()):
            active = self.active.get(thread_id)
            if active is not None:
                if resume:
                    raise ResumeRejected
                if (
                    active.id == turn_id
                    and active.agent_id == agent_id
                    and active.user_id == user_id
                ):
                    return active
                if not active.paused:
                    raise ValueError("Thread is already processing a turn")
                # A fresh user message has expired the old approval.
                active.stopped = True
                await self._finish(active, None, False)
            return await self._begin(agent_id, thread_id, user_id, turn_id, resume, request)

    async def _begin(
        self,
        agent_id: str,
        thread_id: str,
        user_id: int,
        turn_id: str,
        resume: str,
        request: dict[str, Any] | None,
    ) -> ChatTurn:
        row = (
            await asyncio.to_thread(self._thread_registry.get_thread, thread_id)
            if hasattr(self._thread_registry, "get_thread")
            else None
        )
        expected = getattr(row, "last_turn_json", None)
        turn = ChatTurn(
            turn_id or new_ulid(),
            agent_id,
            thread_id,
            user_id,
            expected if isinstance(expected, str) else None,
        )
        if resume:
            previous = resumable_result(row, agent_id, user_id, resume)
            if not previous or request is None or model_scope(request) != previous.get("_scope"):
                raise ResumeRejected
            private = previous.get("_personal_request")
            if (
                private
                and private.get("version") == 2
                and (private.get("owner_id"), private.get("chief_id"), private.get("thread_id"))
                != (user_id, agent_id, thread_id)
            ):
                raise ResumeRejected
            turn.recovery.update(
                resume_checkpoint=previous["_checkpoint"],
                resume_scope=previous.get("_scope"),
                personal_request=private,
            )
            turn.usage.explicit_only = True
            turn.result["resume_of_turn_id"] = resume
        self.active[thread_id] = turn
        try:
            await self.progress(turn, emit=bool(resume))
        except BaseException:
            if self.active.get(thread_id) is turn:
                self.active.pop(thread_id, None)
            raise
        return turn

    async def progress(self, turn: ChatTurn, *, emit: bool = True) -> None:
        save = getattr(self._thread_registry, "save_turn", None)
        if callable(save):
            data = turn.encode()
            if await asyncio.to_thread(save, turn.thread_id, turn.id, data, turn.expected) is False:
                if "resume_of_turn_id" in turn.result:
                    raise ResumeRejected
                raise ValueError("Thread changed while processing turn")
            turn.expected = data
        if not emit:
            return
        await self._observe(agent_id=turn.agent_id, thread_id=turn.thread_id, chunk=turn.event())

    async def mark_turn_stopped(self, thread_id: str) -> None:
        turn = self.active.get(thread_id)
        if turn:
            turn.stopped = True
            turn.recovery["stopped"] = True
            # A parked approval has no running stream left to finalize it.
            if turn.paused:
                await self.finish(thread_id, turn.id)

    async def finish(
        self, thread_id: str, turn_id: str, error: Exception | None = None, *, paused: bool = False
    ) -> dict[str, Any] | None:
        async with self._locks.setdefault(thread_id, asyncio.Lock()):
            turn = self.active.get(thread_id)
            if not turn or turn.id != turn_id or turn.finished:
                return None
            return await self._finish(turn, error, paused)

    async def _finish(
        self, turn: ChatTurn, error: Exception | None, paused: bool
    ) -> dict[str, Any] | None:
        thread_id = turn.thread_id
        if paused and error is None and not turn.stopped:
            turn.paused = True
            turn.result["phase"] = "waiting_approval"
            await self.progress(turn)
        else:
            turn.finish(error)
            self.active.pop(thread_id, None)
            if self._usage_repo is not None and turn.expected is not None:
                saved = await asyncio.to_thread(
                    record_turn_usage,
                    self._usage_repo,
                    agent_id=turn.agent_id,
                    thread_id=thread_id,
                    user_id=turn.user_id,
                    usage=turn.usage.usage or {},
                    outcome=turn.result,
                    expected_turn=turn.expected,
                )
                if saved is False:
                    return None  # Another writer already replaced this turn.
                if saved is None:
                    # The usage transaction rolled back. Keep the checkpoint if still current.
                    await self.progress(turn)
                else:
                    await self._observe(
                        agent_id=turn.agent_id, thread_id=thread_id, chunk=turn.event()
                    )
            else:
                await self.progress(turn)
                if self._usage_repo is not None and turn.usage.usage:
                    await asyncio.to_thread(
                        record_turn_usage,
                        self._usage_repo,
                        agent_id=turn.agent_id,
                        thread_id=thread_id,
                        user_id=turn.user_id,
                        usage=turn.usage.usage or {},
                    )
        return dict(turn.event()["result"])
