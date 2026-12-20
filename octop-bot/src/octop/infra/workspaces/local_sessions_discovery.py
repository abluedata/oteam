"""Build a caller-scoped workspace session index and resolve history through that index."""

from __future__ import annotations

import asyncio
import json
import shutil
import sys
import time
from dataclasses import dataclass, field
from functools import cache, lru_cache
from pathlib import Path

from langchain_core.messages import messages_from_dict

from octop.infra.agents.manager import AgentManager
from octop.infra.agents.providers.model_flags import is_chat_eligible_model
from octop.infra.agents.settings.execution_engine_catalog import (
    external_agent_label,
    load_external_agent_catalog,
)
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.users.groups import RESOURCE_MODEL, GroupAccess
from octop.infra.users.identity import User
from octop.infra.workspaces.local_sessions_acp import (
    antigravity_history,
    has_cached_antigravity_session,
    list_antigravity_sessions,
)
from octop.infra.workspaces.local_sessions_history import (
    ExternalSession,
    file_sessions,
    native_codex_running,
    read_claude_messages,
    read_codex_messages,
)
from octop.infra.workspaces.local_sessions_types import (
    BINARIES,
    PROVIDER_LABELS,
    LocalSessionDetail,
    LocalSessionEngineInfo,
    LocalSessionInitState,
    LocalSessionMessage,
    LocalSessionsOverview,
    LocalSessionSummary,
    LocalSessionWorkspaceGroup,
)
from octop.infra.workspaces.local_sessions_workspaces import (
    Workspace,
    allowed_root,
    ephemeral,
    local_workspace,
    match_workspace,
    registered_workspaces,
    safe_path,
    workspace_agents,
)


@lru_cache(maxsize=32)
def _which_cached(binary_name: str, period: int) -> bool:
    _ = period
    return bool(shutil.which(binary_name))


def clear_engine_availability_cache() -> None:
    _which_cached.cache_clear()


def require_provider_access(provider: str, user: User) -> None:
    if provider not in PROVIDER_LABELS:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    if provider != "oteam" and not user.is_admin:
        raise OctopError.localized(ErrorCode.FORBIDDEN)


