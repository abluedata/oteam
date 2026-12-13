"""Confine repository mutations to a bound directory and stage replacements on its filesystem."""

from __future__ import annotations

import hashlib
import os
import stat
import sys
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import BinaryIO, Literal
from uuid import uuid4


class InvalidRepoPath(ValueError):
    pass


def relative_path(raw: str) -> Path:
    parts = raw.replace("\\", "/").split("/")
    if (
        not parts[0]
        or not parts[-1]
        or any(
            part == ".."
            or part.casefold() == ".git"
            or part.endswith((" ", "."))
            or PureWindowsPath(part).is_reserved()
            or any(ch in '<>:"|?*' or ord(ch) < 32 for ch in part)
            for part in parts
            if part not in ("", ".")
        )
    ):
        raise InvalidRepoPath
    path = Path(*parts)
    if not path.parts:
        raise InvalidRepoPath
    return path


def repo_target(location: str, subdirectory: str, path: Path) -> tuple[Path, Path]:
    try:
        base = Path(location)
        # Code-source registration stores the resolved absolute directory. A later
        # junction or symlink replacing it must not redirect the original grant.
        if not base.is_absolute() or base != base.resolve(strict=True):
            raise InvalidRepoPath
        root = (base / relative_path(subdirectory)).resolve(strict=True) if subdirectory else base
        if not root.is_relative_to(base) or not root.is_dir():
            raise InvalidRepoPath
        target = (root / path).resolve()
        relative = target.relative_to(root)
        # Check canonical components too, including aliases to .git on Windows.
        relative_path(target.relative_to(base).as_posix())
        relative_path(relative.as_posix())
        if target.exists() and not target.is_file():
            raise InvalidRepoPath
        if any(
            parent.exists() and not parent.is_dir()
            for parent in target.parents
            if parent.is_relative_to(root)
        ):
            raise InvalidRepoPath
        return base, target.relative_to(base)
    except (OSError, RuntimeError, ValueError) as exc:
        raise InvalidRepoPath from exc


@contextmanager
def _parent(root: Path, relative: Path, *, create: bool) -> Iterator[tuple[Path, int | None]]:
    """Anchor each directory before descending, including newly created parents."""
    with ExitStack() as stack:
        if sys.platform == "win32":
            import _winapi

            directory = root
            for part in ("", *relative.parent.parts):
                directory /= part
                if part and create:
                    directory.mkdir(exist_ok=True)
                # OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT. Denying write/delete
                # sharing pins the directory entry and prevents reparse-point retargeting.
                handle = _winapi.CreateFile(str(directory), 0, 1, 0, 3, 0x02200000, 0)
                stack.callback(_winapi.CloseHandle, handle)
                info = directory.lstat()
                if (
                    not stat.S_ISDIR(info.st_mode)
                    or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                ):
                    raise InvalidRepoPath
            yield directory / relative.name, None
        else:
            flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
            fd = os.open(root, flags)
            stack.callback(os.close, fd)
            for part in relative.parent.parts:
                if create:
                    with suppress(FileExistsError):
                        os.mkdir(part, dir_fd=fd)
                fd = os.open(part, flags, dir_fd=fd)
                stack.callback(os.close, fd)
            yield Path(relative.name), fd


def _original(name: Path, directory: int | None) -> BinaryIO | None:
    try:
        info = os.stat(name, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise InvalidRepoPath
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    if sys.platform != "win32":
        flags |= os.O_NOFOLLOW | os.O_NONBLOCK
    stream = os.fdopen(os.open(name, flags, dir_fd=directory), "rb")
    if not os.path.samestat(info, os.fstat(stream.fileno())):
        stream.close()
        raise InvalidRepoPath
    return stream


@dataclass(frozen=True)
class FileChange:
    before_sha256: str
    after_sha256: str
    bytes_written: int


@contextmanager
def apply_change(
    root: Path, path: Path, operation: Literal["create", "update", "delete"], content: str
) -> Iterator[FileChange]:
    """Retain the original directory entry until the caller commits the manifest."""
    delete = operation == "delete"
    with ExitStack() as stack:
        try:
            name, directory = stack.enter_context(_parent(root, path, create=not delete))
            original = _original(name, directory)
        except FileNotFoundError:
            if not delete:
                raise
            yield FileChange("", "", 0)
            return
        before = ""
        mode = 0o666
        if original is not None:
            with original:
                mode = stat.S_IMODE(os.fstat(original.fileno()).st_mode)
                digest = hashlib.sha256()
                while chunk := original.read(128 * 1024):
                    digest.update(chunk)
                before = digest.hexdigest()
        if operation == "create" and before:
            raise FileExistsError
        temp = name.with_name(f".oteam-{uuid4().hex}")
        data = b"" if delete else content.encode("utf-8")
        if not delete:
            fd = os.open(
                temp,
                os.O_WRONLY | os.O_EXCL | os.O_CREAT | getattr(os, "O_BINARY", 0),
                mode & 0o777,
                dir_fd=directory,
            )
            stack.callback(_remove_if_present, temp, directory)
            with os.fdopen(fd, "wb") as stream:
                if before and sys.platform != "win32":
                    os.fchmod(stream.fileno(), mode & 0o777)
                stream.write(data)
        backup = name.with_name(f".oteam-{uuid4().hex}") if before else None
        if backup is not None:
            os.replace(name, backup, src_dir_fd=directory, dst_dir_fd=directory)
        published = False
        try:
            if not delete:
                if operation == "create" and sys.platform != "win32":
                    os.link(temp, name, src_dir_fd=directory, dst_dir_fd=directory)
                elif operation == "create":
                    os.rename(temp, name)
                else:
                    os.replace(temp, name, src_dir_fd=directory, dst_dir_fd=directory)
                published = True
            yield FileChange(before, "" if delete else hashlib.sha256(data).hexdigest(), len(data))
        except BaseException:
            if backup is not None:
                os.replace(backup, name, src_dir_fd=directory, dst_dir_fd=directory)
            elif published:
                os.unlink(name, dir_fd=directory)
            raise
        else:
            if backup is not None:
                os.unlink(backup, dir_fd=directory)


def _remove_if_present(name: Path, directory: int | None) -> None:
    with suppress(FileNotFoundError):
        os.unlink(name, dir_fd=directory)
