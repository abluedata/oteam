"""Write existing text files only in explicitly owned local workspaces."""

from __future__ import annotations

import contextlib
import os
import stat
import tempfile
import threading
from pathlib import Path

from octop.infra.bot_groups.ai_team_domain.code_sources import get_code_source_row
from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.app_directory import app_workspace_id, app_workspace_root
from octop.infra.workspaces.content_search import invalidate_search
from octop.infra.workspaces.explorer import (
    DEFAULT_WORKSPACE_ID,
    _resolve_under_root,
    _sanitize_rel_path,
    resolve_workspace_root,
)

_EDIT_LOCKS = tuple(threading.Lock() for _ in range(32))
_MAX_EDIT_BYTES = 1024 * 1024


def resolve_workspace_write_root(
    db: DatabasePool,
    user_id: int,
    workspace_id: str,
    *,
    allowed_root: str | None = None,
    octop_home: Path | None = None,
) -> Path:
    if not workspace_id or workspace_id == DEFAULT_WORKSPACE_ID:
        raise OctopError(ErrorCode.FORBIDDEN, "Workspace is read-only")
    if workspace_id == app_workspace_id(user_id) and octop_home is not None:
        return app_workspace_root(user_id, octop_home, allowed_root)
    row = get_code_source_row(db, user_id, workspace_id)
    if str(row["source_type"]) != "local_dir" or int(row["created_by"]) != user_id:
        raise OctopError(ErrorCode.FORBIDDEN, "Workspace is read-only")
    return resolve_workspace_root(db, user_id, workspace_id, allowed_root=allowed_root)


def save_workspace_text(root: Path, *, path: str, content: str, expected_content: str) -> bool:
    """Replace an existing UTF-8 file if its contents still match the editor snapshot."""
    root = root.resolve()
    rel = _sanitize_rel_path(path)
    relative = Path(rel)
    if any(part.startswith(".") for part in relative.parts):
        raise OctopError(ErrorCode.FORBIDDEN, "Protected workspace path")
    target = _resolve_under_root(root, rel)
    if target != root / relative or target == root:
        raise OctopError(ErrorCode.FORBIDDEN, "Not an editable workspace file")
    data, expected = content.encode("utf-8"), expected_content.encode("utf-8")
    if max(len(data), len(expected)) > _MAX_EDIT_BYTES or b"\0" in data + expected:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "Expected a UTF-8 text file up to 1 MB")

    with _EDIT_LOCKS[hash(target) % len(_EDIT_LOCKS)]:
        tmp: Path | None = None
        try:
            info = target.stat(follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_EDIT_BYTES:
                raise OctopError(ErrorCode.SLASH_BAD_ARGS, "Not an editable workspace file")
            if not info.st_mode & 0o222 or not os.access(target, os.W_OK):
                raise OctopError(ErrorCode.FORBIDDEN, "Workspace file is read-only")
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as stream:
                tmp = Path(stream.name)
                stream.write(data)
            tmp.chmod(stat.S_IMODE(info.st_mode) & 0o777)
            if target.resolve() != target:
                return False
            with target.open("rb") as current:
                if current.read(_MAX_EDIT_BYTES + 1) != expected:
                    return False
            # Replace the file atomically; never leave a partial write.
            os.replace(tmp, target)
            invalidate_search(root)
            return True
        except FileNotFoundError:
            return False
        except OSError as exc:
            raise OctopError(ErrorCode.FORBIDDEN, "Workspace file could not be written") from exc
        finally:
            if tmp is not None:
                with contextlib.suppress(OSError):
                    tmp.unlink(missing_ok=True)
