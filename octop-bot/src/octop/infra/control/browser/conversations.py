"""Resolve an ego-lite conversation from persisted Oteam thread relationships."""

from __future__ import annotations

from typing import Any

from octop_harness.teams.util import derive_peer_thread_id

from octop.infra.agents.bot_workspace import is_private_bot
from octop.infra.agents.builtin_skills import effective_skills_disabled
from octop.infra.control.browser.bindings import Scope
from octop.infra.gateway.threads import ThreadRegistry


def owned_agent(row: Any, uid: int, *, team: bool = False) -> bool:
    return bool(
        row
        and row.user_id == uid
        and row.enabled
        and not row.is_shared
        and not row.agent_id.startswith("bridge:")
        and (row.kind in {"expert", "managed"} or (team and row.kind == "team"))
    )


def skill_enabled(manager: Any, aid: str) -> bool:
    return "ego-browser" not in effective_skills_disabled(manager.get_config(aid))


def conversation_root(manager: Any, scope: Scope) -> Scope | None:
    """Only a private dashboard DM or a verified ask_agent child has a browser."""
    uid, aid, tid = scope
    repos = manager._repos
    key = repos.browser_access.private_session(*scope)
    if not isinstance(key, str) or not key:
        return None
    row = manager.get_row(aid)
    if not owned_agent(row, uid, team=True):
        return None
    chat = key.split(":", 3)[-1]
    kind, _, parent_tid = chat.partition(":")
    if kind not in {"team", "peer"}:
        return scope if key == ThreadRegistry.dashboard_key(agent_id=aid, user_id=uid) else None
    if (
        not parent_tid
        or row.kind == "team"
        or is_private_bot(row)
        or tid != derive_peer_thread_id(parent_tid, aid)
    ):
        return None
    parent = repos.thread_repo.get(parent_tid)
    if not parent or parent.agent_id == aid:
        return None
    root = (uid, parent.agent_id, parent_tid)
    parent_key = repos.browser_access.private_session(*root)
    if parent_key != ThreadRegistry.dashboard_key(agent_id=parent.agent_id, user_id=uid):
        return None
    host = manager.get_row(parent.agent_id)
    if not owned_agent(host, uid, team=True) or is_private_bot(host):
        return None
    group = host.kind == "team"
    if group and aid not in manager.teams.member_ids(parent.agent_id):
        return None
    expected = ThreadRegistry.peer_room_session_key(
        parent_key, aid, room_thread_id=parent_tid, group=group
    )
    return root if key == expected else None
