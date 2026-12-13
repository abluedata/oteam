"""Antigravity session listing, transcript replay and prompt transport."""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import time
from collections.abc import AsyncIterator, Callable
from typing import Any, Literal, cast

from acp import PROTOCOL_VERSION, Client, RequestError, spawn_agent_process, text_block
from acp.client.connection import ClientSideConnection
from acp.schema import DeniedOutcome, RequestPermissionResponse

from octop.infra.agents.settings.antigravity_launch import apply_antigravity_launch_env
from octop.infra.agents.settings.execution_engine_catalog import extract_session_catalog
from octop.infra.bot_groups.ai_team_domain.external_stage_policy import apply_stage_session_options
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.local_sessions_history import ExternalSession, timestamp
from octop.infra.workspaces.local_sessions_types import LocalSessionMessage

Emit = Callable[[str, str], None]
_list_cache: tuple[float, list[ExternalSession]] = (0, [])
_list_task: asyncio.Task[list[ExternalSession]] | None = None
_history: dict[tuple[str, int | None], list[LocalSessionMessage]] = {}


class SessionClient:
    def __init__(self, emit: Emit) -> None:
        self.emit = emit

    async def session_update(self, session_id: str, update: Any, **kwargs: Any) -> None:
        kind = getattr(update, "session_update", "")
        text = getattr(getattr(update, "content", None), "text", "")
        event = {
            "user_message_chunk": "user",
            "agent_message_chunk": "delta",
            "agent_thought_chunk": "thinking",
        }.get(kind)
        if event and text:
            self.emit(event, text)
        elif kind == "tool_call" and getattr(update, "title", ""):
            self.emit("tool", update.title)

    async def request_permission(self, **kwargs: Any) -> RequestPermissionResponse:
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))


@contextlib.asynccontextmanager
async def connection(
    client: SessionClient, cwd: str | None = None
) -> AsyncIterator[ClientSideConnection]:
    binary = await asyncio.to_thread(shutil.which, "agy")
    if not binary:
        raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE)
    async with spawn_agent_process(
        cast(Client, client),
        binary,
        "acp",
        cwd=cwd,
        env=apply_antigravity_launch_env(),
        transport_kwargs={"stderr": asyncio.subprocess.DEVNULL},
    ) as (conn, _process):
        await conn.initialize(protocol_version=PROTOCOL_VERSION)
        yield conn


async def _fetch_antigravity_sessions() -> list[ExternalSession]:
    global _list_cache
    result: list[ExternalSession] = []
    ok = False
    try:
        async with asyncio.timeout(20), connection(SessionClient(lambda *_: None)) as conn:
            cursor = None
            for _ in range(5):
                page = await conn.list_sessions(cursor=cursor)
                result.extend(
                    ExternalSession(
                        "antigravity",
                        item.session_id,
                        item.cwd,
                        item.title or "",
                        updated_at=timestamp(item.updated_at),
                    )
                    for item in page.sessions
                )
                cursor = page.next_cursor
                if not cursor:
                    break
            ok = True
    except Exception:
        result = list(_list_cache[1])
    _list_cache = (time.monotonic() + (180 if ok else 20), result)
    return result


def has_cached_antigravity_session(native_id: str) -> bool:
    return any(item.native_id == native_id for item in _list_cache[1])


async def list_antigravity_sessions(*, wait: bool = True) -> list[ExternalSession]:
    global _list_task
    if os.environ.get("OCTOP_DISABLE_EXTERNAL_ACP_PROBE") == "1":
        return []
    if time.monotonic() < _list_cache[0]:
        return _list_cache[1]
    if _list_task is None or _list_task.done():
        _list_task = asyncio.create_task(_fetch_antigravity_sessions())
    if wait:
        return await asyncio.shield(_list_task)
    return _list_cache[1]


async def antigravity_history(
    cwd: str, session_id: str, updated_at: int | None
) -> list[LocalSessionMessage]:
    key = (session_id, updated_at)
    if key in _history:
        return _history[key]
    messages: list[LocalSessionMessage] = []

    def collect(kind: str, text: str) -> None:
        role: Literal["user", "assistant"] = "user" if kind == "user" else "assistant"
        if not messages or messages[-1].role != role:
            messages.append(
                LocalSessionMessage(role=role, content="", message_id=str(len(messages)))
            )
        if kind == "thinking":
            messages[-1].thinking += text
        elif kind == "tool":
            messages[-1].tool_summary += text + "\n"
        else:
            messages[-1].content += text

    try:
        async with asyncio.timeout(8), connection(SessionClient(collect), cwd) as conn:
            loaded = await conn.load_session(cwd=cwd, session_id=session_id)
    except Exception as exc:
        raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE) from exc
    catalog = extract_session_catalog(loaded) if loaded is not None else {}
    loaded_model = str(catalog.get("default_model") or "")
    loaded_effort = str(catalog.get("default_thought_level") or "")
    if loaded_model or loaded_effort:
        for msg in messages:
            if msg.role == "assistant":
                if loaded_model and not msg.model:
                    msg.model = loaded_model
                if loaded_effort and not msg.effort:
                    msg.effort = loaded_effort
    if len(_history) >= 128:
        _history.pop(next(iter(_history)))
    _history[key] = messages
    return messages


async def prompt_antigravity(
    cwd: str,
    native_id: str | None,
    prompt: str,
    model: str | None,
    effort: str | None,
    identify: Callable[[str], None],
    emit: Emit,
) -> None:
    client = SessionClient(lambda *_: None)
    async with connection(client, cwd) as conn:
        if native_id:
            try:
                session = await conn.resume_session(cwd=cwd, session_id=native_id)
            except RequestError as exc:
                if exc.code != -32601:
                    raise
                loaded = await conn.load_session(cwd=cwd, session_id=native_id)
                options: Any = loaded
            else:
                options = session
        else:
            options = await conn.new_session(cwd=cwd)
            native_id = str(options.session_id)
        identify(native_id)
        detail = await apply_stage_session_options(
            conn,
            native_id,
            runner="antigravity",
            model=model or "",
            thought_level=effort or "",
            session=options,
            strict=True,
        )
        if detail:
            raise ValueError(detail)
        client.emit = emit
        try:
            await conn.prompt(session_id=native_id, prompt=[text_block(prompt)])
        except asyncio.CancelledError:
            with contextlib.suppress(Exception):
                async with asyncio.timeout(1):
                    await conn.cancel(session_id=native_id)
            raise
        finally:
            for key in list(_history):
                if key[0] == native_id:
                    del _history[key]
