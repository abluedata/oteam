"""Shared team-member peer resolution across owners."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any

from octop.infra.agents.teams.service import is_team_agent
from octop.infra.db.repos.agents import AgentRow


def _clean_peer_names(raw: Sequence[str] | None) -> tuple[str, ...] | None:
    if raw is None:
        return None
    return tuple(str(item).strip().lstrip("@") for item in raw if str(item).strip())


def _request_peer_allowlist() -> tuple[str, ...] | None:
    from octop_harness.teams.team_manager import _request_team_peers  # noqa: PLC0415

    return _clean_peer_names(_request_team_peers())


def _shared_member_allowlist(
    harness_team: Any,
    *,
    exclude_agent_id: str | None,
    team_peers: Sequence[str] | None,
) -> tuple[str, ...] | None:
    """Ids a caller may pull in from outside their own account.

    ``None`` means there is no allowlist (ordinary expert). An empty tuple
    means the allowlist is present and names nobody.
    """
    config_allow = _clean_peer_names(harness_team._peer_allowlist(exclude_agent_id))
    override = _clean_peer_names(team_peers)
    if override is None:
        override = _request_peer_allowlist()
    if config_allow is None and override is None:
        return None
    if config_allow is None:
        return override
    if override is None:
        return config_allow
    allowed = set(config_allow)
    return tuple(name for name in override if name in allowed)


def _peer_viewer(user_id: str | int, load_user: Callable[[int], Any]) -> Any:
    if isinstance(user_id, int):
        uid: int | None = user_id
    elif str(user_id).isdigit():
        uid = int(user_id)
    else:
        uid = None
    row = load_user(uid) if uid is not None else None
    is_admin = (
        bool(getattr(row, "is_admin", False)) or str(getattr(row, "role", "") or "") == "admin"
    )
    viewer_id = getattr(row, "id", None) if row is not None else uid
    return SimpleNamespace(id=viewer_id, is_admin=is_admin)


def _usable_shared_entry(
    harness_team: Any,
    agent_id: str,
    *,
    exclude_agent_id: str | None,
    viewer: Any,
    load_agent: Callable[[str], AgentRow | None],
    user_may_use_member: Callable[[AgentRow, Any], bool],
    roster_visible: Callable[[Any, AgentRow, str], bool] | None = None,
) -> Any | None:
    if not agent_id or agent_id == exclude_agent_id:
        return None
    try:
        entry = harness_team._registry.get(agent_id)
    except KeyError:
        return None
    if entry.agent_id == exclude_agent_id:
        return None
    row = load_agent(entry.agent_id)
    if row is None or is_team_agent(row):
        return None
    if user_may_use_member(row, viewer):
        return entry
    if roster_visible is not None and roster_visible(viewer, row, str(exclude_agent_id or "")):
        return entry
    return None


def wire_shared_peers(
    harness_team: Any,
    *,
    load_agent: Callable[[str], AgentRow | None],
    load_user: Callable[[int], Any],
    user_may_use_member: Callable[[AgentRow, Any], bool],
    roster_visible: Callable[[Any, AgentRow, str], bool] | None = None,
) -> None:
    """Let a team allowlist see members the chatting user does not own.

    Harness ``list_peers`` and ``_resolve_peer_entry`` keep same-user peers
    only, so a host whose members were shared by someone else gets an empty
    ``agent_list`` and ``ask_agent`` rejects the dispatch. Ids on the host
    ``team_peers`` config, or on a member's request-scoped allowlist, are
    added back when the chatting user may use that expert directly, or when
    ``roster_visible`` says this team chat may run that roster member.
    """
    if harness_team is None or getattr(harness_team, "_octop_shared_member_peers", False):
        return
    original_list = getattr(harness_team, "list_peers", None)
    original_resolve = getattr(harness_team, "_resolve_peer_entry", None)
    if original_list is None or original_resolve is None:
        return

    def list_peers(
        user_id: str | int,
        *,
        exclude_agent_id: str | None = None,
        team_peers: Sequence[str] | None = None,
        **kwargs: Any,
    ) -> list[Any]:
        from octop.infra.agents.bot_workspace import is_private_bot

        peers = list(
            original_list(
                user_id,
                exclude_agent_id=exclude_agent_id,
                team_peers=team_peers,
                **kwargs,
            )
        )
        peers = [entry for entry in peers if not is_private_bot(load_agent(entry.agent_id))]
        allow = _shared_member_allowlist(
            harness_team,
            exclude_agent_id=exclude_agent_id,
            team_peers=team_peers,
        )
        if not allow:
            return peers
        seen = {str(getattr(entry, "agent_id", "")) for entry in peers}
        viewer = _peer_viewer(user_id, load_user)
        added: list[Any] = []
        for member_id in allow:
            if member_id in seen:
                continue
            entry = _usable_shared_entry(
                harness_team,
                member_id,
                exclude_agent_id=exclude_agent_id,
                viewer=viewer,
                load_agent=load_agent,
                user_may_use_member=user_may_use_member,
                roster_visible=roster_visible,
            )
            if entry is None or entry.agent_id in seen:
                continue
            added.append(entry)
            seen.add(entry.agent_id)
        if added:
            enrich = getattr(harness_team, "_apply_peer_enrich", None)
            if callable(enrich):
                enrich(added)
        peers.extend(added)
        return peers

    def resolve_peer_entry(from_agent_id: str, to_agent_id: str, user_id: str | int) -> Any:
        from octop.infra.agents.bot_workspace import is_private_bot

        if is_private_bot(load_agent(to_agent_id)):
            raise ValueError("private bot is not available as a peer")
        try:
            return original_resolve(from_agent_id, to_agent_id, user_id)
        except ValueError as exc:
            if "not owned by user" not in str(exc):
                raise
        allow = _shared_member_allowlist(
            harness_team,
            exclude_agent_id=from_agent_id,
            team_peers=None,
        )
        if not allow or to_agent_id not in allow:
            raise ValueError(f"agent {to_agent_id!r} not owned by user")
        entry = _usable_shared_entry(
            harness_team,
            to_agent_id,
            exclude_agent_id=from_agent_id,
            viewer=_peer_viewer(user_id, load_user),
            load_agent=load_agent,
            user_may_use_member=user_may_use_member,
            roster_visible=roster_visible,
        )
        if entry is None:
            raise ValueError(f"agent {to_agent_id!r} not owned by user")
        return entry

    harness_team.list_peers = list_peers
    harness_team._resolve_peer_entry = resolve_peer_entry
    harness_team._octop_shared_member_peers = True
