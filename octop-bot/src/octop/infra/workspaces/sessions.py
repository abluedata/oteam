"""Local execution agents and their visible conversation summaries."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from dataclasses import dataclass
from hashlib import sha256
from heapq import nlargest
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from langchain_core.messages import messages_from_dict
from pydantic import BaseModel, Field

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.experts.default_agent import SETUP_DEFAULT_AGENT_ID
from octop.infra.agents.settings.profile import parse_config_json
from octop.infra.agents.workspace.dir import resolve_workspace_host_path
from octop.infra.backend.resolver import resolve_agent_backend_spec
from octop.infra.bot_groups.ai_team_domain.code_sources import list_code_sources
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.steer.types import preview_text
from octop.infra.gateway.threads import ThreadRegistry, thread_visible_to
from octop.infra.git import HostGitTarget, resolve_git_binary
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.host_dirs import assert_safe_host_path, host_path_text
from octop.infra.workspaces.explorer import DEFAULT_WORKSPACE_ID, resolve_workspace_root

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.db.repos.agents import AgentRow
    from octop.infra.db.repos.threads import ThreadRow
    from octop.infra.db.services import SharedServices
    from octop.infra.gateway.gateway import Gateway
    from octop.infra.gateway.ws.ws_hub import WebSocketHub
    from octop.infra.git.binary import GitBinary
    from octop.infra.users.identity import User

SessionFilter = Literal["all", "running"]
SessionStatus = Literal["running", "idle", "stopped"]


class WorkspaceSessionThread(BaseModel):
    thread_id: str
    title: str
    is_active: bool
    is_turn_active: bool
    updated_at: int | None


class WorkspaceAgentSession(BaseModel):
    agent_id: str
    name: str
    engine: str
    source: Literal["managed", "acp"]
    status: SessionStatus
    active_thread_id: str | None
    last_message_preview: str
    updated_at: int | None
    active_thread_title: str = ""
    is_turn_active: bool = False
    live_draft_preview: str = ""
    recent_threads: list[WorkspaceSessionThread] = Field(default_factory=list)


class WorkspaceSessionGroup(BaseModel):
    workspace_id: str
    workspace_name: str
    workspace_path: str
    branch: str | None
    running_count: int
    sessions: list[WorkspaceAgentSession]


class WorkspaceSessionsOverview(BaseModel):
    workspaces: list[WorkspaceSessionGroup]
    total_sessions: int
    running_sessions: int


@dataclass(frozen=True)
class _Workspace:
    id: str
    name: str
    root: Path
    display_path: str


def _is_personal_assistant(services: SharedServices, row: AgentRow) -> bool:
    return row.agent_id == SETUP_DEFAULT_AGENT_ID or (
        row.user_id is not None
        and services.settings_repo.get(chief_key(row.user_id)) == row.agent_id
    )


def _allowed_root(services: SharedServices, user: User) -> str | None:
    return effective_workspace_root_dir(
        services.user_policy_repo.get(user.id, POLICY_WORKSPACE_ROOT_DIR)
    )


def _local_workspace_path(
    services: SharedServices, row: AgentRow, allowed_root: str | None
) -> Path | None:
    if not row.enabled or row.agent_id.startswith("bridge:"):
        return None
    config = parse_config_json(row.config_json)
    try:
        backend = resolve_agent_backend_spec(
            config.get("backend"), repo=services.storage_backend_repo
        )
        if config.get("backend") is not None:
            primary = backend
            while isinstance(primary, dict) and primary.get("type") == "composite":
                primary = primary.get("default")
            if not isinstance(primary, dict) or primary.get("type") not in {
                "filesystem",
                "local_shell",
            }:
                return None
            config["backend"] = backend
        raw = config.get("workspace_dir")
        path = (
            resolve_workspace_host_path(raw, config)
            if isinstance(raw, str) and raw.strip()
            else services.paths.agent_workspace(row.agent_id)
        )
        return assert_safe_host_path(str(path), restrict_to_root=allowed_root)
    except (OSError, ValueError):
        return None


def _visible_workspaces(
    services: SharedServices, user: User, allowed_root: str | None
) -> list[_Workspace]:
    def resolve(workspace_id: str) -> Path:
        return resolve_workspace_root(
            services.db,
            user.id,
            workspace_id,
            is_admin=user.is_admin,
            octop_home=services.paths.root,
            allowed_root=allowed_root,
        )

    default = resolve(DEFAULT_WORKSPACE_ID)
    workspaces = [
        _Workspace(
            DEFAULT_WORKSPACE_ID,
            "Default Workspace",
            default,
            host_path_text(default) if user.is_admin else "",
        )
    ]
    for source in list_code_sources(services.db, user.id, is_admin=user.is_admin):
        kind = source["source_type"]
        if kind not in {"local_dir", "server_dir"}:
            continue
        workspace_id = str(source["source_id"])
        try:
            root = resolve(workspace_id)
        except OctopError as exc:
            if exc.code not in {ErrorCode.NOT_FOUND, ErrorCode.FORBIDDEN}:
                raise
            continue
        display_path = (
            str(source["location_display"])
            if kind == "server_dir" and not user.is_admin
            else host_path_text(root)
        )
        workspaces.append(_Workspace(workspace_id, str(source["name"]), root, display_path))
    return sorted(workspaces, key=lambda workspace: len(workspace.root.parts), reverse=True)


def _workspace_for_agent(
    workspaces: list[_Workspace], path: Path, row: AgentRow, user: User
) -> _Workspace | None:
    for workspace in workspaces:
        if path == workspace.root or (
            workspace.id != DEFAULT_WORKSPACE_ID and path.is_relative_to(workspace.root)
        ):
            return workspace
    # A shared agent can appear in a visible project, but sharing it does not
    # publish its unregistered private working directory.
    if row.user_id != user.id and not user.is_admin:
        return None
    workspace_id = sha256(os.fsencode(os.path.normcase(path))).hexdigest()
    display_path = host_path_text(path)
    return _Workspace(f"local-{workspace_id}", path.name or display_path, path, display_path)


def _last_message_preview(services: SharedServices, thread_id: str) -> str:
    messages_repo = services.thread_message_repo
    if messages_repo.projection_status(thread_id) != "ready":
        return ""
    # Skip tool traffic and non-text blocks when finding the last chat message.
    offset = 0
    while True:
        messages, has_more = messages_repo.page(thread_id, limit=20, offset=offset)
        for message in reversed(messages):
            if message.role not in {"human", "ai", "user", "assistant"}:
                continue
            try:
                text = messages_from_dict([json.loads(message.message_json)])[0].text
            except (KeyError, TypeError, ValueError):
                continue
            if text.strip():
                return preview_text(text)
        if not has_more:
            return ""
        offset += len(messages)


def _recent_threads(
    services: SharedServices, hub: WebSocketHub, agent_id: str, user: User
) -> list[tuple[ThreadRow, bool]]:
    # The repository orders pinned threads first. A live turn can be outside its default page.
    visible = services.thread_repo.list_visible(
        agent_id=agent_id, user_id=user.id, limit=sys.maxsize
    )
    return nlargest(
        8,
        ((thread, hub.is_turn_active(thread.thread_id)) for thread in visible),
        key=lambda item: (item[1], item[0].last_active or item[0].created_at, item[0].thread_id),
    )


def _session(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    row: AgentRow,
    user: User,
) -> WorkspaceAgentSession:
    agent_id = row.agent_id
    recent = _recent_threads(services, hub, agent_id, user)
    thread, active = recent[0] if recent else (None, False)
    executing = active or manager.is_agent_active(agent_id)
    draft = hub.public_draft(thread.thread_id) if thread and executing else None
    status: SessionStatus
    try:
        manager.get_agent(agent_id)
    except OctopError as exc:
        if exc.code not in {
            ErrorCode.AGENT_NOT_FOUND,
            ErrorCode.AGENT_NOT_RUNNING,
            ErrorCode.AGENT_FAILED,
        }:
            raise
        status = "stopped"
    else:
        status = "running" if executing else "idle"

    runner = manager.effective_managed_runner(row)
    engine = (
        runner
        or (thread.model_ref if thread else None)
        or row.default_model
        or manager.resolve_fallback_model_ref()
        or "octop"
    )
    thread_id = thread.thread_id if thread else None
    return WorkspaceAgentSession(
        agent_id=agent_id,
        name=row.name,
        engine=engine,
        source="acp" if runner else "managed",
        status=status,
        active_thread_id=thread_id,
        active_thread_title=(thread.title or "") if thread else "",
        is_turn_active=executing,
        live_draft_preview=preview_text(draft[2]) if draft else "",
        recent_threads=[
            WorkspaceSessionThread(
                thread_id=item.thread_id,
                title=item.title or "",
                is_active=item.thread_id == thread_id,
                is_turn_active=is_turn_active,
                updated_at=item.last_active or item.created_at,
            )
            for item, is_turn_active in recent
        ],
        last_message_preview=_last_message_preview(services, thread_id) if thread_id else "",
        updated_at=max(row.updated_at, (thread.last_active or thread.created_at) if thread else 0)
        or None,
    )


def _collect_sessions(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    user: User,
    status: SessionFilter,
) -> dict[_Workspace, list[WorkspaceAgentSession]]:
    allowed_root = _allowed_root(services, user)
    workspaces = _visible_workspaces(services, user, allowed_root)
    if user.is_admin:
        rows = services.agent_repo.list_all(include_disabled=False)
    else:
        rows = services.agent_repo.list_by_user(user.id, include_disabled=False)
        rows.extend(
            services.agent_repo.list_shared(exclude_user_id=user.id, viewer_user_id=user.id)
        )

    groups: dict[_Workspace, list[WorkspaceAgentSession]] = {}
    for row in rows:
        if _is_personal_assistant(services, row):
            continue
        path = _local_workspace_path(services, row, allowed_root)
        if path is None:
            continue
        workspace = _workspace_for_agent(workspaces, path, row, user)
        if workspace is None:
            continue
        session = _session(services, manager, hub, row, user)
        if status == "all" or session.status == "running":
            groups.setdefault(workspace, []).append(session)
    return groups


async def _current_branch(workspace: _Workspace, binary: GitBinary | None) -> str | None:
    if binary is None:
        return None
    try:
        code, output, _ = await HostGitTarget(workspace.root, binary).run(
            ["symbolic-ref", "--quiet", "--short", "HEAD"], timeout=5, max_bytes=4096
        )
    except (OSError, TimeoutError):
        return None
    return (output.decode("utf-8", "replace").strip() or None) if code == 0 else None


async def list_workspace_sessions(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    user: User,
    status: SessionFilter,
) -> WorkspaceSessionsOverview:
    groups = await asyncio.to_thread(_collect_sessions, services, manager, hub, user, status)
    workspaces: list[WorkspaceSessionGroup] = []
    if groups:
        binary = await asyncio.to_thread(resolve_git_binary, services.config.git_binary)
        for workspace, sessions in groups.items():
            workspaces.append(
                WorkspaceSessionGroup(
                    workspace_id=workspace.id,
                    workspace_name=workspace.name,
                    workspace_path=workspace.display_path,
                    branch=await _current_branch(workspace, binary),
                    running_count=sum(session.status == "running" for session in sessions),
                    sessions=sessions,
                )
            )
    return WorkspaceSessionsOverview(
        workspaces=workspaces,
        total_sessions=sum(len(group.sessions) for group in workspaces),
        running_sessions=sum(group.running_count for group in workspaces),
    )


def _assert_local_execution_agent(services: SharedServices, row: AgentRow, user: User) -> None:
    if _is_personal_assistant(services, row):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    if _local_workspace_path(services, row, _allowed_root(services, user)) is None:
        raise OctopError.localized(ErrorCode.WORKSPACE_OP_UNSUPPORTED)


def _refresh_session(
    services: SharedServices, manager: AgentManager, hub: WebSocketHub, agent_id: str, user: User
) -> WorkspaceAgentSession:
    row = services.agent_repo.get(agent_id)
    if row is None:
        raise OctopError.localized(ErrorCode.AGENT_NOT_FOUND)
    return _session(services, manager, hub, row, user)


async def change_workspace_session_state(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    row: AgentRow,
    user: User,
    *,
    start: bool,
) -> WorkspaceAgentSession:
    await asyncio.to_thread(_assert_local_execution_agent, services, row, user)
    if start:
        await manager.start(row.agent_id)
    else:
        await manager.stop(row.agent_id)
    return await asyncio.to_thread(_refresh_session, services, manager, hub, row.agent_id, user)


async def cancel_workspace_session_turn(
    services: SharedServices,
    manager: AgentManager,
    gateway: Gateway,
    row: AgentRow,
    user: User,
    thread_id: str | None,
) -> WorkspaceAgentSession:
    hub = gateway.ws_hub
    agent_id = row.agent_id

    def resolve_target() -> str | None:
        _assert_local_execution_agent(services, row, user)
        if thread_id is None:
            recent = _recent_threads(services, hub, agent_id, user)
            return recent[0][0].thread_id if recent else None
        thread = services.thread_repo.get(thread_id.strip())
        if (
            thread is None
            or thread.agent_id != agent_id
            or thread.channel_type == ThreadRegistry.CHANNEL_BOT_GROUP
            or not thread_visible_to(thread, user.id)
        ):
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return thread.thread_id

    target = await asyncio.to_thread(resolve_target)
    if target is not None:
        gateway.steer.mark_cancelling(target)
        discarded = gateway.steer.discard(target, reason="turn_cancelled")
        manager.cancel_stream(agent_id, target)
        if discarded is not None:
            await hub.push_to_thread(
                target,
                {
                    "type": "steer.discarded",
                    "seq": discarded.seq,
                    "client_pending_ids": discarded.client_pending_ids,
                    "pending_ids": discarded.pending_ids,
                    "turn_id": discarded.turn_id,
                    "reason": discarded.reason,
                    "thread_id": target,
                },
            )
    return await asyncio.to_thread(_refresh_session, services, manager, hub, agent_id, user)
