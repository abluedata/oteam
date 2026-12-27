"""Pin a validated file for preview and streaming downloads."""

from __future__ import annotations

import contextlib
import os
import stat
from pathlib import Path
from typing import BinaryIO

from octop.infra.errors import ErrorCode, OctopError


def open_regular_file(root: Path, target: Path) -> tuple[BinaryIO, os.stat_result]:
    """Open the resolved path once, checking the descriptor still names the same file."""
    parts = target.relative_to(root).parts

    def opener(name: str, flags: int) -> int:
        if os.name != "posix":
            return os.open(name, flags)
        # Walk the resolved path without following links swapped in after validation.
        with contextlib.ExitStack() as directories:
            parent = None
            for part in (str(root), *parts[:-1]):
                parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                directories.callback(os.close, parent)
            return os.open(parts[-1], flags | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)

    try:
        with contextlib.ExitStack() as stack:
            stream = stack.enter_context(open(target, "rb", opener=opener))
            info = os.fstat(stream.fileno())
            if (
                not stat.S_ISREG(info.st_mode)
                or target.resolve(strict=True) != target
                or not os.path.samestat(info, target.stat(follow_symlinks=False))
            ):
                raise OctopError(ErrorCode.FORBIDDEN, "Workspace file changed")
            stack.pop_all()
            return stream, info
    except (OSError, RuntimeError) as exc:
        raise OctopError(ErrorCode.FORBIDDEN, "Cannot open workspace file") from exc
