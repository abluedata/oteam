"""Map registered directories, linked worktrees and local agents to visible workspace IDs."""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
import time
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

from octop.i18n import tr
from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.experts.default_agent import SETUP_DEFAULT_AGENT_ID
from octop.infra.agents.settings.profile import parse_config_json
from octop.infra.agents.workspace.dir import resolve_workspace_host_path
from octop.infra.backend.resolver import resolve_agent_backend_spec
from octop.infra.bot_groups.ai_team_domain.code_sources import (
    get_code_source_row,
    list_code_sources,
)
from octop.infra.db.repos.agents import AgentRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.git import resolve_git_binary
from octop.infra.users.identity import User
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.host_dirs import assert_safe_host_path
from octop.infra.workspaces.app_directory import app_workspace_id, existing_app_workspace
from octop.infra.workspaces.explorer import (
    DEFAULT_WORKSPACE_ID,
    add_local_workspace,
    resolve_workspace_root,
)
from octop.infra.workspaces.local_sessions_types import LocalSessionWorkspaceGroup


def allowed_root(services: SharedServices, user: User) -> str | None:
    return effective_workspace_root_dir(
        services.user_policy_repo.get(user.id, POLICY_WORKSPACE_ROOT_DIR)
    )


def safe_path(raw: str, policy: str | None) -> Path:
    normalized = re.sub(r"^/([A-Za-z]:/)", r"\1", raw.replace("\\", "/"))
    if not Path(normalized).is_absolute():
        raise ValueError("Expected absolute cwd")
    return assert_safe_host_path(normalized, restrict_to_root=policy)


def ephemeral(path: Path) -> bool:
    roots = [Path(tempfile.gettempdir()).resolve()]
    if os.name == "posix":
        roots.append(Path("/tmp").resolve())
    return any(path.is_relative_to(root) for root in roots) or "/appdata/local/temp/" in (
        path.as_posix().lower() + "/"
    )


@dataclass
class Workspace:
    root: Path
    group: LocalSessionWorkspaceGroup
    reveal_path: bool = True


def local_workspace(root: Path) -> Workspace:
    digest = sha256(os.fsencode(os.path.normcase(root))).hexdigest()
    return Workspace(
        root,
        LocalSessionWorkspaceGroup(
            workspace_id=f"local-{digest}",
            workspace_name=root.name or root.as_posix(),
            workspace_path=root.as_posix(),
            is_registered=False,
        ),
    )


