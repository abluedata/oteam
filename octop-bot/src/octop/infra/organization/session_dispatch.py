"""Project visible local execution sessions and dispatch organization goals to one of them."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from langchain_core.messages import messages_from_dict
from octop_gateway.models import ChannelSubject, InboundMessage, TextContent
from pydantic import BaseModel

from octop.config import OctopConfig
from octop.infra.agents.bot_workspace import chief_key, is_private_bot
from octop.infra.agents.experts.default_agent import SETUP_DEFAULT_AGENT_ID
from octop.infra.agents.settings.profile import parse_config_json
from octop.infra.agents.workspace.dir import resolve_workspace_host_path
from octop.infra.backend.resolver import resolve_agent_backend_spec
from octop.infra.bot_groups.ai_team_domain.code_sources import list_code_sources
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.agents import AgentRow
from octop.infra.db.repos.threads import ThreadRow
from octop.infra.db.services import SharedServices, build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.steer.types import preview_text
from octop.infra.gateway.threads import ThreadRegistry, thread_visible_to
from octop.infra.gateway.ws.ws_channel import WS_CHANNEL_ID
from octop.infra.users.identity import Role, User
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.host_dirs import assert_safe_host_path
from octop.infra.utils.llm_text import strip_thinking
from octop.infra.utils.paths import PathLayout
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.explorer import DEFAULT_WORKSPACE_ID, resolve_workspace_root

from .goals import Goal

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.gateway.ws.ws_hub import WebSocketHub
    from octop.infra.remote_access.adapter import ControlAdapter
    from octop.infra.server import AppRuntime

    from .message_links import LinkedTaskMessage, MessageSourceKind

logger = logging.getLogger(__name__)
_background: set[asyncio.Task[None]] = set()
Status = Literal["running", "idle", "stopped"]


class DispatchedSessionAgent(BaseModel):
    agent_id: str
    name: str
    engine: str
    workspace_id: str
    workspace_name: str
    status: Status
    active_thread_id: str | None = None
    live_preview: str = ""
    reused_session: bool = False


@dataclass(frozen=True)
class _Workspace:
    id: str
    name: str
    root: Path
    matches_goal: bool


def _workspaces(
    services: SharedServices, user: User, goal: Goal, allowed: str | None
) -> list[_Workspace]:
    def root(source_id: str) -> Path:
        return resolve_workspace_root(
            services.db,
            user.id,
            source_id,
            is_admin=user.is_admin,
            octop_home=services.paths.root,
            allowed_root=allowed,
        )

    sources = goal.plan.intent.source_ids
    default = DEFAULT_WORKSPACE_ID
    result = [
        _Workspace(
            default, "Default Workspace", root(default), not sources and goal.project_id == default
        )
    ]
    for source in list_code_sources(services.db, user.id, is_admin=user.is_admin):
        if source["source_type"] not in {"local_dir", "server_dir"}:
            continue
        sid = str(source["source_id"])
        try:
            path = root(sid)
        except OctopError as exc:
            if exc.code not in {ErrorCode.NOT_FOUND, ErrorCode.FORBIDDEN}:
                raise
            continue
        project_matches = goal.project_id in {sid, source["project_id"]} and (
            (source["team_id"] or None) == goal.team_id
        )
        matches = sid in sources if sources else project_matches
        result.append(_Workspace(sid, str(source["name"]), path, matches))
    return sorted(result, key=lambda w: (len(w.root.parts), w.matches_goal), reverse=True)


def _workspace_for(
    services: SharedServices,
    row: AgentRow,
    user: User,
    allowed: str | None,
    workspaces: list[_Workspace],
    goal: Goal,
) -> _Workspace | None:
    cfg = parse_config_json(row.config_json)
    try:
        if cfg.get("backend") is not None:
            primary = cfg["backend"] = resolve_agent_backend_spec(
                cfg["backend"], repo=services.storage_backend_repo
            )
            while isinstance(primary, dict) and primary.get("type") == "composite":
                primary = primary.get("default")
            if not isinstance(primary, dict) or primary.get("type") not in {
                "filesystem",
                "local_shell",
            }:
                return None
        raw = cfg.get("workspace_dir")
        path = (
            resolve_workspace_host_path(raw, cfg)
            if isinstance(raw, str) and raw.strip()
            else services.paths.agent_workspace(row.agent_id)
        )
        path = assert_safe_host_path(str(path), restrict_to_root=allowed)
    except (ValueError, OSError):
        return None
    for workspace in workspaces:
        if path == workspace.root or (
            workspace.id != DEFAULT_WORKSPACE_ID and path.is_relative_to(workspace.root)
        ):
            return workspace
    if row.user_id != user.id and not user.is_admin:
        return None
    local_id = "local-" + sha256(os.fsencode(os.path.normcase(path))).hexdigest()
    return _Workspace(
        local_id,
        path.name or str(path),
        path,
        not goal.plan.intent.source_ids and goal.project_id == local_id,
    )


def _thread(
    services: SharedServices, uid: int, aid: str, hub: WebSocketHub | None
) -> ThreadRow | None:
    threads = services.thread_repo.list_visible(agent_id=aid, user_id=uid, limit=2**31 - 1)
    return max(
        threads,
        key=lambda t: (
            bool(hub and hub.is_turn_active(t.thread_id)),
            t.last_active or t.created_at,
            t.id,
        ),
        default=None,
    )


def _preview(services: SharedServices, tid: str, hub: WebSocketHub | None) -> str:
    draft = hub.public_draft(tid) if hub and hub.is_turn_active(tid) else None
    if draft and (text := (draft[2].strip() or draft[1].strip())):
        return preview_text(text)
    repo = services.thread_message_repo
    if repo.projection_status(tid) == "ready":
        offset = 0
        while True:
            page, more = repo.page(tid, offset=offset, limit=20)
            for message in reversed(page):
                if message.role in {"user", "human", "assistant", "ai"}:
                    try:
                        text = strip_thinking(
                            messages_from_dict([json.loads(message.message_json)])[0].text
                        )
                    except (KeyError, TypeError, ValueError):
                        continue
                    if text.strip():
                        return preview_text(text)
            if not more:
                break
            offset += len(page)
    return ""


def _status(row: AgentRow, manager: AgentManager | None, active_thread: bool) -> Status:
    if manager is None:
        if active_thread:
            return "running"
        return "idle" if row.last_state == "running" else "stopped"
    try:
        manager.get_agent(row.agent_id)
    except OctopError as exc:
        if exc.code not in {
            ErrorCode.AGENT_FAILED,
            ErrorCode.AGENT_NOT_FOUND,
            ErrorCode.AGENT_NOT_RUNNING,
        }:
            raise
        return "stopped"
    return "running" if active_thread or manager.is_agent_active(row.agent_id) else "idle"


@dataclass(frozen=True)
class _Candidate:
    row: AgentRow
    workspace: _Workspace
    status: Status
    thread: ThreadRow | None

    def priority(self) -> tuple[bool, bool, bool, int]:
        loaded = self.status != "stopped"
        return (
            loaded and self.thread is not None,
            loaded,
            self.thread is not None,
            (self.thread.last_active or self.thread.created_at) if self.thread else 0,
        )

    def capsule(
        self, services: SharedServices, manager: AgentManager | None, hub: WebSocketHub | None
    ) -> DispatchedSessionAgent:
        tid = self.thread.thread_id if self.thread else None
        runner = (
            manager.effective_managed_runner(self.row)
            if manager
            else parse_config_json(self.row.config_json).get("managed_runner")
        )
        return DispatchedSessionAgent(
            agent_id=self.row.agent_id,
            name=self.row.name,
            engine=runner
            or (self.thread.model_ref if self.thread else None)
            or self.row.default_model
            or (manager.resolve_fallback_model_ref() if manager else None)
            or "octop",
            workspace_id=self.workspace.id,
            workspace_name=self.workspace.name,
            status=self.status,
            active_thread_id=tid,
            live_preview=_preview(services, tid, hub) if tid else "",
            reused_session=tid is not None,
        )


def _candidates(
    services: SharedServices,
    user: User,
    goal: Goal,
    manager: AgentManager | None,
    hub: WebSocketHub | None,
    *,
    referenced: set[str],
    include_residents: bool = True,
    dispatch_thread: ThreadRow | None = None,
) -> dict[str, _Candidate]:
    rows = (
        services.agent_repo.list_all(include_disabled=False)
        if user.is_admin
        else [
            *services.agent_repo.list_by_user(user.id, include_disabled=False),
            *services.agent_repo.list_shared(exclude_user_id=user.id, viewer_user_id=user.id),
        ]
    )
    allowed = effective_workspace_root_dir(
        services.user_policy_repo.get(user.id, POLICY_WORKSPACE_ROOT_DIR)
    )
    workspaces = _workspaces(services, user, goal, allowed)
    result = {}
    for row in rows:
        aid = row.agent_id
        if (
            (not include_residents and aid not in referenced)
            or aid == SETUP_DEFAULT_AGENT_ID
            or aid.startswith("bridge:")
            or row.kind == "team"
            or is_private_bot(row)
            or (
                row.user_id is not None
                and services.settings_repo.get(chief_key(row.user_id)) == aid
            )
        ):
            continue
        workspace = _workspace_for(services, row, user, allowed, workspaces, goal)
        if workspace is None or (aid not in referenced and not workspace.matches_goal):
            continue
        thread = (
            dispatch_thread
            if dispatch_thread is not None and dispatch_thread.agent_id == aid
            else _thread(services, user.id, aid, hub)
        )
        status = _status(
            row, manager, bool(thread and hub and hub.is_turn_active(thread.thread_id))
        )
        result[aid] = _Candidate(row, workspace, status, thread)
    return result


def _resident(candidates: dict[str, _Candidate], user: User) -> _Candidate | None:
    return max(
        (
            c
            for c in candidates.values()
            if c.workspace.matches_goal
            and (c.status != "stopped" or user.is_admin or user.id == c.row.user_id)
        ),
        key=_Candidate.priority,
        default=None,
    )


def resolve_dispatched_agents(
    services: SharedServices | DatabasePool,
    user: User | int,
    goal: Goal,
    link_agent_id: str | None = None,
    *,
    agent_registry: AgentManager | None = None,
    ws_hub: WebSocketHub | None = None,
    dispatch_thread_id: str | None = None,
) -> list[DispatchedSessionAgent]:
    if isinstance(services, DatabasePool):
        services = build_shared_services(
            db=services, paths=PathLayout.from_env(), config=OctopConfig()
        )
    if isinstance(user, int):
        row = services.user_repo.get(user)
        if not row or row.disabled:
            return []
        user = User(row.id, row.username, row.role, row.display_name)
    dispatch_thread = None
    if dispatch_thread_id is not None:
        dispatch_thread = services.thread_repo.get(dispatch_thread_id)
        if not (
            dispatch_thread
            and dispatch_thread.agent_id == link_agent_id
            and thread_visible_to(dispatch_thread, user.id)
        ):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
    referenced = dict.fromkeys(
        goal.plan.agents if not link_agent_id else [link_agent_id, *goal.plan.agents]
    )
    candidates = _candidates(
        services,
        user,
        goal,
        agent_registry,
        ws_hub,
        referenced=set(referenced),
        dispatch_thread=dispatch_thread,
    )
    selected = [candidates[aid] for aid in referenced if aid in candidates]
    if not selected and (resident := _resident(candidates, user)):
        selected.append(resident)
    return [c.capsule(services, agent_registry, ws_hub) for c in selected]


async def dispatch_task_to_session_agent(
    services: SharedServices,
    runtime: AppRuntime,
    runs: ControlAdapter,
    user: User,
    group_id: str,
    agent_id: str | None = None,
    instruction: str | None = None,
    *,
    source_kind: MessageSourceKind | None = None,
    source_id: str | None = None,
) -> LinkedTaskMessage:
    from .message_links import MessageLinks

    goals = runs.org.goals
    manager = runtime.agent_registry
    gateway = runtime.gateway

    def select() -> tuple[Goal, _Candidate]:
        if not goals.allows(user.id, group_id, "execute"):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        goal = goals.read(user.id, group_id)
        if gateway is None:
            raise OctopError.localized(ErrorCode.SETUP_REQUIRED)
        candidates = _candidates(
            services,
            user,
            goal,
            manager,
            gateway.ws_hub,
            referenced={agent_id} if agent_id is not None else set(),
            include_residents=agent_id is None,
        )
        if agent_id is None:
            target = _resident(candidates, user)
            if target is None:
                raise OctopError.localized(ErrorCode.AGENT_NOT_FOUND)
        else:
            target = candidates.get(agent_id)
            if target is None or (
                target.status == "stopped" and target.row.user_id != user.id and not user.is_admin
            ):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
        return goal, target

    goal, target = await asyncio.to_thread(select)
    channels = gateway.channel_manager
    channel = channels.get_channel(WS_CHANNEL_ID) if channels else None
    if channels is None or channel is None:
        raise OctopError.localized(ErrorCode.SETUP_REQUIRED)
    aid = target.row.agent_id
    if target.status == "stopped":
        await manager.start(aid)
        # AgentManager may record a failed start and return without raising.
        await asyncio.to_thread(manager.get_agent, aid)
    key = ThreadRegistry.dashboard_key(agent_id=aid, user_id=user.id)
    # Bind the thread insert and every link update to the control adapter's transaction.
    scoped = build_shared_services(db=runs.org.db, paths=services.paths, config=services.config)
    links = MessageLinks(runs, services=services, runtime=runtime)

    def prepare() -> tuple[LinkedTaskMessage, str]:
        with runs.org.db.transaction() as conn:
            if runs.org.db.dialect == "postgresql":
                conn.execute("SELECT id FROM agents WHERE agent_id=? FOR UPDATE", (aid,))
            thread = _thread(scoped, user.id, aid, gateway.ws_hub)
            tid = thread.thread_id if thread else f"thr_{new_ulid()}"
            if thread is None:
                scoped.thread_repo.insert(
                    thread_id=tid,
                    agent_id=aid,
                    user_id=user.id,
                    channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
                    session_key=key,
                    title=goal.name,
                )
            snapshot = links.update_agent(
                user.id, group_id, aid, source_kind=source_kind, source_id=source_id
            )
        # Live registry lookups may need another connection. Release the write
        # transaction before inspecting runtime state or reading message history.
        return links.project_dispatch(user.id, snapshot, tid, reused=thread is not None), tid

    message, tid = await asyncio.to_thread(prepare)
    prompt = f"任务：{goal.name}\n目标：{goal.plan.intent.goal}\n仅在本工作区执行，由你独立完成，避免多角色重复扫描仓库。"
    if instruction and instruction.strip():
        prompt += f"\n补充要求：{instruction.strip()}"
    inbound = InboundMessage(
        channel_id=WS_CHANNEL_ID,
        channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
        tenant_id=aid,
        channel_subject=ChannelSubject(subject_id=str(user.id)),
        channel_session_id=key,
        content=[TextContent(text=prompt)],
        metadata={
            "ws_connection_id": f"dispatch:{group_id}",
            "thread_id": tid,
            "session_key": key,
            "user_is_admin": user.is_admin,
        },
    )

    async def turn() -> None:
        # A turn can wait behind another dashboard turn while access is withdrawn.
        def authorized() -> bool:
            row = services.thread_repo.get(tid)
            if not (
                row
                and row.agent_id == aid
                and thread_visible_to(row, user.id)
                and goals.allows(user.id, group_id, "execute")
            ):
                return False
            actor = services.user_repo.get(user.id)
            if actor is None or actor.disabled or (user.is_admin and actor.role != Role.ADMIN):
                return False
            candidates = _candidates(
                services,
                user,
                goal,
                manager,
                gateway.ws_hub,
                referenced={aid},
                include_residents=False,
            )
            current = candidates.get(aid)
            return bool(
                current
                and current.status != "stopped"
                and current.workspace.root == target.workspace.root
            )

        if await asyncio.to_thread(authorized):
            await channel.handle_inbound(inbound)

    async def run() -> None:
        try:
            await channels.run_in_session(WS_CHANNEL_ID, channel.get_debounce_key(inbound), turn)
        except Exception:
            logger.exception(
                "Workspace dispatch failed group=%s agent=%s thread=%s", group_id, aid, tid
            )

    task = asyncio.create_task(run())
    _background.add(task)
    task.add_done_callback(_background.discard)
    return message
