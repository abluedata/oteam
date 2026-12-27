"""Domain helpers for the standalone panoramic Workspaces page."""

from __future__ import annotations

import asyncio
import contextlib
from pathlib import Path
from typing import Any, BinaryIO

from octop.i18n import tr
from octop.infra.bot_groups.ai_team_domain.code_sources import (
    create_code_source,
    delete_code_source,
    get_code_source_row,
    list_code_sources,
)
from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.git import (
    HostGitTarget,
    get_diff,
    get_status,
    resolve_git_binary,
)
from octop.infra.utils.host_dirs import (
    assert_safe_host_path,
    host_path_text,
    running_in_container,
)
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.app_directory import (
    APP_DIRECTORY,
    app_workspace_id,
    app_workspace_root,
    existing_app_workspace,
    is_app_directory,
)
from octop.infra.workspaces.content_search import (
    SKIP_SEARCH_DIRS as SKIP_SEARCH_DIRS,
)
from octop.infra.workspaces.content_search import (
    invalidate_search,
    search_files,
)
from octop.infra.workspaces.file_reader import open_regular_file

DEFAULT_WORKSPACE_ID = "default"
_MAX_FILE_BYTES = 20 * 1024 * 1024
_MAX_LIST_ENTRIES = 500
_SKIP_DIRECT_DIRS = frozenset({".git", APP_DIRECTORY})
_MEMORY_CANDIDATES: tuple[tuple[str, str], ...] = (
    ("AGENTS.md", "instruction"),
    ("CLAUDE.md", "instruction"),
    ("MEMORY.md", "memory"),
    ("SOUL.md", "memory"),
    ("README.md", "doc"),
)


def _default_workspace_root(
    *,
    octop_home: Path | None = None,
    allowed_root: str | None = None,
) -> Path:
    if allowed_root:
        cand = Path(allowed_root).expanduser().resolve()
        if cand.is_dir():
            return cand
    layout = PathLayout.resolve(octop_home)
    for candidate in (layout.root / "workspace", layout.agents_dir, layout.root):
        if candidate.is_dir():
            return candidate.resolve()
    return layout.root.resolve()


def _apply_subdir(base: Path, subdir: str) -> Path:
    clean = (subdir or "").strip().replace("\\", "/").strip("/")
    if not clean:
        return base
    cand = (base / clean).resolve()
    if cand.is_relative_to(base.resolve()) and cand.is_dir():
        return cand
    return base


def _sanitize_rel_path(raw: str) -> str:
    cleaned = (raw or "").strip().replace("\\", "/")
    if not cleaned or cleaned == ".":
        return "."
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise OctopError(ErrorCode.FORBIDDEN, "Invalid workspace path")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    cleaned = cleaned.strip("/")
    if not cleaned:
        return "."
    rel = Path(cleaned)
    if rel.drive or rel.is_absolute() or any(part in ("..", "") for part in rel.parts):
        raise OctopError(ErrorCode.FORBIDDEN, "Path escapes workspace root")
    if rel.parts and rel.parts[0] == ".git":
        raise OctopError(ErrorCode.FORBIDDEN, "Internal .git directory is not accessible")
    return rel.as_posix()


def _resolve_under_root(root: Path, rel_str: str) -> Path:
    root_resolved = root.resolve()
    target = root_resolved if rel_str == "." else (root_resolved / rel_str).resolve()
    if not target.is_relative_to(root_resolved):
        raise OctopError(ErrorCode.FORBIDDEN, "Path escapes workspace root")
    if target != root_resolved:
        relative = target.relative_to(root_resolved)
        if is_app_directory(relative):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        rel_parts = relative.parts
        if rel_parts and rel_parts[0] == ".git":
            raise OctopError(ErrorCode.FORBIDDEN, "Internal .git directory is not accessible")
    return target


