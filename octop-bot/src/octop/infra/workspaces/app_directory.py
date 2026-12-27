"""The signed-in author's private app workspace, independent of team code sources."""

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
