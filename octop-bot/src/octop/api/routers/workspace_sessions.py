"""Workspace execution session endpoints."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from octop.api.common.agent import assert_agent_owner
from octop.api.deps import get_server, require_any_permission
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.server import OctopServer
from octop.infra.users.identity import User
from octop.infra.workspaces.sessions import (
    SessionFilter,
    WorkspaceAgentSession,
    WorkspaceSessionsOverview,
    cancel_workspace_session_turn,
    change_workspace_session_state,
    list_workspace_sessions,
)

router = APIRouter(tags=["workspace"])
_WORKSPACE_PERM = require_any_permission("octop_bot", "chat", "octop_bot_myai")
_POLL_SECONDS = 1.0
_KEEPALIVE_SECONDS = 15.0


class CancelWorkspaceSessionRequest(BaseModel):
    thread_id: str | None = None


async def _overview(
    server: OctopServer, user: User, status: SessionFilter
) -> WorkspaceSessionsOverview:
    runtime = server.app_runtime
    services = server.services
    assert runtime is not None and services is not None
    return await list_workspace_sessions(
        services, runtime.agent_registry, runtime.gateway.ws_hub, user, status
    )


@router.get(
    "",
    summary="List local execution sessions by workspace",
    response_model=WorkspaceSessionsOverview,
)
async def get_workspace_sessions(
    status: SessionFilter = "all",
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> WorkspaceSessionsOverview:
    return await _overview(server, user, status)


@router.get(
    "/stream",
    summary="Stream live workspace execution session snapshots",
    response_class=StreamingResponse,
    response_model=None,
    responses={200: {"content": {"text/event-stream": {"schema": {"type": "string"}}}}},
)
async def stream_workspace_sessions(
    request: Request,
    status: SessionFilter = "all",
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> StreamingResponse:
    initial = (await _overview(server, user, status)).model_dump_json()

    async def frames() -> AsyncIterator[str]:
        loop = asyncio.get_running_loop()
        last_sent = loop.time()
        previous = initial
        yield f"event: snapshot\ndata: {initial}\n\n"
        try:
            while True:
                await asyncio.sleep(_POLL_SECONDS)
                if await request.is_disconnected():
                    return
                current = (await _overview(server, user, status)).model_dump_json()
                now = loop.time()
                if current != previous:
                    previous = current
                    last_sent = now
                    yield f"event: snapshot\ndata: {current}\n\n"
                elif now - last_sent >= _KEEPALIVE_SECONDS:
                    last_sent = now
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            return

    return StreamingResponse(
        frames(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _change_session(
    server: OctopServer,
    user: User,
    agent_id: str,
    operation: Literal["start", "stop", "cancel"],
    thread_id: str | None = None,
) -> WorkspaceAgentSession:
    runtime = server.app_runtime
    services = server.services
    assert runtime is not None and services is not None
    row = await asyncio.to_thread(services.agent_repo.get, agent_id)
    if row is None:
        raise OctopError.localized(ErrorCode.AGENT_NOT_FOUND)
    assert_agent_owner(row, user)
    if operation == "cancel":
        return await cancel_workspace_session_turn(
            services, runtime.agent_registry, runtime.gateway, row, user, thread_id
        )
    return await change_workspace_session_state(
        services,
        runtime.agent_registry,
        runtime.gateway.ws_hub,
        row,
        user,
        start=operation == "start",
    )


@router.post(
    "/{agent_id}/start",
    summary="Start a local execution agent",
    response_model=WorkspaceAgentSession,
)
async def start_workspace_session(
    agent_id: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> WorkspaceAgentSession:
    return await _change_session(server, user, agent_id, "start")


@router.post(
    "/{agent_id}/stop",
    summary="Stop a local execution agent",
    response_model=WorkspaceAgentSession,
)
async def stop_workspace_session(
    agent_id: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> WorkspaceAgentSession:
    return await _change_session(server, user, agent_id, "stop")


@router.post(
    "/{agent_id}/cancel",
    summary="Cancel the active turn of a local execution agent",
    response_model=WorkspaceAgentSession,
)
async def cancel_workspace_session(
    agent_id: str,
    body: CancelWorkspaceSessionRequest | None = None,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> WorkspaceAgentSession:
    return await _change_session(server, user, agent_id, "cancel", body.thread_id if body else None)