def resolve_workspace_root(
    db: DatabasePool,
    caller_user_id: int,
    workspace_id: str,
    *,
    is_admin: bool = False,
    octop_home: Path | None = None,
    allowed_root: str | None = None,
) -> Path:
    """Resolve *workspace_id* to a validated host directory path."""
    ws_id = (workspace_id or "").strip()
    if not ws_id or ws_id == DEFAULT_WORKSPACE_ID:
        return _default_workspace_root(octop_home=octop_home, allowed_root=allowed_root)
    if ws_id == app_workspace_id(caller_user_id):
        return app_workspace_root(caller_user_id, octop_home, allowed_root)

    row = get_code_source_row(db, caller_user_id, ws_id)
    source_type = str(row["source_type"] or "")
    if source_type not in {"local_dir", "server_dir"}:
        raise OctopError(
            ErrorCode.SLASH_BAD_ARGS,
            "Only local or server directory workspaces can be browsed directly",
        )
    if source_type == "server_dir" and not is_admin:
        # Allowed if user can see the code source, still verify path safety.
        pass
    location = str(row["location"] or "").strip()
    if not location:
        raise OctopError(ErrorCode.NOT_FOUND, "Workspace directory path is empty")
    try:
        resolved = assert_safe_host_path(
            location,
            restrict_to_home=False,
            restrict_to_root=allowed_root,
        )
    except ValueError as exc:
        raise OctopError(ErrorCode.FORBIDDEN, str(exc)) from exc
    if not resolved.is_dir():
        raise OctopError(ErrorCode.NOT_FOUND, "Workspace directory does not exist")
    subdir = str(row["subdirectory"] or "")
    root = _apply_subdir(resolved, subdir)
    if is_app_directory(root):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return root


def _read_git_branch(root: Path) -> tuple[bool, str | None]:
    """Read `.git/HEAD` directly so workspace listing never spawns `git status`."""
    git_entry = root / ".git"
    if not git_entry.exists():
        return False, None
    head_path = git_entry / "HEAD"
    if git_entry.is_file():
        with contextlib.suppress(OSError):
            line = git_entry.read_text(encoding="utf-8", errors="replace").splitlines()[0].strip()
            if line.startswith("gitdir:"):
                target = Path(line[7:].strip())
                if not target.is_absolute():
                    target = (root / target).resolve()
                head_path = target / "HEAD"
    with contextlib.suppress(OSError, IndexError):
        head = head_path.read_text(encoding="utf-8", errors="replace").strip()
        prefix = "ref: refs/heads/"
        if head.startswith(prefix):
            return True, head[len(prefix) :] or None
    return True, None


def _probe_git_summary(root: Path) -> tuple[bool, str | None, int]:
    is_repo, branch = _read_git_branch(root)
    return is_repo, branch, 0


