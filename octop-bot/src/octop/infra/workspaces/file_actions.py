"""File-tree mutations in owned, registered local workspaces."""

from __future__ import annotations

import os
import shutil
import tempfile
import threading
from pathlib import Path
from typing import Literal

from send2trash import send2trash

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.app_directory import APP_DIRECTORY
from octop.infra.workspaces.content_search import invalidate_search

WorkspaceAction = Literal["create", "move", "copy", "trash"]
_LOCKS = tuple(threading.Lock() for _ in range(32))


def _entry(root: Path, path: str) -> Path:
    # Only canonical, visible entries. Never redirect an operation via a link.
    target = root
    for part in path.split("/"):
        if (
            not part
            or part.startswith(".")
            or part != part.strip()
            or part.endswith(".")
            or any(ch in "\\:" or ord(ch) < 32 or ord(ch) == 127 for ch in part)
        ):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        target /= part
        if target.is_symlink() or target.is_junction() or target.resolve() != target:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
    return target


def _check_children(directory: str, names: list[str]) -> set[str]:
    for name in names:
        child = Path(directory, name)
        if child.is_symlink() or child.is_junction() or name.casefold() in {".git", APP_DIRECTORY}:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
    return set()


def _copy(source: Path, destination: Path) -> None:
    # Stage beside the destination so failed copies leave no partial result.
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".oteam-") as tmp:
        staged = Path(tmp, "copy")
        if source.is_dir():
            shutil.copytree(source, staged, symlinks=True, ignore=_check_children)
        else:
            shutil.copy2(source, staged, follow_symlinks=False)
        if os.path.lexists(destination):
            raise FileExistsError
        staged.rename(destination)


def apply_workspace_action(
    root: Path, *, action: WorkspaceAction, path: str, destination: str | None = None
) -> None:
    root = root.resolve()
    try:
        with _LOCKS[hash(root) % len(_LOCKS)]:
            source = _entry(root, path)
            if action == "create":
                source.touch(exist_ok=False)
                return
            if not (source.is_dir() or source.is_file()):
                raise OctopError.localized(ErrorCode.NOT_FOUND)
            if action == "trash":
                send2trash(str(source))
                return
            target = _entry(root, destination or "")
            if target.is_relative_to(source) or (
                source.is_dir() and any(source.samefile(p) for p in target.parents if p.exists())
            ):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            if os.path.lexists(target):
                raise FileExistsError
            if action == "move":
                source.rename(target)
            elif action == "copy":
                _copy(source, target)
    except FileExistsError as exc:
        raise OctopError.localized(ErrorCode.SLASH_BAD_ARGS, status=409) from exc
    except FileNotFoundError as exc:
        raise OctopError.localized(ErrorCode.NOT_FOUND) from exc
    except OSError as exc:
        raise OctopError.localized(ErrorCode.FORBIDDEN) from exc
    finally:
        invalidate_search(root)
