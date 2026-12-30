"""The signed-in author's private app workspace, independent of team code sources."""

import os
import stat
from pathlib import Path

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.host_dirs import assert_safe_host_path
from octop.infra.utils.paths import PathLayout

APP_DIRECTORY = ".oteam-apps"


def is_app_directory(path: Path) -> bool:
    return any(part.casefold() == APP_DIRECTORY for part in path.parts)


def app_workspace_id(user_id: int) -> str:
    return f"apps-{user_id}"


def app_workspace_dir(user_id: int, octop_home: Path | None, allowed_root: str | None) -> Path:
    base = Path(allowed_root) if allowed_root else PathLayout.resolve(octop_home).root
    return base.expanduser().resolve() / APP_DIRECTORY / str(user_id)


def existing_app_workspace(
    user_id: int, octop_home: Path | None, allowed_root: str | None
) -> Path | None:
    root = app_workspace_dir(user_id, octop_home, allowed_root)
    return root if root.is_dir() and root.resolve() == root else None


def app_workspace_root(
    user_id: int, octop_home: Path | None, allowed_root: str | None, *, create: bool = False
) -> Path:
    root = app_workspace_dir(user_id, octop_home, allowed_root)
    try:
        if assert_safe_host_path(str(root), restrict_to_root=allowed_root) != root:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if create:
            root.mkdir(parents=True, exist_ok=True)
        if not root.is_dir():
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return root
    except (ValueError, OSError) as exc:
        raise OctopError.localized(ErrorCode.FORBIDDEN) from exc


_MAX_PAGE_BYTES = 1024 * 1024


def app_entry(app_id: str) -> str:
    return f"apps/{app_id}/index.html"


def validate_app_html(html: str) -> None:
    if not html.strip() or "\x00" in html or len(html.encode("utf-8")) > _MAX_PAGE_BYTES:
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_INVALID)


def create_app_draft(root: Path, app_id: str, html: str) -> None:
    """Fill one missing source file without overwriting a concurrent edit."""
    validate_app_html(html)
    target = root / app_entry(app_id)
    try:
        if target.resolve() != target:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.resolve() != target:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        with target.open("xb") as stream:
            stream.write(html.encode())
    except FileExistsError as exc:
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED) from exc
    except (OSError, RuntimeError) as exc:
        raise OctopError.localized(ErrorCode.FORBIDDEN) from exc


def read_app_draft(path: Path) -> str:
    """Read a bounded, regular app file for either the editor or an archive."""
    try:
        if path.resolve() != path:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        info = path.stat(follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        with path.open("rb") as stream:
            opened = os.fstat(stream.fileno())
            if not os.path.samestat(info, opened) or opened.st_nlink != 1:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            html = stream.read(_MAX_PAGE_BYTES + 1).decode("utf-8")
    except FileNotFoundError as exc:
        raise OctopError.localized(ErrorCode.NOT_FOUND) from exc
    except (UnicodeDecodeError, OSError, RuntimeError) as exc:
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_INVALID) from exc
    validate_app_html(html)
    return html