async def list_workspaces_async(
    db: DatabasePool,
    caller_user_id: int,
    *,
    is_admin: bool = False,
    octop_home: Path | None = None,
    allowed_root: str | None = None,
    configured_git: str | None = None,
    locale: str = "en",
) -> dict[str, Any]:
    """List Default Workspace plus all user-accessible local/server workspaces."""
    from .delegation import authorized_workspaces

    grants = await asyncio.to_thread(authorized_workspaces, db, caller_user_id)
    delegated = {g.workspace_id for g in grants}
    default_root = _default_workspace_root(octop_home=octop_home, allowed_root=allowed_root)
    raw_sources = await asyncio.to_thread(
        list_code_sources,
        db,
        caller_user_id,
        is_admin=is_admin,
    )
    dir_sources = [
        item
        for item in raw_sources
        if str(item.get("source_type") or "") in {"local_dir", "server_dir"}
    ]

    git_bin = await asyncio.to_thread(resolve_git_binary, configured_git)
    items: list[dict[str, Any]] = []

    def_is_repo, def_branch, def_changed = await asyncio.to_thread(_probe_git_summary, default_root)
    items.append(
        {
            "id": DEFAULT_WORKSPACE_ID,
            "name": "Default Workspace",
            "display_path": "Default Workspace",
            "root_path": host_path_text(default_root) if is_admin else "",
            "kind": "default",
            "is_git_repo": def_is_repo,
            "branch": def_branch,
            "changed_count": def_changed,
            "exists": default_root.is_dir(),
            "can_remove": False,
        }
    )

    seen_paths: set[str] = {str(default_root).lower()}
    app_dir = await asyncio.to_thread(
        existing_app_workspace, caller_user_id, octop_home, allowed_root
    )
    if app_dir is not None:
        items.append(
            {
                "id": app_workspace_id(caller_user_id),
                "name": tr("workspace_apps.name", locale),
                "display_path": app_dir.as_posix(),
                "root_path": app_dir.as_posix(),
                "kind": "local_dir",
                "is_git_repo": False,
                "can_write": True,
                "can_remove": False,
            }
        )
        seen_paths.add(str(app_dir).lower())
    for src in dir_sources:
        raw_loc = str(src.get("location") or "").strip()
        sub = str(src.get("subdirectory") or "").strip()
        resolved_dir: Path | None = None
        if raw_loc:
            with contextlib.suppress(Exception):
                cand = assert_safe_host_path(
                    raw_loc,
                    restrict_to_home=False,
                    restrict_to_root=allowed_root,
                )
                if cand.is_dir():
                    resolved_dir = _apply_subdir(cand, sub)
        if resolved_dir is not None:
            if is_app_directory(resolved_dir):
                continue
            norm_key = str(resolved_dir).lower()
            if norm_key in seen_paths:
                continue
            seen_paths.add(norm_key)
        is_repo, branch, changed = (
            await asyncio.to_thread(_probe_git_summary, resolved_dir)
            if resolved_dir is not None
            else (False, None, 0)
        )
        owned = src["source_type"] == "local_dir" and src["created_by"] == caller_user_id
        items.append(
            {
                "id": str(src["source_id"]),
                "name": str(src["name"]),
                "display_path": str(src.get("location_display") or raw_loc),
                "root_path": host_path_text(resolved_dir) if resolved_dir else raw_loc,
                "kind": str(src["source_type"]),
                "is_git_repo": is_repo,
                "branch": branch or (str(src.get("default_branch") or "") or None),
                "changed_count": changed,
                "exists": resolved_dir is not None,
                "can_remove": bool(src.get("can_manage")),
                "can_delegate": owned,
                "can_write": owned and resolved_dir is not None,
                "delegated": str(src["source_id"]) in delegated,
            }
        )

    return {
        "items": items,
        "capabilities": {
            "is_admin": is_admin,
            "in_container": running_in_container(),
            "git_available": git_bin is not None,
            "workspace_root_dir": allowed_root,
        },
    }


def add_local_workspace(
    db: DatabasePool,
    caller_user_id: int,
    *,
    location: str,
    name: str = "",
    is_admin: bool = False,
    allowed_root: str | None = None,
) -> dict[str, Any]:
    """Register a local host folder as a reusable workspace."""
    if is_app_directory(Path(location)):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    created = create_code_source(
        db,
        caller_user_id,
        name=name,
        source_type="local_dir",
        location=location,
        is_admin=is_admin,
        allowed_root=allowed_root,
    )
    return {
        "id": str(created["source_id"]),
        "name": str(created["name"]),
        "display_path": str(created.get("location_display") or created.get("location") or ""),
        "root_path": str(created.get("location") or ""),
        "kind": str(created["source_type"]),
        "is_git_repo": False,
        "branch": None,
        "changed_count": 0,
        "exists": True,
        "can_remove": True,
        "can_delegate": True,
        "can_write": True,
    }


def remove_local_workspace(
    db: DatabasePool,
    caller_user_id: int,
    workspace_id: str,
    *,
    is_admin: bool = False,
) -> dict[str, Any]:
    """Unregister a custom local workspace (never deletes host files on disk)."""
    if not workspace_id or workspace_id == DEFAULT_WORKSPACE_ID:
        raise OctopError(ErrorCode.FORBIDDEN, "Default workspace cannot be removed")
    res = delete_code_source(db, caller_user_id, workspace_id, is_admin=is_admin)
    return {"deleted": bool(res.get("deleted")), "workspace_id": workspace_id}


