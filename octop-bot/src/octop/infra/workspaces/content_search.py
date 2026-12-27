"""Bounded in-memory search snapshots for local workspace explorers."""

from __future__ import annotations

import os
import stat
import sys
import threading
import weakref
from collections import deque
from collections.abc import Iterable, Iterator
from functools import lru_cache
from itertools import chain
from pathlib import Path
from time import monotonic
from typing import Any

import stringzilla as sz
from watchfiles import watch

from octop.infra.workspaces.app_directory import APP_DIRECTORY

_MAX_SEARCH_ENTRIES = 200
_MAX_SEARCH_DEPTH = 32
SKIP_SEARCH_DIRS = frozenset(
    {
        ".git",
        ".hg",
        ".svn",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        "dist",
        "build",
        ".next",
        ".nuxt",
        "target",
    }
)
# Keep the same limits and binary check as the editor's taskFileProbe.ts.
_MAX_TEXT_BYTES = 5 * 1024 * 1024
_CONTROL_BYTES = bytes([*range(7), *range(15, 27), *range(28, 32)])
_MAX_CACHE_BYTES = 64 * 1024 * 1024
_REFRESH_SECONDS = 2.0

# Metadata, lower-cased path, original text and lower-cased UTF-8.
_Row = tuple[dict[str, Any], str, str, bytes]


def _read_text(path: str, size: int) -> tuple[str, bytes]:
    if not 0 < size <= _MAX_TEXT_BYTES:
        return "", b""
    try:
        with open(path, "rb") as stream:
            data = stream.read(size + 1)
        if len(data) > _MAX_TEXT_BYTES or b"\0" in data:
            return "", b""
        sample = data[:8192]
        if len(sample.translate(None, _CONTROL_BYTES)) < len(sample) * 0.9:
            return "", b""
        text = data.decode("utf-8-sig")
        if "\r" in text:
            text = text.replace("\r\n", "\n").replace("\r", "\n")
        return text, text.lower().encode()
    except (OSError, UnicodeDecodeError):
        return "", b""


def _scan(root: Path, target: Path) -> Iterator[_Row]:
    queue = deque([(target, 0)])
    while queue:
        directory, depth = queue.popleft()
        try:
            if directory.resolve(strict=True) != directory:
                continue
            with os.scandir(directory) as scan:
                children = sorted(
                    scan, key=lambda e: (not e.is_dir(follow_symlinks=False), e.name.lower())
                )
        except (OSError, RuntimeError):
            continue
        prefix = directory.relative_to(root).as_posix()
        for child in children:
            if (
                child.name in SKIP_SEARCH_DIRS
                or child.name.casefold() == APP_DIRECTORY
                or child.is_symlink()
                or child.is_junction()
            ):
                continue
            try:
                info = child.stat(follow_symlinks=False)
            except OSError:
                continue
            is_dir = stat.S_ISDIR(info.st_mode)
            path = child.name if prefix == "." else f"{prefix}/{child.name}"
            item = {
                "name": child.name,
                "path": path,
                "is_dir": is_dir,
                "size": 0 if is_dir else info.st_size,
                "modified_ms": int(info.st_mtime * 1000),
            }
            data, lower = "", b""
            if is_dir and depth < _MAX_SEARCH_DEPTH:
                queue.append((Path(child.path), depth + 1))
            elif stat.S_ISREG(info.st_mode):
                data, lower = _read_text(child.path, info.st_size)
            yield item, path.lower(), data, lower


def _watch(
    root: Path, dirty: threading.Event, stop: threading.Event, ready: threading.Event
) -> None:
    """Monitor an open explorer for a limited time. Eviction stops the watcher."""
    deadline = monotonic() + 30
    try:
        for changes in watch(
            root,
            stop_event=stop,
            watch_filter=None,
            debounce=50,
            step=10,
            rust_timeout=100,
            yield_on_timeout=True,
        ):
            if changes:
                dirty.set()
            ready.set()
            if monotonic() >= deadline:
                break
    except (OSError, RuntimeError):
        # Some filesystems do not support notifications. Use short-lived snapshots.
        pass
    finally:
        stop.set()
        dirty.set()
        ready.set()


class _Snapshot:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.rows: list[_Row] | None = None
        self.expires = 0.0
        self.dirty = threading.Event()
        self.stop: threading.Event | None = None

    def load(self, root: Path, *, warm: bool = False) -> Iterable[_Row]:
        # Single flight per root. Never hold a global lock while doing I/O.
        with self.lock:
            if warm and (self.stop is None or self.stop.is_set()):
                ready = threading.Event()
                self.stop = threading.Event()
                weakref.finalize(self, self.stop.set)
                threading.Thread(
                    target=_watch, args=(root, self.dirty, self.stop, ready), daemon=True
                ).start()
                ready.wait(timeout=0.25)
            if not self.dirty.is_set() and monotonic() < self.expires:
                return self.rows if self.rows is not None else _scan(root, root)
            self.dirty.clear()
            self.rows = None
            rows = []
            budget = _MAX_CACHE_BYTES
            scan = _scan(root, root)
            for row in scan:
                rows.append(row)
                budget -= sys.getsizeof(row[2]) + len(row[3]) + 512 + len(row[1]) * 8
                if budget < 0:
                    # Return a single-pass iterator, never a partial snapshot.
                    self.expires = monotonic() + 30
                    return chain(rows, scan)
            self.rows = rows
            watching = self.stop is not None and not self.stop.is_set()
            self.expires = monotonic() + (30 if watching else _REFRESH_SECONDS)
            return rows


@lru_cache(maxsize=2)
def _snapshot(root: Path) -> _Snapshot:
    return _Snapshot()


def invalidate_search(root: Path) -> None:
    _snapshot(root).dirty.set()


def warm_search(root: Path) -> None:
    root = root.resolve()
    _snapshot(root).load(root, warm=True)


def _match(text: str, lower: bytes, offset: int) -> dict[str, Any]:
    # StringZilla returns a byte offset. Slice the original text at a character
    # boundary so non-ASCII matches retain their spelling and surrounding text.
    start = offset if text.isascii() else sz.utf8_count(memoryview(lower)[:offset])
    line = sz.count(lower, b"\n", 0, offset) + 1
    left = text.rfind("\n", 0, start) + 1
    prefix = text[left:start].lstrip()
    if len(prefix) > 16:
        prefix = "…" + prefix[-8:]
    snippet = prefix + text[start : start + 161].partition("\n")[0]
    return {
        "line": line,
        "preview": snippet.rstrip() if len(snippet) <= 160 else snippet[:159] + "…",
    }


def search_files(root: Path, target: Path, needle: str) -> tuple[list[dict[str, Any]], bool]:
    rows = _snapshot(root).load(root) if root == target else _scan(root, target)
    encoded = needle.encode()
    paths: list[dict[str, Any]] = []
    contents: list[dict[str, Any]] = []
    for item, path, data, lower in rows:
        path_hit = needle in path
        if not path_hit and len(paths) + len(contents) >= _MAX_SEARCH_ENTRIES:
            continue
        offset = sz.find(lower, encoded) if lower else -1
        if offset < 0 and not path_hit:
            continue
        result = item.copy()
        if offset >= 0:
            result["content_match"] = _match(data, lower, offset)
        if path_hit:
            paths.append(result)
            if len(paths) == _MAX_SEARCH_ENTRIES:
                break
        else:
            contents.append(result)
    truncated = len(paths) + len(contents) >= _MAX_SEARCH_ENTRIES
    paths.extend(contents[: _MAX_SEARCH_ENTRIES - len(paths)])
    return paths, truncated
