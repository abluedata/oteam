"""Per-user session visibility and explicit workspace selections."""

from __future__ import annotations

import json

from octop.infra.db.services import SharedServices
from octop.infra.users.identity import User
from octop.infra.workspaces.local_sessions_types import (
    PROVIDER_LABELS,
    LocalSessionInitState,
    LocalSessionProvider,
)

_INIT_SETTINGS_PREFIX = "local_sessions_init:"


def init_key(user: User) -> str:
    return f"{_INIT_SETTINGS_PREFIX}{user.id}"


def load_init_state(services: SharedServices, user: User) -> LocalSessionInitState:
    raw = services.settings_repo.get(init_key(user))
    if not raw:
        return LocalSessionInitState(initialized=False)
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or not data.get("initialized"):
            return LocalSessionInitState(initialized=False)
        providers = [p for p in data.get("providers", []) if p in PROVIDER_LABELS]
        workspace_ids = [str(w) for w in data.get("workspace_ids", []) if w]
        return LocalSessionInitState(
            initialized=True,
            selected_providers=providers,
            selected_workspace_ids=workspace_ids,
            visible_only_ids=[str(w) for w in data.get("visible_only_ids", []) if w],
        )
    except (ValueError, TypeError):
        return LocalSessionInitState(initialized=False)


def save_init_state(
    services: SharedServices,
    user: User,
    *,
    providers: list[LocalSessionProvider],
    workspace_ids: list[str],
    visible_only_ids: list[str] | None = None,
) -> LocalSessionInitState:
    dedup_providers = list(dict.fromkeys(p for p in providers if p in PROVIDER_LABELS))
    dedup_workspaces = list(dict.fromkeys(w for w in workspace_ids if w))
    payload = {
        "initialized": True,
        "providers": dedup_providers,
        "workspace_ids": dedup_workspaces,
        "visible_only_ids": visible_only_ids or [],
    }
    services.settings_repo.set(init_key(user), json.dumps(payload, ensure_ascii=False))
    return LocalSessionInitState(
        initialized=True,
        selected_providers=dedup_providers,
        selected_workspace_ids=dedup_workspaces,
        visible_only_ids=visible_only_ids or [],
    )


def show_workspace(services: SharedServices, user: User, workspace_id: str) -> None:
    if not workspace_id:
        return
    state = load_init_state(services, user)
    if workspace_id in state.selected_workspace_ids or workspace_id in state.visible_only_ids:
        return
    save_init_state(
        services,
        user,
        providers=state.selected_providers,
        workspace_ids=state.selected_workspace_ids,
        visible_only_ids=[*state.visible_only_ids, workspace_id],
    )


def select_created_session_workspace(
    services: SharedServices, user: User, workspace_id: str | None
) -> None:
    if not workspace_id:
        return
    state = load_init_state(services, user)
    if workspace_id in state.selected_workspace_ids or workspace_id in state.visible_only_ids:
        return
    save_init_state(
        services,
        user,
        providers=state.selected_providers,
        workspace_ids=[*state.selected_workspace_ids, workspace_id],
        visible_only_ids=state.visible_only_ids,
    )