def _entry_dict(root_resolved: Path, child: Path) -> dict[str, Any] | None:
    try:
        resolved = child.resolve()
        if not resolved.is_relative_to(root_resolved) or is_app_directory(
            resolved.relative_to(root_resolved)
        ):
            return None
        st = child.stat()
    except OSError:
        return None
    is_dir = child.is_dir()
    rel_posix = child.relative_to(root_resolved).as_posix()
    return {
        "name": child.name,
        "path": rel_posix,
        "is_dir": is_dir,
        "size": 0 if is_dir else int(st.st_size),
        "modified_ms": int(st.st_mtime * 1000),
    }


def list_workspace_files(
    root: Path,
    *,
    path: str = ".",
    query: str = "",
) -> dict[str, Any]:
    """List directory children or search relative paths and text within the workspace."""
    rel = _sanitize_rel_path(path)
    root_resolved = root.resolve()
    target = _resolve_under_root(root_resolved, rel)
    if not target.is_dir():
        raise OctopError(ErrorCode.NOT_FOUND, f"Directory not found: {rel}")

    needle = (query or "").strip().lower()
    entries: list[dict[str, Any]] = []
    truncated = False

    if not needle:
        with contextlib.suppress(OSError):
            children = sorted(
                target.iterdir(),
                key=lambda p: (not p.is_dir(), p.name.lower()),
            )
            for child in children:
                if child.name.casefold() in _SKIP_DIRECT_DIRS:
                    continue
                item = _entry_dict(root_resolved, child)
                if item is None:
                    continue
                entries.append(item)
                if len(entries) >= _MAX_LIST_ENTRIES:
                    truncated = True
                    break
        return {"path": rel, "query": "", "entries": entries, "truncated": truncated}

    entries, truncated = search_files(root_resolved, target, needle)
    return {"path": rel, "query": query.strip(), "entries": entries, "truncated": truncated}


def create_workspace_subfolder(
    root: Path,
    *,
    parent_path: str = ".",
    name: str,
) -> dict[str, Any]:
    """Create a new subfolder inside an authorized workspace."""
    folder_name = (name or "").strip()
    if (
        not folder_name
        or folder_name in {".", ".."}
        or folder_name.casefold() in _SKIP_DIRECT_DIRS
        or "/" in folder_name
        or "\\" in folder_name
        or ":" in folder_name
        or any(ord(ch) < 32 or ord(ch) == 127 for ch in folder_name)
    ):
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "Invalid folder name")

    rel_parent = _sanitize_rel_path(parent_path)
    root_resolved = root.resolve()
    parent_dir = _resolve_under_root(root_resolved, rel_parent)
    if not parent_dir.is_dir():
        raise OctopError(ErrorCode.NOT_FOUND, "Parent directory does not exist")

    new_dir = (parent_dir / folder_name).resolve()
    if not new_dir.is_relative_to(root_resolved):
        raise OctopError(ErrorCode.FORBIDDEN, "Path escapes workspace root")
    if new_dir.exists():
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"Folder already exists: {folder_name}")
    try:
        new_dir.mkdir(parents=False, exist_ok=False)
    except OSError as exc:
        raise OctopError(ErrorCode.INTERNAL_ERROR, f"Failed to create folder: {exc}") from exc

    invalidate_search(root_resolved)
    item = _entry_dict(root_resolved, new_dir)
    if item is None:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "Failed to inspect created folder")
    return item


def open_workspace_file(root: Path, *, path: str) -> tuple[str, BinaryIO, str, int, int]:
    """Open a regular file once. The caller owns the returned stream."""
    rel = _sanitize_rel_path(path)
    if rel == ".":
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "Cannot read a directory as a file")
    # resolve_workspace_root already authorized a canonical path. Resolving
    # it again as the trust boundary would follow a replaced workspace root.
    root = root.absolute()
    try:
        target = _resolve_under_root(root, rel)
        parts = target.relative_to(root).parts
    except (OSError, RuntimeError, ValueError) as exc:
        raise OctopError(ErrorCode.FORBIDDEN, "Invalid workspace path") from exc
    if any(part.casefold() == ".git" for part in (*Path(rel).parts, *parts)):
        raise OctopError(ErrorCode.FORBIDDEN, "Internal .git directory is not accessible")
    if not target.is_file():
        raise OctopError(ErrorCode.NOT_FOUND, f"File not found: {rel}")

    stream, info = open_regular_file(root, target)
    return target.name, stream, rel, info.st_size, int(info.st_mtime * 1000)