def engine_catalog(
    services: SharedServices, manager: AgentManager, user: User
) -> list[LocalSessionEngineInfo]:
    result = []
    for provider, label in PROVIDER_LABELS.items():
        if provider == "oteam":
            models = [
                f"{row.name}/{model['id']}"
                for row in services.provider_repo.list_all()
                if row.enabled and row.api_key and row.base_url
                for model in row.get_models()
                if model.get("id")
                and is_chat_eligible_model(
                    model, provider_name=row.name, provider_api_key=row.api_key
                )
            ]
            if models and not user.is_admin:
                models = GroupAccess(services.repos).filter_rows(
                    models,
                    user_id=user.id,
                    is_admin=user.is_admin,
                    resource_type=RESOURCE_MODEL,
                    key_of=str,
                    is_owner=lambda _: False,
                )
            fallback = manager.active_external_runner()
            # A workspace agent's default cannot be inferred from provider sort order.
            default_model = ""
            if not models and fallback:
                default_model = external_agent_label(fallback)
                models = [default_model]
            result.append(
                LocalSessionEngineInfo(
                    provider=provider,
                    label=label,
                    available=True,
                    can_create=True,
                    can_resume=True,
                    models=models,
                    default_model=default_model,
                )
            )
            continue
        available = user.is_admin and _which_cached(BINARIES[provider], int(time.monotonic() // 30))
        catalog = load_external_agent_catalog(
            services.settings_repo if user.is_admin else None, provider
        )
        result.append(
            LocalSessionEngineInfo(
                provider=provider,
                label=label,
                available=available,
                can_create=available,
                can_resume=available,
                models=catalog["available_models"],
                default_model=catalog["default_model"],
                efforts=[o["id"] for o in catalog["thought_level_options"]]
                or ["low", "medium", "high"],
            )
        )
    return result


def _message_text(raw: str) -> str | None:
    try:
        return messages_from_dict([json.loads(raw)])[0].text
    except (TypeError, KeyError, ValueError):
        return None


def _oteam_preview(services: SharedServices, thread_id: str) -> str:
    rows, _ = services.thread_message_repo.page(thread_id, limit=10)
    for row in reversed(rows):
        if row.role not in ("ai", "assistant", "human", "user"):
            continue
        if text := _message_text(row.message_json):
            return text[:200]
    return ""


def oteam_history(
    services: SharedServices, thread_id: str, limit: int
) -> tuple[list[LocalSessionMessage], bool]:
    rows, more = services.thread_message_repo.page(thread_id, limit=limit, offset=0)
    result = []
    for row in rows:
        if row.role not in ("ai", "assistant", "human", "user", "system"):
            continue
        content = _message_text(row.message_json)
        if content is None:
            continue
        result.append(
            LocalSessionMessage(
                message_id=row.message_id or str(row.seq),
                role="assistant"
                if row.role in ("ai", "assistant")
                else "system"
                if row.role == "system"
                else "user",
                content=content,
                created_at=row.created_at,
            )
        )
    return result, more


@dataclass
class SessionIndex:
    groups: dict[str, LocalSessionWorkspaceGroup]
    engines: list[LocalSessionEngineInfo]
    sessions: dict[str, LocalSessionSummary] = field(default_factory=dict)
    files: dict[str, Path] = field(default_factory=dict)

    def add(self, space: Workspace, summary: LocalSessionSummary) -> None:
        self.groups.setdefault(space.group.workspace_id, space.group)
        self.sessions[summary.session_key] = summary

    def get(self, session_key: str) -> LocalSessionSummary:
        if session_key not in self.sessions:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return self.sessions[session_key]

    def overview(
        self, state: LocalSessionInitState | None = None, *, running_only: bool = False
    ) -> LocalSessionsOverview:
        allowed = set(state.selected_workspace_ids).union(state.visible_only_ids) if state else None
        providers = set(state.selected_providers) if state else set()
        groups = {
            key: group.model_copy(update={"sessions": [], "session_count": 0, "running_count": 0})
            for key, group in self.groups.items()
            if allowed is None or key in allowed
        }
        sessions = sorted(
            (
                s
                for s in self.sessions.values()
                if s.workspace_id in groups and (not providers or s.provider in providers)
            ),
            key=lambda s: (s.updated_at or 0, s.session_key),
            reverse=True,
        )
        recent: list[LocalSessionSummary] = []
        for s in sessions:
            group = groups[s.workspace_id]
            group.session_count += 1
            group.running_count += int(s.is_turn_active)
            if running_only and not s.is_turn_active:
                continue
            group.sessions.append(s)
            if len(recent) < 20:
                recent.append(s)
        return LocalSessionsOverview(
            selected_providers=state.selected_providers if state else [],
            selected_workspace_ids=state.selected_workspace_ids if state else [],
            recent=recent,
            engines=self.engines,
            total_sessions=len(sessions),
            running_sessions=sum(g.running_count for g in groups.values()),
            workspaces=sorted(
                (g for g in groups.values() if not running_only or g.sessions),
                key=lambda g: (
                    g.workspace_id == "default",
                    g.workspace_name.casefold(),
                    g.workspace_id,
                ),
            ),
        )


def _add_oteam(
    index: SessionIndex,
    spaces: list[Workspace],
    services: SharedServices,
    hub: WebSocketHub,
    user: User,
    policy: str | None,
    key: str | None,
) -> None:
    for row, cwd in workspace_agents(services, user, policy):
        if key and not key.startswith(f"oteam:{row.agent_id}:"):
            continue
        space = match_workspace(spaces, cwd)
        owned = user.is_admin or row.user_id == user.id
        if not space or (space.group.workspace_id == "default" and cwd != space.root):
            if not owned:
                continue
            space = local_workspace(cwd)
        group = space.group
        threads = services.thread_repo.list_visible(
            agent_id=row.agent_id, user_id=user.id, limit=sys.maxsize
        )
        for thread in threads:
            sid = f"oteam:{row.agent_id}:{thread.thread_id}"
            if key and key != sid:
                continue
            active = hub.is_turn_active(thread.thread_id)
            draft = hub.public_draft(thread.thread_id) if active else None
            index.add(
                space,
                LocalSessionSummary(
                    session_key=sid,
                    provider="oteam",
                    provider_label="Oteam",
                    native_id=thread.thread_id,
                    agent_id=row.agent_id,
                    thread_id=thread.thread_id,
                    workspace_id=group.workspace_id,
                    workspace_name=group.workspace_name,
                    workspace_path=group.workspace_path,
                    cwd=cwd.as_posix() if space.reveal_path else group.workspace_path,
                    branch=group.branch,
                    title=thread.title or row.name,
                    preview=_oteam_preview(services, thread.thread_id),
                    model=thread.model_ref or row.default_model or "",
                    status="running"
                    if active
                    else "stopped"
                    if row.last_state in {"stopped", "failed"}
                    else "idle",
                    is_turn_active=active,
                    live_draft_preview=draft[2][:200] if draft else "",
                    updated_at=thread.last_active or thread.created_at,
                    can_cancel=owned and active,
                ),
            )


def _collect(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    user: User,
    acp: list[ExternalSession],
    live: list[LocalSessionSummary],
    key: str | None,
) -> SessionIndex:
    policy = allowed_root(services, user)
    spaces = registered_workspaces(services, user, policy)
    engines = engine_catalog(services, manager, user) if not key else []
    index = SessionIndex({s.group.workspace_id: s.group for s in spaces}, engines)
    if not key or key.startswith("oteam:"):
        _add_oteam(index, spaces, services, hub, user, policy, key)
    if not user.is_admin or (key and key.startswith("oteam:")):
        return index

    # Many native logs share the same cwd. Resolve it once per scan so root
    # restrictions, symlinks and registered worktrees are rechecked next time.
    @cache
    def discover_workspace(raw: str, allow_temporary: bool) -> tuple[Path, Workspace] | None:
        try:
            cwd = safe_path(raw, policy)
        except (ValueError, OSError):
            return None
        matched = match_workspace(spaces, cwd)
        if matched is None and not allow_temporary and ephemeral(cwd):
            return None
        return cwd, matched or local_workspace(cwd)

    files = [] if key and key.startswith("antigravity:") else file_sessions()
    finished = {
        s.session_key: s.updated_at for s in live if s.provider == "codex" and not s.is_turn_active
    }
    for item in [*files, *acp]:
        sid = f"{item.provider}:{item.native_id}"
        if key and key != sid:
            continue
        resolved = discover_workspace(item.cwd, False)
        if resolved is None:
            continue
        cwd, space = resolved
        group = space.group
        previous = index.sessions.get(sid)
        if previous and (previous.updated_at or 0) > (item.updated_at or 0):
            continue
        active = native_codex_running(item, finished.get(sid))
        index.add(
            space,
            LocalSessionSummary(
                session_key=sid,
                status="running" if active else "idle",
                is_turn_active=active,
                provider=item.provider,
                provider_label=PROVIDER_LABELS[item.provider],
                native_id=item.native_id,
                workspace_id=group.workspace_id,
                workspace_name=group.workspace_name,
                workspace_path=group.workspace_path,
                cwd=cwd.as_posix(),
                title=item.title or item.native_id,
                preview=item.preview,
                model=item.model,
                effort=item.effort,
                updated_at=item.updated_at,
                branch=item.branch or group.branch,
            ),
        )
        if item.file:
            index.files[sid] = item.file
    for s in live:
        if key and s.session_key != key:
            continue
        resolved = discover_workspace(s.cwd, bool(key))
        if resolved is None:
            continue
        _, space = resolved
        source = index.sessions.get(s.session_key)
        if source and not s.is_turn_active:
            if s.pending_session_key:
                source.pending_session_key = s.pending_session_key
            continue
        refreshed = (source or s).model_copy(
            update={
                "workspace_id": space.group.workspace_id,
                "workspace_name": space.group.workspace_name,
                "workspace_path": space.group.workspace_path,
                "status": s.status,
                "can_cancel": s.can_cancel,
                "is_turn_active": s.is_turn_active,
                "pending_session_key": s.pending_session_key,
                "live_draft_preview": s.live_draft_preview,
                "updated_at": max(s.updated_at or 0, source.updated_at or 0 if source else 0),
            }
        )
        index.add(space, refreshed)
    _seed_observed_engine_models(index)
    return index


_GENERIC_MODEL_PLACEHOLDERS = frozenset({"openai", "anthropic", "google", "oteam"})


def _seed_observed_engine_models(index: SessionIndex) -> None:
    observed: dict[str, list[str]] = {}
    ordered = sorted(
        index.sessions.values(), key=lambda s: (s.updated_at or 0, s.session_key), reverse=True
    )
    for item in ordered:
        model = item.model.strip()
        if not model or model.lower() in _GENERIC_MODEL_PLACEHOLDERS:
            continue
        bucket = observed.setdefault(item.provider, [])
        if model not in bucket:
            bucket.append(model)
    for engine in index.engines:
        if engine.provider == "oteam" or engine.models:
            continue
        seen = observed.get(engine.provider)
        if not seen:
            continue
        engine.models = seen[:12]
        if not engine.default_model:
            engine.default_model = seen[0]


_inflight_discover: dict[tuple[int, int, bool, str | None], asyncio.Task[SessionIndex]] = {}


async def _run_discover(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    user: User,
    live: list[LocalSessionSummary],
    key: str | None,
) -> SessionIndex:
    need_ag_wait = bool(
        key
        and key.startswith("antigravity:")
        and not has_cached_antigravity_session(key.partition(":")[2])
    )
    acp = (
        await list_antigravity_sessions(wait=need_ag_wait)
        if user.is_admin and (key is None or key.startswith("antigravity:"))
        else []
    )
    return await asyncio.to_thread(_collect, services, manager, hub, user, acp, live, key)


async def discover_sessions(
    services: SharedServices,
    manager: AgentManager,
    hub: WebSocketHub,
    user: User,
    live: list[LocalSessionSummary],
    key: str | None = None,
) -> SessionIndex:
    if key is not None:
        require_provider_access(key.partition(":")[0], user)
    if key is not None or live:
        return await _run_discover(services, manager, hub, user, live, key)
    flight_key = (id(services.db), user.id, user.is_admin, key)
    existing = _inflight_discover.get(flight_key)
    if existing is not None and not existing.done():
        return await asyncio.shield(existing)
    task = asyncio.create_task(_run_discover(services, manager, hub, user, live, key))
    _inflight_discover[flight_key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if _inflight_discover.get(flight_key) is task:
            _inflight_discover.pop(flight_key, None)


async def session_detail(
    services: SharedServices, index: SessionIndex, key: str
) -> LocalSessionDetail:
    session = index.get(key)
    more = False
    if session.provider == "oteam":
        messages, more = await asyncio.to_thread(oteam_history, services, session.native_id, 100)
    elif key in index.files:
        reader = read_codex_messages if session.provider == "codex" else read_claude_messages
        try:
            messages = await asyncio.to_thread(reader, index.files[key])
        except OSError as exc:
            raise OctopError.localized(ErrorCode.NOT_FOUND) from exc
    elif session.provider == "antigravity" and not session.native_id.startswith("pending-"):
        messages = await antigravity_history(session.cwd, session.native_id, session.updated_at)
        last_ai = next((m for m in reversed(messages) if m.role == "assistant"), None)
        if last_ai and (
            (last_ai.model and not session.model) or (last_ai.effort and not session.effort)
        ):
            session = session.model_copy(
                update={
                    "model": session.model or last_ai.model,
                    "effort": session.effort or last_ai.effort,
                }
            )
    else:
        messages = []
    return LocalSessionDetail(session=session, messages=messages, has_more=more)
