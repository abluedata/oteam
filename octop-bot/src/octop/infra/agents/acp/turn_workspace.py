"""Build managed ACP workspace scopes and prompt notes."""

from __future__ import annotations

from typing import Any


def team_workspace_note(
    manager: Any,
    cfg: dict[str, Any],
    locale: str,
    *,
    deliver: bool,
) -> tuple[str, str] | None:
    """URL and prompt note for the host workspace, or ``None`` when unset."""
    from octop.infra.agents.acp.team_workspace_mcp import (
        TeamWorkspaceScope,
        retain_team_workspace_scope,
    )
    from octop.infra.agents.teams.file_target import (
        BRIDGE_TARGET_KEY,
        DIR_KEY,
        HOST_KEY,
        MEMBER_KEY,
        MOUNTS_KEY,
        capability_enabled,
        file_target_briefing,
    )
    from octop.infra.connectors.builder import team_workspace_mcp_url

    directory = cfg.get(DIR_KEY)
    if not isinstance(directory, str) or not directory.strip():
        return None
    execute = capability_enabled(cfg, "execute")
    bridge_id = cfg.get(BRIDGE_TARGET_KEY)
    host_id = cfg.get(HOST_KEY)
    member_id = cfg.get(MEMBER_KEY)
    raw_mounts = cfg.get(MOUNTS_KEY)
    mounts = (
        tuple(str(item).strip() for item in raw_mounts if isinstance(item, str) and item.strip())
        if isinstance(raw_mounts, list)
        else ()
    )
    member = member_id.strip() if isinstance(member_id, str) else ""
    local = isinstance(bridge_id, str) and bool(bridge_id.strip())
    if local:
        scope = TeamWorkspaceScope(
            host_agent_id="",
            directory=directory.strip(),
            execute=execute,
            bridge_target_id=str(bridge_id).strip(),
            deliver=deliver,
            member_agent_id=member,
            mounts=mounts,
        )
    elif isinstance(host_id, str) and host_id.strip():
        scope = TeamWorkspaceScope(
            host_agent_id=host_id.strip(),
            directory=directory.strip(),
            execute=execute,
            deliver=deliver,
            member_agent_id=member,
            mounts=mounts,
        )
    else:
        return None
    token = retain_team_workspace_scope(scope)
    url = team_workspace_mcp_url(config=manager._config, token=token)
    if not url:
        return None
    return url, file_target_briefing(
        locale,
        directory.strip(),
        execute=execute,
        managed=True,
        local=local,
        deliver=deliver,
        mounts=list(mounts),
    )


def shared_chief_workspace_note(
    manager: Any,
    *,
    agent_id: str,
    user_id: int,
    locale: str,
    deliver: bool,
    thread_id: str,
) -> tuple[str, str] | None:
    from octop.infra.agents.acp import smart_approval
    from octop.infra.agents.acp.team_workspace_mcp import (
        TeamWorkspaceScope,
        retain_team_workspace_scope,
    )
    from octop.infra.agents.bot_workspace import chief_key, shared_workspaces_for_user
    from octop.infra.connectors.builder import team_workspace_mcp_url

    repos = getattr(manager, "_repos", None)
    settings_repo = getattr(repos, "settings_repo", None)
    if settings_repo is None or settings_repo.get(chief_key(user_id)) != agent_id:
        return None
    shared = shared_workspaces_for_user(manager, user_id, exclude_agent_id=agent_id)
    if not shared:
        smart_approval.prepare_shared_roots(thread_id, ())
        return None
    mounts = tuple(path for _, path in shared)
    smart_approval.prepare_shared_roots(thread_id, mounts)
    resolve = getattr(manager, "resolve_workspace_dir", None)
    own_dir = (
        str(resolve(agent_id, persist_if_missing=False).resolve()) if callable(resolve) else ""
    )
    scope = TeamWorkspaceScope(
        host_agent_id=agent_id,
        directory=own_dir or mounts[0],
        execute=False,
        deliver=deliver,
        mounts=mounts,
        shared_owners=tuple((path, aid) for aid, path in shared),
    )
    token = retain_team_workspace_scope(scope)
    url = team_workspace_mcp_url(config=manager._config, token=token)
    joined = "、".join(mounts) if locale.lower().startswith("zh") else ", ".join(mounts)
    note = (
        f"共享工作区目录（请优先使用 octop-team-workspace 的 ls/read_file/glob/grep 工具直接读取与排查，无需越界授权）：{joined}"
        if locale.lower().startswith("zh")
        else (
            "Shared workspaces (use octop-team-workspace ls/read_file/glob/grep directly "
            f"without out-of-bounds approval): {joined}"
        )
    )
    if not url:
        return None
    return url, note
