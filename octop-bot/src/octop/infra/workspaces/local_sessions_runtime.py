"""Track live external turns on the application event loop and provision local sessions."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

from octop.infra.agents.manager import AgentCreateSpec, AgentManager
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.gateway import Gateway
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.local_sessions_acp import prompt_antigravity
from octop.infra.workspaces.local_sessions_cli import prompt_cli
from octop.infra.workspaces.local_sessions_discovery import (
    discover_sessions,
    require_provider_access,
)
from octop.infra.workspaces.local_sessions_types import (
    PROVIDER_LABELS,
    CreateLocalSessionRequest,
    LocalSessionSummary,
    LocalSessionTurnAccepted,
    SendLocalSessionRequest,
)
from octop.infra.workspaces.local_sessions_workspaces import (
    allowed_root,
    creation_workspace,
    workspace_agents,
)
from octop.infra.workspaces.sessions import cancel_workspace_session_turn

Event = dict[str, str | bool]
_IDENTITY_WAIT_SECONDS = 4.0


@dataclass
class Turn:
    session: LocalSessionSummary
    turn_id: str = field(default_factory=new_ulid)
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    subscribers: set[asyncio.Queue[Event]] = field(default_factory=set)
    task: asyncio.Task[None] | None = None
    draft: str = ""
    thought: str = ""
    tool: str = ""
    terminal: Event | None = None
    error: Exception | None = None

    def publish(self, event: Event) -> None:
        for queue in self.subscribers:
            queue.put_nowait(event)

    def emit(self, kind: str, value: str) -> None:
        if not value or kind not in {"delta", "thinking", "tool"}:
            return
        if kind == "delta":
            self.draft += value
        elif kind == "thinking":
            self.thought += value
        else:
            self.tool = value
        self.publish({"type": kind, "summary" if kind == "tool" else "text": value})

    def snapshot(self) -> LocalSessionSummary:
        active = self.terminal is None
        return self.session.model_copy(
            update={
                "is_turn_active": active,
                "status": "running" if active else "idle",
                "can_cancel": active,
                "live_draft_preview": self.draft[-200:] if active else "",
                "preview": self.draft[-200:] or self.session.preview,
            }
        )


class LocalSessionRuntime:
    def __init__(self) -> None:
        self.turns: dict[str, Turn] = {}
        self.aliases: dict[str, str] = {}

    def canonical(self, key: str) -> str:
        return self.aliases.get(key, key)

    def is_active(self, session_key: str) -> bool:
        turn = self.turns.get(self.canonical(session_key))
        return turn is not None and turn.terminal is None

    def live_preview(self, session_key: str) -> str:
        snapshot = self.active_snapshot(session_key)
        return snapshot.live_draft_preview if snapshot else ""

    def active_snapshot(self, session_key: str) -> LocalSessionSummary | None:
        turn = self.turns.get(self.canonical(session_key))
        return turn.snapshot() if turn and turn.terminal is None else None

    def snapshots(self) -> list[LocalSessionSummary]:
        return [turn.snapshot() for turn in self.turns.values()]

    async def start(
        self,
        session: LocalSessionSummary,
        prompt: str,
        model: str | None,
        effort: str | None,
        *,
        resume: bool,
    ) -> LocalSessionTurnAccepted:
        if self.is_active(session.session_key):
            raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)
        if not prompt.strip() or (resume and session.native_id.startswith("pending-")):
            raise OctopError.localized(ErrorCode.SLASH_BAD_ARGS)
        original = session.session_key
        turn = Turn(
            session.model_copy(
                update={
                    "updated_at": int(time.time()),
                    "model": model or session.model,
                    "effort": effort or session.effort,
                }
            )
        )
        self.turns[original] = turn

        def identify(native_id: str) -> None:
            if not native_id or (resume and native_id != session.native_id):
                raise ValueError("Invalid session ID returned by CLI")
            key = f"{session.provider}:{native_id}"
            if key != turn.session.session_key:
                if self.is_active(key):
                    raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)
                self.turns.pop(turn.session.session_key)
                self.aliases[original] = key
                self.turns[key] = turn
                turn.session.native_id, turn.session.session_key = native_id, key
            turn.ready.set()

        async def execute() -> None:
            terminal: Event = {"type": "done"}
            try:
                native_id = session.native_id if resume else None
                if session.provider == "antigravity":
                    await prompt_antigravity(
                        session.cwd, native_id, prompt, model, effort, identify, turn.emit
                    )
                else:
                    await prompt_cli(
                        session.provider,
                        session.cwd,
                        native_id,
                        prompt,
                        model,
                        effort,
                        identify,
                        turn.emit,
                    )
                if not resume and not turn.ready.is_set():
                    raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE)
            except asyncio.CancelledError:
                terminal["cancelled"] = True
            except Exception as exc:
                turn.error = exc
                terminal = {"type": "error", "message": str(exc)[:1000]}
            finally:
                terminal["session_key"] = turn.session.session_key
                turn.terminal = terminal
                turn.session.updated_at = int(time.time())
                turn.publish(terminal)
                turn.ready.set()
                finished = [k for k, t in self.turns.items() if t.terminal]
                for key in finished[:-64]:
                    del self.turns[key]
                    self.aliases = {a: k for a, k in self.aliases.items() if k != key}

        turn.task = asyncio.create_task(execute())
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(turn.ready.wait(), _IDENTITY_WAIT_SECONDS)
        if turn.error:
            if not resume and self.turns.get(turn.session.session_key) is turn:
                del self.turns[turn.session.session_key]
                self.aliases.pop(original, None)
            if isinstance(turn.error, OctopError):
                raise turn.error
            raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE) from turn.error
        return LocalSessionTurnAccepted(
            session_key=turn.session.session_key, turn_id=turn.turn_id, session=turn.snapshot()
        )

    async def cancel(self, key: str) -> None:
        turn = self.turns.get(self.canonical(key))
        if turn and turn.task and not turn.task.done() and not turn.task.cancelling():
            turn.task.cancel()
        if turn and turn.task:
            await asyncio.shield(turn.task)

    async def events(self, key: str) -> AsyncIterator[Event]:
        turn = self.turns.get(self.canonical(key))
        if not turn:
            yield {"type": "done", "session_key": key}
            return
        queue: asyncio.Queue[Event] = asyncio.Queue()
        turn.subscribers.add(queue)
        replay: list[Event] = []
        for kind, value in (("thinking", turn.thought), ("tool", turn.tool), ("delta", turn.draft)):
            if value:
                replay.append({"type": kind, "summary" if kind == "tool" else "text": value})
        if turn.terminal:
            replay.append(turn.terminal)
        try:
            for event in replay:
                yield event
            if replay and replay[-1]["type"] in ("done", "error"):
                return
            while True:
                event = await queue.get()
                yield event
                if event["type"] in ("done", "error"):
                    return
        finally:
            turn.subscribers.discard(queue)


async def create_local_session(
    services: SharedServices,
    manager: AgentManager,
    gateway: Gateway,
    runtime: LocalSessionRuntime,
    user: User,
    body: CreateLocalSessionRequest,
) -> LocalSessionTurnAccepted:
    require_provider_access(body.provider, user)
    space = await asyncio.to_thread(
        creation_workspace, services, user, body.workspace_id, body.workspace_path
    )
    group = space.group
    if body.provider == "oteam":

        def find_agent() -> str | None:
            agents = workspace_agents(services, user, allowed_root(services, user))
            candidates = [row for row, cwd in agents if cwd == space.root]
            return next(
                (row.agent_id for row in candidates if row.user_id == user.id),
                candidates[0].agent_id if candidates else None,
            )

        agent_id = await asyncio.to_thread(find_agent)
        if agent_id is None:
            try:
                row = await manager.create(
                    AgentCreateSpec(
                        name=f"{group.workspace_name} 执行助手",
                        user_id=user.id,
                        config={"workspace_dir": str(space.root)},
                    )
                )
                agent_id = row.agent_id
            except OctopError as exc:
                if exc.code != ErrorCode.AGENT_NAME_TAKEN:
                    raise
                # A concurrent create may already have provisioned this workspace.
                agent_id = await asyncio.to_thread(find_agent)
                if agent_id is None:
                    raise
        thread_id = "thr_" + new_ulid()
        await asyncio.to_thread(
            services.thread_repo.insert,
            agent_id=agent_id,
            thread_id=thread_id,
            user_id=user.id,
            channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
            session_key=ThreadRegistry.dashboard_key(agent_id=agent_id, user_id=user.id),
            title=body.prompt.strip()[:80] or None,
            last_active=0,
        )
        key = f"oteam:{agent_id}:{thread_id}"
        index = await discover_sessions(services, manager, gateway.ws_hub, user, [], key)
        return LocalSessionTurnAccepted(session_key=key, turn_id="", session=index.get(key))

    pending = "pending-" + new_ulid()
    session = LocalSessionSummary(
        session_key=f"{body.provider}:{pending}",
        provider=body.provider,
        provider_label=PROVIDER_LABELS[body.provider],
        native_id=pending,
        cwd=space.root.as_posix(),
        workspace_id=group.workspace_id,
        workspace_name=group.workspace_name,
        workspace_path=group.workspace_path,
        branch=group.branch,
        title=body.prompt.strip()[:80],
    )
    return await runtime.start(session, body.prompt, body.model, body.effort, resume=False)


async def send_local_session_message(
    runtime: LocalSessionRuntime,
    user: User,
    session: LocalSessionSummary,
    body: SendLocalSessionRequest,
) -> LocalSessionTurnAccepted:
    require_provider_access(session.provider, user)
    if session.provider == "oteam":
        raise OctopError.localized(
            ErrorCode.WORKSPACE_OP_UNSUPPORTED, details={"transport": "chat_websocket"}
        )
    return await runtime.start(session, body.prompt, body.model, body.effort, resume=True)


async def cancel_local_session_turn(
    services: SharedServices,
    manager: AgentManager,
    gateway: Gateway,
    runtime: LocalSessionRuntime,
    user: User,
    session: LocalSessionSummary,
) -> LocalSessionSummary:
    require_provider_access(session.provider, user)
    if session.provider == "oteam":
        assert session.agent_id is not None
        row = await asyncio.to_thread(services.agent_repo.get, session.agent_id)
        if not row or (not user.is_admin and row.user_id != user.id):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        await cancel_workspace_session_turn(
            services, manager, gateway, row, user, session.thread_id
        )
        index = await discover_sessions(
            services, manager, gateway.ws_hub, user, [], session.session_key
        )
        return index.get(session.session_key)
    await runtime.cancel(session.session_key)
    return session.model_copy(
        update={
            "is_turn_active": False,
            "can_cancel": False,
            "status": "idle",
            "live_draft_preview": "",
        }
    )
