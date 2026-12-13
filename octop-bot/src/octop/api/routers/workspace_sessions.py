"""Workspace execution session endpoints."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends

from octop.api.common.agent import assert_agent_owner
from octop.api.deps import get_server, require_any_permission
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.server import OctopServer
from octop.infra.users.identity import User
from octop.infra.workspaces.sessions import (
    SessionFilter,
    WorkspaceAgentSession,
    WorkspaceSessionsOverview,
    change_workspace_session_state,
    list_workspace_sessions,
)

router = APIRouter(tags=["workspace"])
_WORKSPACE_PERM = require_any_permission("octop_bot", "chat", "octop_bot_myai")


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
    runtime = server.app_runtime
    services = server.services
    assert runtime is not None and services is not None
    return await list_workspace_sessions(
        services, runtime.agent_registry, runtime.gateway.ws_hub, user, status
    )


async def _change_session(
    server: OctopServer, user: User, agent_id: str, *, start: bool
) -> WorkspaceAgentSession:
    runtime = server.app_runtime
    services = server.services
    assert runtime is not None and services is not None
    row = await asyncio.to_thread(services.agent_repo.get, agent_id)
    if row is None:
        raise OctopError.localized(ErrorCode.AGENT_NOT_FOUND)
    assert_agent_owner(row, user)
    return await change_workspace_session_state(
        services, runtime.agent_registry, runtime.gateway.ws_hub, row, user, start=start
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
    return await _change_session(server, user, agent_id, start=True)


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
    return await _change_session(server, user, agent_id, start=False)
