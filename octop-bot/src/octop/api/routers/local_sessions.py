"""Workspace session hub API."""

from __future__ import annotations

import asyncio
import json
import mimetypes
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response, StreamingResponse

from octop.api.common.content_disposition import content_disposition
from octop.api.deps import get_server, require_any_permission
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.server import AppRuntime, OctopServer
from octop.infra.users.identity import User
from octop.infra.workspaces.explorer import read_workspace_file
from octop.infra.workspaces.local_sessions_acp import wait_antigravity_update
from octop.infra.workspaces.local_sessions_discovery import (
    SessionIndex,
    clear_engine_availability_cache,
    discover_sessions,
    engine_catalog,
    session_detail,
)
from octop.infra.workspaces.local_sessions_init import (
    init_key,
    load_init_state,
    save_init_state,
    select_created_session_workspace,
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
    LocalSessionInitOptions,
    LocalSessionInitProviderOption,
    LocalSessionInitState,
    LocalSessionInitWorkspaceOption,
    LocalSessionProvider,
    LocalSessionsOverview,
    LocalSessionSummary,
    LocalSessionTurnAccepted,
    SaveLocalSessionInitRequest,
    SendLocalSessionRequest,
)
from octop.infra.workspaces.local_sessions_workspaces import (
    allowed_root,
    register_selected_workspaces,
    safe_path,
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


@router.get(
    "", summary="List local sessions and workspace engines", response_model=LocalSessionsOverview
)
async def overview(
    status: Literal["all", "running"] = "all",
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
    refresh_engines: bool = False,
) -> LocalSessionsOverview:
    services, app = _services(server)
    if refresh_engines and user.is_admin:
        clear_engine_availability_cache()
    state = await asyncio.to_thread(load_init_state, services, user)
    if not state.initialized:
        return LocalSessionsOverview(
            initialized=False,
            selected_providers=[],
            selected_workspace_ids=[],
            recent=[],
            workspaces=[],
            engines=await asyncio.to_thread(engine_catalog, services, app.agent_registry, user),
            total_sessions=0,
            running_sessions=0,
        )
    index = await _index(server, user)
    if any(key.startswith("local-") for key in state.selected_workspace_ids):
        workspace_ids = await asyncio.to_thread(
            register_selected_workspaces,
            services,
            user,
            state.selected_workspace_ids,
            list(index.groups.values()),
            preserve_missing=True,
        )
        if workspace_ids != state.selected_workspace_ids:
            state = await asyncio.to_thread(
                save_init_state,
                services,
                user,
                providers=state.selected_providers,
                workspace_ids=workspace_ids,
                visible_only_ids=state.visible_only_ids,
            )
            index = await _index(server, user)
    data = index.overview(state, running_only=status == "running")
    return await compact_overview_titles(services, app.agent_registry, user, index, data)


@router.get(
    "/init-options",
    summary="Discover available workspaces and providers for session initialization",
    response_model=LocalSessionInitOptions,
)
async def init_options(
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionInitOptions:
    services, _ = _services(server)
    state = await asyncio.to_thread(load_init_state, services, user)
    raw = (await _index(server, user)).overview()
    provider_counts: dict[LocalSessionProvider, int] = {}
    workspaces: list[LocalSessionInitWorkspaceOption] = []
    for group in raw.workspaces:
        ws_providers: list[LocalSessionProvider] = []
        for s in group.sessions:
            provider_counts[s.provider] = provider_counts.get(s.provider, 0) + 1
            if s.provider not in ws_providers:
                ws_providers.append(s.provider)
        workspaces.append(
            LocalSessionInitWorkspaceOption(
                workspace_id=group.workspace_id,
                workspace_name=group.workspace_name,
                workspace_path=group.workspace_path,
                branch=group.branch,
                is_registered=group.is_registered,
                is_worktree=group.is_worktree,
                parent_workspace_id=group.parent_workspace_id,
                session_count=group.session_count,
                providers=ws_providers,
            )
        )
    providers = [
        LocalSessionInitProviderOption(
            provider=eng.provider,
            label=eng.label,
            available=eng.available,
            session_count=provider_counts.get(eng.provider, 0),
        )
        for eng in raw.engines
    ]
    return LocalSessionInitOptions(
        initialized=state.initialized,
        selected_providers=state.selected_providers,
        selected_workspace_ids=state.selected_workspace_ids,
        providers=providers,
        workspaces=workspaces,
    )


@router.post(
    "/init",
    summary="Save or reset workspace session initialization selection",
    response_model=LocalSessionInitState,
)
async def save_init(
    body: SaveLocalSessionInitRequest,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionInitState:
    services, _ = _services(server)
    if body.reset:
        await asyncio.to_thread(services.settings_repo.delete, init_key(user))
        return LocalSessionInitState(initialized=False)
    index = await _index(server, user)
    workspace_ids = await asyncio.to_thread(
        register_selected_workspaces,
        services,
        user,
        body.workspace_ids,
        list(index.groups.values()),
    )
    return await asyncio.to_thread(
        save_init_state,
        services,
        user,
        providers=body.providers,
        workspace_ids=workspace_ids,
    )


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
            await wait_antigravity_update(1.5 if running > 0 else 4.0)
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


@router.get("/image-support", summary="Check image transport support before sending attachments")
async def image_support(user: User = Depends(_WORKSPACE_PERM)) -> dict[str, bool]:
    return {"supported": True}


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


@router.get(
    "/media",
    summary="Read a workspace-relative image or media file referenced by a local session",
    response_class=Response,
)
async def media(
    session_key: str,
    path: str = Query(...),
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> Response:
    services, _ = _services(server)
    key = _runtime.canonical(session_key)
    session = (await _index(server, user, key)).get(key)
    raw_root = session.cwd or session.workspace_path
    if not raw_root:
        raise OctopError(ErrorCode.NOT_FOUND, "Session workspace path is empty")
    try:
        root = safe_path(raw_root, allowed_root(services, user))
    except ValueError as exc:
        raise OctopError(ErrorCode.FORBIDDEN, str(exc)) from exc
    if not root.is_dir():
        raise OctopError(ErrorCode.NOT_FOUND, "Session workspace directory does not exist")
    name, data, _rel, size, modified_ms = await asyncio.to_thread(
        read_workspace_file, root, path=path
    )
    media_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
    return Response(
        content=data,
        media_type=media_type,
        headers={
            "Content-Disposition": content_disposition(name, disposition="inline"),
            "X-File-Size": str(size),
            "X-File-Mtime": str(modified_ms),
            "Cache-Control": "no-store",
        },
    )


@router.post(
    "/create", summary="Create a local workspace session", response_model=LocalSessionTurnAccepted
)
async def create(
    body: CreateLocalSessionRequest,
    user: User = Depends(_WORKSPACE_PERM),
    server: OctopServer = Depends(get_server),
) -> LocalSessionTurnAccepted:
    services, app = _services(server)
    state = await asyncio.to_thread(load_init_state, services, user)
    accepted = await create_local_session(
        services,
        app.agent_registry,
        app.gateway,
        _runtime,
        user,
        body,
        authorized_workspace_ids=state.selected_workspace_ids,
    )
    await asyncio.to_thread(
        select_created_session_workspace, services, user, accepted.session.workspace_id
    )
    return accepted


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
    services, _ = _services(server)
    key = _runtime.canonical(body.session_key)
    index = await _index(server, user, key)
    session = index.get(key)
    state = await asyncio.to_thread(load_init_state, services, user)
    return await send_local_session_message(
        _runtime,
        user,
        session,
        body,
        workspace_authorized=session.workspace_id in state.selected_workspace_ids,
        services=services,
        index=index,
    )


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
    resolved = (await _index(server, user, key)).get(key).session_key

    async def frames() -> AsyncIterator[str]:
        async for event in _runtime.events(resolved):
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
