"""Workspace session hub API."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from octop.api.deps import get_server, require_any_permission
from octop.infra.db.services import SharedServices
from octop.infra.server import AppRuntime, OctopServer
from octop.infra.users.identity import User
from octop.infra.workspaces.local_sessions_discovery import (
    SessionIndex,
    discover_sessions,
    session_detail,
)
from octop.infra.workspaces.local_sessions_runtime import (
    LocalSessionRuntime,
    cancel_local_session_turn,
    create_local_session,
    send_local_session_message,
)
from octop.infra.workspaces.local_sessions_titles import (
    cached_session_title,
    compact_overview_titles,
)
from octop.infra.workspaces.local_sessions_types import (
    CancelLocalSessionRequest,
    CreateLocalSessionRequest,
    LocalSessionDetail,
    LocalSessionsOverview,
    LocalSessionSummary,
    LocalSessionTurnAccepted,
    SendLocalSessionRequest,
)

router = APIRouter(tags=["workspace"])
_WORKSPACE_PERM = require_any_permission("octop_bot", "chat", "octop_bot_myai")
_runtime = LocalSessionRuntime()
_SSE: dict[int | str, dict[str, Any]] = {
    200: {"content": {"text/event-stream": {"schema": {"type": "string"}}}}
}


def _services(server: OctopServer) -> tuple[SharedServices, AppRuntime]:
    assert server.services is not None and server.app_runtime is not None
    return server.services, server.app_runtime


async def _index(server: OctopServer, user: User, key: str | None = None) -> SessionIndex:
    services, app = _services(server)
    return await discover_sessions(
        services,
        app.agent_registry,
        app.gateway.ws_hub,
        user,
        _runtime.snapshots() if user.is_admin else [],
        key,
    )


def _sse(frames: AsyncIterator[str]) -> StreamingResponse:
    return StreamingResponse(
        frames,
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _apply_status_filter(
    data: LocalSessionsOverview, status: Literal["all", "running"]
) -> LocalSessionsOverview:
    if status != "running":
        return data
    workspaces = [
        group.model_copy(
            update={
                "sessions": [s for s in group.sessions if s.status == "running"],
            }
        )
        for group in data.workspaces
    ]
    return data.model_copy(
        update={
            "recent": [s for s in data.recent if s.status == "running"],
            "workspaces": [g for g in workspaces if g.sessions],
        }
    )


@router.get(
    "", summary="List local sessions and workspace engines", response_model=LocalSessionsOverview
)
async def overview(
    status: Literal["all", "running"] = "all",
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionsOverview:
    services, app = _services(server)
    index = await _index(server, user)
    data = _apply_status_filter(index.overview(), status)
    return await compact_overview_titles(services, app.agent_registry, user, index, data)


@router.get(
    "/stream",
    summary="Stream workspace session overview changes",
    response_class=StreamingResponse,
    response_model=None,
    responses=_SSE,
)
async def stream(
    request: Request,
    status: Literal["all", "running"] = "all",
    skip_initial: bool = False,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> StreamingResponse:
    initial_model = None if skip_initial else await overview(status, user, server)
    initial = initial_model.model_dump_json() if initial_model is not None else ""
    running_now = initial_model.running_sessions if initial_model is not None else 0

    async def frames() -> AsyncIterator[str]:
        previous = initial
        running = running_now
        if initial:
            yield f"event: snapshot\ndata: {previous}\n\n"
        ticks = 0
        while True:
            await asyncio.sleep(1.5 if running > 0 else 4.0)
            if await request.is_disconnected():
                return
            current_model = await overview(status, user, server)
            running = current_model.running_sessions
            current = current_model.model_dump_json()
            ticks += 1
            if current != previous:
                previous = current
                ticks = 0
                yield f"event: snapshot\ndata: {current}\n\n"
            elif ticks >= (10 if running > 0 else 4):
                ticks = 0
                yield ": keepalive\n\n"

    return _sse(frames())


@router.get("/detail", summary="Read a local session transcript", response_model=LocalSessionDetail)
async def detail(
    session_key: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionDetail:
    key = _runtime.canonical(session_key)
    index = await _index(server, user, key)
    services, _ = _services(server)
    result = await session_detail(services, index, key)
    result.session = await cached_session_title(services, user, result.session)
    return result


@router.post(
    "/create", summary="Create a local workspace session", response_model=LocalSessionTurnAccepted
)
async def create(
    body: CreateLocalSessionRequest,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionTurnAccepted:
    services, app = _services(server)
    return await create_local_session(
        services, app.agent_registry, app.gateway, _runtime, user, body
    )


@router.post(
    "/send",
    summary="Resume a local session with a new prompt",
    response_model=LocalSessionTurnAccepted,
)
async def send(
    body: SendLocalSessionRequest,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionTurnAccepted:
    key = _runtime.canonical(body.session_key)
    session = (await _index(server, user, key)).get(key)
    return await send_local_session_message(_runtime, user, session, body)


@router.get(
    "/turn-stream",
    summary="Replay and stream the current local session turn",
    response_class=StreamingResponse,
    response_model=None,
    responses=_SSE,
)
async def turn_stream(
    session_key: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> StreamingResponse:
    key = _runtime.canonical(session_key)
    (await _index(server, user, key)).get(key)

    async def frames() -> AsyncIterator[str]:
        async for event in _runtime.events(key):
            yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"

    return _sse(frames())


@router.post(
    "/cancel", summary="Cancel an active local session turn", response_model=LocalSessionSummary
)
async def cancel(
    body: CancelLocalSessionRequest,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionSummary:
    services, app = _services(server)
    key = _runtime.canonical(body.session_key)
    session = (await _index(server, user, key)).get(key)
    return await cancel_local_session_turn(
        services, app.agent_registry, app.gateway, _runtime, user, session
    )