def read_workspace_file(root: Path, *, path: str) -> tuple[str, bytes, str, int, int]:
    """Read a bounded preview even if the file grows after it is opened."""
    name, stream, rel, size, modified_ms = open_workspace_file(root, path=path)
    with stream:
        if size > _MAX_FILE_BYTES:
            raise OctopError(
                ErrorCode.SLASH_BAD_ARGS,
                f"File exceeds preview size limit ({_MAX_FILE_BYTES // (1024 * 1024)} MB)",
            )
        try:
            data = stream.read(size)
        except OSError as exc:
            raise OctopError(ErrorCode.FORBIDDEN, "Cannot read workspace file") from exc
    return name, data, rel, len(data), modified_ms


def list_workspace_memories(root: Path) -> list[dict[str, Any]]:
    """Collect workspace-level instruction & memory documents."""
    root_resolved = root.resolve()
    items: list[dict[str, Any]] = []
    seen: set[str] = set()

    for rel_name, category in _MEMORY_CANDIDATES:
        cand = root_resolved / rel_name
        if cand.is_file():
            entry = _entry_dict(root_resolved, cand)
            if entry is not None:
                entry["category"] = category
                items.append(entry)
                seen.add(str(entry["path"]).lower())

    octop_dir = root_resolved / ".octop"
    if octop_dir.is_dir():
        with contextlib.suppress(OSError):
            for child in sorted(octop_dir.iterdir(), key=lambda p: p.name.lower()):
                if not child.is_file() or child.suffix.lower() not in {".md", ".txt", ".json"}:
                    continue
                entry = _entry_dict(root_resolved, child)
                if entry is None:
                    continue
                key = str(entry["path"]).lower()
                if key in seen:
                    continue
                entry["category"] = "memory"
                items.append(entry)
                seen.add(key)
                if len(items) >= 30:
                    break

    return items


async def get_workspace_git_status_async(
    root: Path,
    configured_git: str | None = None,
) -> dict[str, Any]:
    """Return Git status snapshot for a standalone workspace directory."""
    binary = await asyncio.to_thread(resolve_git_binary, configured_git)
    target = HostGitTarget(root, binary)
    snap = await get_status(target)
    return {
        "is_repo": snap.is_repo,
        "git_available": snap.git_available,
        "branch": snap.branch,
        "upstream": snap.upstream,
        "ahead": snap.ahead,
        "behind": snap.behind,
        "head_short": snap.head_short,
        "added": snap.added,
        "removed": snap.removed,
        "files": [
            {
                "path": f.path,
                "status": f.status,
                "staged": f.staged,
                "added": f.added,
                "removed": f.removed,
                "orig_path": f.orig_path,
            }
            for f in snap.files
        ],
    }


async def get_workspace_git_diff_async(
    root: Path,
    *,
    path: str,
    staged: bool = False,
    configured_git: str | None = None,
) -> dict[str, object]:
    """Return unified diff for one changed file in a standalone workspace."""
    binary = await asyncio.to_thread(resolve_git_binary, configured_git)
    target = HostGitTarget(root, binary)
    result = await get_diff(target, path, staged=staged)
    diff_text = str(result.get("diff") or "")
    is_binary = any(
        line.startswith(("Binary files ", "GIT binary patch")) for line in diff_text.splitlines()
    )
    return {
        "path": str(result.get("path") or path),
        "staged": bool(staged),
        "diff": diff_text,
        "truncated": bool(result.get("truncated")),
        "binary": is_binary,
    }