@lru_cache(maxsize=512)
def _trees(binary: str, root: Path, period: int) -> tuple[tuple[str, str | None], ...]:
    try:
        result = subprocess.run(
            [binary, "-C", str(root), "worktree", "list", "--porcelain", "-z"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=4,
        )
    except (OSError, subprocess.TimeoutExpired):
        return ()
    if result.returncode:
        return ()
    entries = []
    for record in os.fsdecode(result.stdout).split("\0\0"):
        fields = {}
        for field in record.split("\0"):
            name, _, value = field.partition(" ")
            fields[name] = value
        if fields.get("worktree") and "prunable" not in fields and "bare" not in fields:
            entries.append(
                (fields["worktree"], fields.get("branch", "").removeprefix("refs/heads/") or None)
            )
    return tuple(entries)


def registered_workspaces(
    services: SharedServices, user: User, policy: str | None
) -> list[Workspace]:
    sources = [(DEFAULT_WORKSPACE_ID, "Default Workspace", "", user.is_admin, False)]
    if existing_app_workspace(user.id, services.paths.root, policy):
        sources.append(
            (app_workspace_id(user.id), tr("workspace_apps.name", user.locale), "", True, True)
        )
    sources.extend(
        (
            source["source_id"],
            source["name"],
            source["location_display"],
            user.is_admin or source["source_type"] == "local_dir",
            source["source_type"] == "local_dir" and source["created_by"] == user.id,
        )
        for source in list_code_sources(services.db, user.id, is_admin=user.is_admin)
        if source["source_type"] in {"local_dir", "server_dir"}
    )
    spaces: list[Workspace] = []
    for key, name, display, reveal, can_write in sources:
        try:
            resolved = resolve_workspace_root(
                services.db,
                user.id,
                key,
                is_admin=user.is_admin,
                octop_home=services.paths.root,
                allowed_root=policy,
            )
            root = safe_path(str(resolved), policy)
        except ValueError:
            continue
        except OctopError as exc:
            if exc.code == ErrorCode.FORBIDDEN:
                continue
            if exc.code != ErrorCode.NOT_FOUND:
                raise
            # A registered directory may be offline (e.g. an unmounted drive).
            try:
                source = get_code_source_row(services.db, user.id, key)
                root = safe_path(str(source["location"]), policy)
            except (OctopError, ValueError):
                continue
        spaces.append(
            Workspace(
                root,
                LocalSessionWorkspaceGroup(
                    workspace_id=key,
                    workspace_name=name,
                    workspace_path=root.as_posix() if reveal else display,
                    can_write=can_write and root.is_dir(),
                ),
                reveal,
            )
        )
    binary = resolve_git_binary(services.config.git_binary)
    by_root = {s.root: s for s in spaces}
    for space in sorted(spaces.copy(), key=lambda s: s.group.workspace_id == DEFAULT_WORKSPACE_ID):
        if not binary or not (space.root / ".git").exists():
            continue
        for pos, (raw, branch) in enumerate(
            _trees(binary.path, space.root, int(time.monotonic() // 30))
        ):
            try:
                tree = safe_path(raw, policy)
            except ValueError:
                continue
            if tree == space.root:
                space.group.branch = branch
            elif pos and (space.root / ".git").is_dir() and tree.is_dir():
                child = by_root.get(tree)
                if child is None:
                    # Metadata in a user-writable repo cannot by itself grant access
                    # to a sibling directory. Verify that worktree's backlink.
                    if (
                        not user.is_admin
                        and not tree.is_relative_to(space.root)
                        and not _linked_to(tree, space.root)
                    ):
                        continue
                    child = local_workspace(tree)
                    child.reveal_path = space.reveal_path
                    if not child.reveal_path:
                        child.group.workspace_path = ""
                    spaces.append(child)
                    by_root[tree] = child
                child.group.is_worktree = True
                child.group.parent_workspace_id = (
                    child.group.parent_workspace_id or space.group.workspace_id
                )
                child.group.branch = branch
    return spaces


def _linked_to(tree: Path, main: Path) -> bool:
    try:
        if not (tree / ".git").is_file():
            return False
        with (tree / ".git").open(encoding="utf-8") as stream:
            line = stream.readline(8192).strip()
        if not line.startswith("gitdir: "):
            return False
        target = (tree / line.removeprefix("gitdir: ")).resolve()
        return target.parent == (main / ".git" / "worktrees").resolve()
    except (OSError, UnicodeError, ValueError):
        return False


def match_workspace(spaces: list[Workspace], cwd: Path) -> Workspace | None:
    return max(
        (s for s in spaces if cwd.is_relative_to(s.root)),
        default=None,
        key=lambda s: (len(s.root.parts), s.group.workspace_id != DEFAULT_WORKSPACE_ID),
    )


def workspace_agents(
    services: SharedServices, user: User, policy: str | None
) -> list[tuple[AgentRow, Path]]:
    if user.is_admin:
        rows = services.agent_repo.list_all(include_disabled=False)
    else:
        rows = services.agent_repo.list_by_user(user.id, include_disabled=False)
        rows.extend(
            services.agent_repo.list_shared(exclude_user_id=user.id, viewer_user_id=user.id)
        )
    agents = []
    for row in rows:
        if (
            not row.enabled
            or row.agent_id == SETUP_DEFAULT_AGENT_ID
            or row.agent_id.startswith("bridge:")
            or (
                row.user_id is not None
                and services.settings_repo.get(chief_key(row.user_id)) == row.agent_id
            )
        ):
            continue
        config = parse_config_json(row.config_json)
        try:
            if config.get("backend") is not None:
                primary = resolve_agent_backend_spec(
                    config["backend"], repo=services.storage_backend_repo
                )
                config["backend"] = primary
                while isinstance(primary, dict) and primary.get("type") == "composite":
                    primary = primary.get("default")
                if not isinstance(primary, dict) or primary.get("type") not in (
                    "local_shell",
                    "filesystem",
                ):
                    continue
            raw = config.get("workspace_dir")
            path = (
                resolve_workspace_host_path(raw, config)
                if isinstance(raw, str) and raw.strip()
                else services.paths.agent_workspace(row.agent_id)
            )
            agents.append((row, safe_path(str(path), policy)))
        except (ValueError, OSError):
            continue
    return agents


def creation_workspace(
    services: SharedServices, user: User, key: str, raw: str | None
) -> Workspace:
    policy = allowed_root(services, user)
    spaces = registered_workspaces(services, user, policy)
    for space in spaces:
        if space.group.workspace_id == key:
            if not space.root.is_dir():
                raise OctopError.localized(ErrorCode.NOT_FOUND)
            return space
    for row, cwd in workspace_agents(services, user, policy):
        if (
            cwd.is_dir()
            and (user.is_admin or row.user_id == user.id)
            and local_workspace(cwd).group.workspace_id == key
        ):
            return local_workspace(cwd)
    if raw and user.is_admin:
        try:
            path = safe_path(raw, policy)
        except ValueError as exc:
            raise OctopError.localized(ErrorCode.FORBIDDEN) from exc
        if path.is_dir():
            return local_workspace(path)
    raise OctopError.localized(ErrorCode.NOT_FOUND)


def register_selected_workspaces(
    services: SharedServices,
    user: User,
    workspace_ids: list[str],
    groups: list[LocalSessionWorkspaceGroup],
    *,
    preserve_missing: bool = False,
) -> list[str]:
    """Attach selected discovered directories and return their browsable IDs."""
    policy = allowed_root(services, user)
    registered = {
        space.root: space.group.workspace_id
        for space in registered_workspaces(services, user, policy)
        if space.group.is_registered
    }
    aliases = {local_workspace(root).group.workspace_id: key for root, key in registered.items()}
    available = {group.workspace_id: group for group in groups}
    selected: list[tuple[str, Workspace | None]] = []
    # Validate the entire selection before creating registrations.
    for key in dict.fromkeys(workspace_ids):
        if key in aliases:
            selected.append((aliases[key], None))
            continue
        group = available.get(key)
        if group is None:
            if preserve_missing:
                selected.append((key, None))
                continue
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        if group.is_registered:
            selected.append((key, None))
        else:
            selected.append((key, creation_workspace(services, user, key, group.workspace_path)))
    result = []
    for key, space in selected:
        if space is not None:
            if space.root not in registered:
                item = add_local_workspace(
                    services.db,
                    user.id,
                    location=str(space.root),
                    name=space.group.workspace_name,
                    is_admin=user.is_admin,
                    allowed_root=policy,
                )
                registered[space.root] = str(item["id"])
            key = registered[space.root]
        if key not in result:
            result.append(key)
    return result
