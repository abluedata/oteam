"""Local execution agents and their visible conversation summaries."""

from __future__ import annotations

import asyncio
import json
import os
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from langchain_core.messages import messages_from_dict
from pydantic import BaseModel

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.experts.default_agent import SETUP_DEFAULT_AGENT_ID
from octop.infra.agents.settings.profile import parse_config_json
from octop.infra.agents.workspace.dir import resolve_workspace_host_path
from octop.infra.backend.resolver import resolve_agent_backend_spec
from octop.infra.bot_groups.ai_team_domain.code_sources import list_code_sources
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.steer.types import preview_text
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
    from octop.infra.gateway.ws.ws_hub import WebSocketHub
    from octop.infra.git.binary import GitBinary
    from octop.infra.users.identity import User

SessionFilter = Literal["all", "running"]
SessionStatus = Literal["running", "idle", "stopped"]


class WorkspaceAgentSession(BaseModel):
    agent_id: str
    name: str
    engine: str
    source: Literal["managed", "acp"]
    status: SessionStatus
    active_thread_id: str | None
    last_message_preview: str
    updated_at: int | None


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


def _session(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    row: AgentRow,
    user: User,
) -> WorkspaceAgentSession:
    agent_id = row.agent_id
    threads = services.thread_repo.list_visible(agent_id=agent_id, user_id=user.id)

    def thread_priority(thread: ThreadRow) -> tuple[bool, int]:
        return hub.is_turn_active(thread.thread_id), thread.last_active or thread.created_at

    thread = max(threads, key=thread_priority, default=None)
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
        executing = manager.is_agent_active(agent_id) or (
            thread is not None and hub.is_turn_active(thread.thread_id)
        )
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
    updated = await asyncio.to_thread(services.agent_repo.get, row.agent_id)
    if updated is None:
        raise OctopError.localized(ErrorCode.AGENT_NOT_FOUND)
    return await asyncio.to_thread(_session, services, manager, hub, updated, user)
