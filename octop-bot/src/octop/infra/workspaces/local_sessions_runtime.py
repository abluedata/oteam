"""Track live external turns on the application event loop and provision local sessions."""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
from collections.abc import AsyncIterator, Callable, Collection
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from octop.infra.agents.manager import AgentCreateSpec, AgentManager
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.gateway import Gateway
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.local_sessions_acp import prompt_antigravity
from octop.infra.workspaces.local_sessions_chain import (
    SessionChain,
    as_external_provider,
    collect_chain_member_messages,
    format_handoff_prompt,
    is_external_provider,
    load_chain_for_key,
    prepare_chain_switch,
    save_chain,
)
from octop.infra.workspaces.local_sessions_cli import prompt_cli
from octop.infra.workspaces.local_sessions_discovery import (
    SessionIndex,
    discover_sessions,
    require_provider_access,
)
from octop.infra.workspaces.local_sessions_images import LocalSessionImage
from octop.infra.workspaces.local_sessions_types import (
    PROVIDER_LABELS,
    CreateLocalSessionRequest,
    LocalSessionActivity,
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

Event = dict[str, Any]
# Keep immediate CLI launch errors on the POST. A slower launch can be
# followed and cancelled over the existing pending-key stream.
_IDENTITY_WAIT_SECONDS = 0.5


@dataclass
class Turn:
    session: LocalSessionSummary
    turn_id: str = field(default_factory=new_ulid)
    started_at: int = field(default_factory=lambda: int(time.time()))
    prompt: str = ""
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    subscribers: set[asyncio.Queue[Event]] = field(default_factory=set)
    task: asyncio.Task[None] | None = None
    draft: str = ""
    thought: str = ""
    tool: str = ""
    activities: list[LocalSessionActivity] = field(default_factory=list)
    terminal: Event | None = None
    error: Exception | None = None

    def publish(self, event: Event) -> None:
        for queue in self.subscribers:
            queue.put_nowait(event)

    def emit(self, kind: str, value: str) -> None:
        if not value or kind not in {"delta", "thinking", "tool", "activity"}:
            return
        self.ready.set()
        if kind == "activity":
            activity = LocalSessionActivity.model_validate(json.loads(value))
            existing = next((a for a in self.activities if a.id == activity.id), None)
            if existing is not None:
                # Result-only updates must preserve the original command and file metadata.
                for key in ("title", "input", "output", "files", "additions", "deletions"):
                    val = getattr(activity, key)
                    if val and not (key == "title" and val == "tool_result"):
                        setattr(existing, key, val)
                existing.status = activity.status
                activity = existing
            else:
                self.activities.append(activity)
            self.tool = activity.title
            self.publish({"type": "activity", "activity": activity.model_dump()})
            return
        if kind == "delta":
            self.draft += value
        elif kind == "thinking":
            self.thought += value
        else:
            self.tool = value
        activity_kind: Literal["text", "thinking", "tool"] = (
            "text" if kind == "delta" else "thinking" if kind == "thinking" else "tool"
        )
        if (
            activity_kind != "tool"
            and self.activities
            and self.activities[-1].kind == activity_kind
        ):
            self.activities[-1].text += value
        else:
            self.activities.append(
                LocalSessionActivity(
                    id=f"{self.turn_id}-{len(self.activities)}",
                    kind=activity_kind,
                    text=value if activity_kind != "tool" else "",
                    title=value if kind == "tool" else "",
                )
            )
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
        workspace_authorized: bool = False,
        images: list[LocalSessionImage] | None = None,
        transport_prompt: str | None = None,
        resume_native_id: str | None = None,
        session_file: Path | None = None,
        keep_session_key: bool = False,
        on_identified: Callable[[str], None] | None = None,
    ) -> LocalSessionTurnAccepted:
        if self.is_active(session.session_key):
            raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)
        target_native = resume_native_id if resume_native_id is not None else session.native_id
        if (not prompt.strip() and not images) or (resume and target_native.startswith("pending-")):
            raise OctopError.localized(ErrorCode.SLASH_BAD_ARGS)
        original = session.session_key
        effective_prompt = transport_prompt if transport_prompt is not None else prompt
        turn = Turn(
            session.model_copy(
                update={
                    "updated_at": int(time.time()),
                    "model": model or session.model,
                    "effort": effort or session.effort,
                }
            )
        )
        turn.prompt = prompt
        self.turns[original] = turn
        identified = False
        persist_task: asyncio.Task[None] | None = None

        def identify(native_id: str) -> None:
            nonlocal identified, persist_task
            if not native_id or (resume and native_id != target_native):
                raise ValueError("Invalid session ID returned by CLI")
            identified = True
            key = f"{session.provider}:{native_id}"
            if keep_session_key:
                turn.session.native_id = native_id
                if key != original:
                    self.aliases[key] = original
            elif key != turn.session.session_key:
                if self.is_active(key):
                    raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)
                self.turns.pop(turn.session.session_key)
                self.aliases[original] = key
                self.turns[key] = turn
                turn.session.native_id, turn.session.session_key = native_id, key
            if on_identified is not None and persist_task is None:
                persist_task = asyncio.create_task(asyncio.to_thread(on_identified, native_id))
            turn.ready.set()

        async def execute() -> None:
            terminal: Event = {"type": "done"}
            try:
                native_id = target_native if resume else None
                if session.provider == "antigravity":
                    await prompt_antigravity(
                        session.cwd,
                        native_id,
                        effective_prompt,
                        model,
                        effort,
                        identify,
                        turn.emit,
                        workspace_authorized=workspace_authorized,
                        **({"images": images} if images else {}),
                    )
                else:
                    cli_options: dict[str, Any] = {}
                    if images:
                        cli_options["images"] = images
                    if session_file is not None:
                        cli_options["session_file"] = session_file
                    await prompt_cli(
                        session.provider,
                        session.cwd,
                        native_id,
                        effective_prompt,
                        model,
                        effort,
                        identify,
                        turn.emit,
                        workspace_authorized=workspace_authorized,
                        **cli_options,
                    )
                if resume and not identified and on_identified is not None:
                    identify(target_native)
                if not resume and not identified:
                    raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE)
            except asyncio.CancelledError:
                terminal["cancelled"] = True
            except Exception as exc:
                turn.error = exc
                terminal = {"type": "error", "message": str(exc)[:1000]}
            finally:
                if persist_task is not None:
                    try:
                        try:
                            await asyncio.shield(persist_task)
                        except asyncio.CancelledError:
                            terminal["cancelled"] = True
                            await persist_task
                    except Exception as exc:
                        turn.error = exc
                        terminal = {"type": "error", "message": str(exc)[:1000]}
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
            if (
                not resume
                and not keep_session_key
                and self.turns.get(turn.session.session_key) is turn
            ):
                del self.turns[turn.session.session_key]
                self.aliases.pop(original, None)
            if isinstance(turn.error, OctopError):
                raise turn.error
            raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE) from turn.error
        if not resume and not keep_session_key and turn.session.session_key == original:
            turn.session.pending_session_key = original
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
        replay.append(
            {
                "type": "snapshot",
                "started_at": turn.started_at,
                "prompt": turn.prompt,
                "activities": [a.model_dump() for a in turn.activities],
            }
        )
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
    *,
    authorized_workspace_ids: Collection[str] = (),
) -> LocalSessionTurnAccepted:
    require_provider_access(body.provider, user)
    space = await asyncio.to_thread(
        creation_workspace, services, user, body.workspace_id, body.workspace_path
    )
    group = space.group
    if body.provider == "oteam":
        if body.images:
            raise OctopError.localized(
                ErrorCode.WORKSPACE_OP_UNSUPPORTED, details={"transport": "chat_websocket"}
            )

        # An external runner label in the catalog isn't a provider/model reference.
        model_ref = (body.model or "").strip()
        if "/" not in model_ref:
            model_ref = ""
        if model_ref:
            if not await asyncio.to_thread(manager.providers.is_model_ref_usable, model_ref):
                raise OctopError.localized(ErrorCode.SLASH_BAD_ARGS)
            if not await asyncio.to_thread(manager.model_ref_allowed_for_user, user.id, model_ref):
                raise OctopError.localized(ErrorCode.RESOURCE_NOT_ALLOWED)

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
        from octop.infra.gateway.personal_threads import uses_single_dashboard_thread

        thread_id = "thr_" + new_ulid()
        session_key = ThreadRegistry.dashboard_key(agent_id=agent_id, user_id=user.id)
        if await asyncio.to_thread(uses_single_dashboard_thread, services.db, agent_id, user.id):
            session_key = ThreadRegistry.make_key(
                agent_id=agent_id,
                channel_type="dashboard",
                channel_subject_id=str(user.id),
                channel_chat_type=f"workspace-{thread_id}",
            )
        await asyncio.to_thread(
            services.thread_repo.insert,
            agent_id=agent_id,
            thread_id=thread_id,
            user_id=user.id,
            channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
            session_key=session_key,
            title=body.prompt.strip()[:80] or None,
            last_active=0,
            model_ref=model_ref or None,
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
    return await runtime.start(
        session,
        body.prompt,
        body.model,
        body.effort,
        resume=False,
        workspace_authorized=group.workspace_id in authorized_workspace_ids,
        images=body.images,
    )


async def send_local_session_message(
    runtime: LocalSessionRuntime,
    user: User,
    session: LocalSessionSummary,
    body: SendLocalSessionRequest,
    *,
    workspace_authorized: bool = False,
    services: SharedServices | None = None,
    index: SessionIndex | None = None,
) -> LocalSessionTurnAccepted:
    target_provider = body.provider or session.provider
    require_provider_access(session.provider, user)
    require_provider_access(target_provider, user)
    if session.provider == "oteam" or target_provider == "oteam":
        raise OctopError.localized(
            ErrorCode.WORKSPACE_OP_UNSUPPORTED, details={"transport": "chat_websocket"}
        )
    if session.is_turn_active or runtime.is_active(session.session_key):
        raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)

    existing_chain = index.chains.get(session.session_key) if index is not None else None
    if existing_chain is None and services is not None:
        existing_chain = await asyncio.to_thread(load_chain_for_key, services, session.session_key)

    if existing_chain is None and target_provider == session.provider:
        return await runtime.start(
            session,
            body.prompt,
            body.model,
            body.effort,
            resume=True,
            session_file=index.files.get(session.session_key)
            if index and session.provider == "pi"
            else None,
            workspace_authorized=workspace_authorized,
            images=body.images,
        )

    assert services is not None and index is not None
    root_key = existing_chain.root_key if existing_chain is not None else session.session_key
    root_provider_str, _, root_native_id = root_key.partition(":")
    if not is_external_provider(root_provider_str):
        raise OctopError.localized(ErrorCode.WORKSPACE_OP_UNSUPPORTED)
    root_ext = as_external_provider(root_provider_str)
    target_ext = as_external_provider(target_provider)
    probe_chain = existing_chain or SessionChain(
        root_key=root_key,
        active_provider=root_ext,
        members={root_ext: root_native_id},
    )
    member_messages = await collect_chain_member_messages(
        index.files, index.raw_sessions, probe_chain, session.cwd, session.updated_at
    )
    next_chain, resume_native_id, unseen_turns = prepare_chain_switch(
        existing_chain,
        root_key=root_key,
        root_provider=root_ext,
        root_native_id=root_native_id,
        target_provider=target_ext,
        member_messages=member_messages,
        available_files=set(index.files),
        model=body.model,
        effort=body.effort,
    )
    transport_prompt = format_handoff_prompt(
        unseen_turns, body.prompt, is_resume=bool(resume_native_id)
    )
    same_provider = target_ext == session.provider
    target_session = session.model_copy(
        update={
            "session_key": root_key,
            "provider": target_ext,
            "provider_label": PROVIDER_LABELS[target_ext],
            "native_id": resume_native_id or "",
            "model": body.model
            or (session.model if same_provider else next_chain.models.get(target_ext, "")),
            "effort": body.effort
            or (session.effort if same_provider else next_chain.efforts.get(target_ext, "")),
        }
    )

    def persist_chain(native_id: str) -> None:
        committed = next_chain.model_copy(deep=True)
        committed.members[target_ext] = native_id
        save_chain(services, committed)

    return await runtime.start(
        target_session,
        body.prompt,
        body.model,
        body.effort,
        resume=bool(resume_native_id),
        resume_native_id=resume_native_id,
        session_file=index.files.get(f"pi:{resume_native_id}")
        if target_ext == "pi" and resume_native_id
        else None,
        transport_prompt=transport_prompt,
        keep_session_key=True,
        on_identified=persist_chain,
        workspace_authorized=workspace_authorized,
        images=body.images,
    )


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
