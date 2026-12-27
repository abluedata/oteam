"""Build a caller-scoped workspace session index and resolve history through that index."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
import time
from dataclasses import dataclass, field
from functools import cache, lru_cache
from pathlib import Path

from langchain_core.messages import messages_from_dict

from octop.infra.agents.manager import AgentManager
from octop.infra.agents.providers.model_flags import is_chat_eligible_model
from octop.infra.agents.settings.acp import host_cli_path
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
    has_cached_antigravity_session,
    list_antigravity_sessions,
)
from octop.infra.workspaces.local_sessions_chain import (
    SessionChain,
    as_external_provider,
    assemble_chain_messages,
    collect_chain_member_messages,
    find_chain,
    load_chain_for_key,
    load_chains,
    load_provider_messages,
    merge_chain_summary,
)
from octop.infra.workspaces.local_sessions_history import (
    ExternalSession,
    file_sessions,
    native_codex_running,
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
    if binary_name == "pi":
        return bool(shutil.which(binary_name, path=host_cli_path(os.environ.get("PATH", ""))))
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
                or ([] if provider == "pi" else ["low", "medium", "high"]),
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
    chains: dict[str, SessionChain] = field(default_factory=dict)
    raw_sessions: dict[str, LocalSessionSummary] = field(default_factory=dict)

    def add(self, space: Workspace, summary: LocalSessionSummary) -> None:
        self.groups.setdefault(space.group.workspace_id, space.group)
        self.sessions[summary.session_key] = summary

    def resolve_key(self, session_key: str) -> str:
        if session_key in self.sessions:
            return session_key
        chain = find_chain(self.chains, session_key)
        return chain.root_key if chain is not None else session_key

    def get(self, session_key: str) -> LocalSessionSummary:
        resolved = self.resolve_key(session_key)
        if resolved not in self.sessions:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return self.sessions[resolved]

    def _matches_providers(self, session: LocalSessionSummary, providers: set[str]) -> bool:
        if not providers or session.provider in providers:
            return True
        chain = self.chains.get(session.session_key)
        return bool(chain and (chain.providers() & providers))

    def overview(
        self, state: LocalSessionInitState | None = None, *, running_only: bool = False
    ) -> LocalSessionsOverview:
        allowed = set(state.selected_workspace_ids).union(state.visible_only_ids) if state else None
        providers: set[str] = set(state.selected_providers) if state else set()
        groups = {
            key: group.model_copy(update={"sessions": [], "session_count": 0, "running_count": 0})
            for key, group in self.groups.items()
            if allowed is None or key in allowed
        }
        sessions = sorted(
            (
                s
                for s in self.sessions.values()
                if s.workspace_id in groups and self._matches_providers(s, providers)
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
        prefix = f"oteam:{row.agent_id}:"
        if key and not key.startswith(prefix):
            continue
        space = match_workspace(spaces, cwd)
        owned = user.is_admin or row.user_id == user.id
        if not space or (space.group.workspace_id == "default" and cwd != space.root):
            if not owned:
                continue
            space = local_workspace(cwd)
        group = space.group
        tid = key[len(prefix) :] if key else None
        threads = services.thread_repo.list_visible(
            agent_id=row.agent_id, user_id=user.id, thread_id=tid, limit=sys.maxsize
        )
        for thread in threads:
            active = hub.is_turn_active(thread.thread_id)
            draft = hub.public_draft(thread.thread_id) if active else None
            index.add(
                space,
                LocalSessionSummary(
                    session_key=prefix + thread.thread_id,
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
    matched_chain: SessionChain | None,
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

    chains = {} if key else load_chains(services)
    if matched_chain:
        chains[matched_chain.root_key] = matched_chain
    canonical_key = matched_chain.root_key if matched_chain else key
    allowed_keys = matched_chain.member_keys() if matched_chain else ({key} if key else None)
    member_to_root = {mkey: c.root_key for c in chains.values() for mkey in c.member_keys()}

    files = file_sessions(allowed_keys)
    finished = {
        f"codex:{s.native_id}": s.updated_at
        for s in live
        if s.provider == "codex" and not s.is_turn_active
    }
    discovered: dict[str, tuple[Workspace, LocalSessionSummary]] = {}
    for item in [*files, *acp]:
        sid = f"{item.provider}:{item.native_id}"
        if allowed_keys is not None and sid not in allowed_keys:
            continue
        resolved = discover_workspace(item.cwd, False)
        if resolved is None:
            continue
        cwd, space = resolved
        group = space.group
        previous = discovered.get(sid)
        if previous and (previous[1].updated_at or 0) > (item.updated_at or 0):
            continue
        active = native_codex_running(item, finished.get(sid))
        summary = LocalSessionSummary(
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
        )
        discovered[sid] = (space, summary)
        index.raw_sessions[sid] = summary
        if item.file:
            index.files[sid] = item.file

    for sid, (space, summary) in discovered.items():
        if sid not in member_to_root:
            index.add(space, summary)

    for root_key, chain in chains.items():
        found = [discovered[mkey] for mkey in chain.member_keys() if mkey in discovered]
        if not found:
            continue
        space, root_sum = discovered.get(root_key, found[0])
        active_native = chain.members.get(chain.active_provider, "")
        active_key = f"{chain.active_provider}:{active_native}" if active_native else root_key
        active_sum = discovered[active_key][1] if active_key in discovered else None
        index.add(space, merge_chain_summary(chain, root_sum, [s for _, s in found], active_sum))
        index.chains[root_key] = chain

    for s in live:
        live_key = member_to_root.get(s.session_key, s.session_key)
        if canonical_key and live_key != canonical_key:
            continue
        resolved = discover_workspace(s.cwd, bool(canonical_key))
        if resolved is None:
            continue
        _, space = resolved
        source = index.sessions.get(live_key)
        if source and not s.is_turn_active:
            if s.pending_session_key:
                source.pending_session_key = s.pending_session_key
            if s.preview and not source.preview:
                source.preview = s.preview
            if s.updated_at and s.updated_at > (source.updated_at or 0):
                source.updated_at = s.updated_at
            continue
        same_engine = source if source and source.provider == s.provider else None
        refreshed = (source or s).model_copy(
            update={
                "session_key": live_key,
                "provider": s.provider,
                "provider_label": s.provider_label,
                "native_id": s.native_id,
                "model": s.model or (same_engine.model if same_engine else ""),
                "effort": s.effort or (same_engine.effort if same_engine else ""),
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
    # A switch hides the previous engine's summary in the unified list.
    # Its observed model still belongs in an otherwise empty engine catalog.
    ordered = sorted(
        [*index.sessions.values(), *index.raw_sessions.values()],
        key=lambda s: (s.updated_at or 0, s.session_key),
        reverse=True,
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
    need_ag = user.is_admin and key is None
    need_ag_wait = False
    chain = None
    if user.is_admin and key and not key.startswith("oteam:"):
        chain = await asyncio.to_thread(load_chain_for_key, services, key)
        member_keys = chain.member_keys() if chain is not None else {key}
        ag_ids = [m.partition(":")[2] for m in member_keys if m.startswith("antigravity:")]
        need_ag = bool(ag_ids)
        need_ag_wait = any(not has_cached_antigravity_session(aid) for aid in ag_ids)
    acp = await list_antigravity_sessions(wait=need_ag_wait) if need_ag else []
    # A remote history refresh can outlast a handoff. Recheck its target only.
    if need_ag_wait and key:
        chain = await asyncio.to_thread(load_chain_for_key, services, key)
    return await asyncio.to_thread(_collect, services, manager, hub, user, acp, live, key, chain)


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
    resolved_key = index.resolve_key(key)
    session = index.get(resolved_key)
    more = False
    ag_candidates: list[LocalSessionMessage] = []
    if session.provider == "oteam":
        raw_msgs, more = await asyncio.to_thread(oteam_history, services, session.native_id, 100)
        messages = [m.model_copy(update={"provider": "oteam"}) for m in raw_msgs]
    elif resolved_key in index.chains:
        chain = index.chains[resolved_key]
        member_msgs = await collect_chain_member_messages(
            index.files, index.raw_sessions, chain, session.cwd, session.updated_at
        )
        messages = assemble_chain_messages(chain, member_msgs)
        if session.provider == "antigravity":
            ag_candidates = member_msgs.get("antigravity", [])
    else:
        # Before the first switch is persisted, the live snapshot already
        # advertises the target. The root history still belongs to the original.
        origin = index.raw_sessions.get(resolved_key, session)
        ext = as_external_provider(origin.provider)
        raw_msgs = await load_provider_messages(
            index.files,
            index.raw_sessions,
            ext,
            origin.native_id,
            origin.cwd,
            origin.updated_at,
            strict=True,
        )
        messages = [m.model_copy(update={"provider": ext}) for m in raw_msgs]
        if ext == session.provider == "antigravity":
            ag_candidates = messages
    if ag_candidates:
        last_ai = next((m for m in reversed(ag_candidates) if m.role == "assistant"), None)
        if last_ai and (
            (last_ai.model and not session.model) or (last_ai.effort and not session.effort)
        ):
            session = session.model_copy(
                update={
                    "model": session.model or last_ai.model,
                    "effort": session.effort or last_ai.effort,
                }
            )
    return LocalSessionDetail(session=session, messages=messages, has_more=more)
