"""Native transcript path hints. No messages, permissions or run state are stored here."""

from __future__ import annotations

import os
import stat
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

LogFile = tuple[Path, int, int, int]
_MAX_PATHS = 32768
_MAX_DIRECTORIES = 4096


@dataclass
class LogScan:
    root: Path
    versions: dict[Path, int] = field(default_factory=dict)
    paths: dict[str, Path | None] = field(default_factory=dict)

    def add(self, sid: str, path: Path) -> None:
        # Duplicate IDs require ordinary discovery and workspace filtering.
        if sid in self.paths:
            self.paths[sid] = None
        elif len(self.paths) < _MAX_PATHS:
            self.paths[sid] = path

    def publish(self, provider: str) -> None:
        if len(self.versions) <= _MAX_DIRECTORIES:
            _SCANS[provider] = self

    def current(self, sid: str) -> LogFile | None:
        path = self.paths[sid]
        if path is None:
            return None
        try:
            for directory, version in self.versions.items():
                if directory.stat().st_mtime_ns != version:
                    return None
            # The path or an ancestor may now be a link outside this provider.
            if path.resolve(strict=True) != path or not path.is_relative_to(self.root):
                return None
            st = path.stat(follow_symlinks=False)
            if not stat.S_ISREG(st.st_mode):
                return None
            return path, st.st_mtime_ns, st.st_size, st.st_ctime_ns
        except (OSError, RuntimeError):
            return None


_SCANS: dict[str, LogScan] = {}


def direct_log(provider: str, root: Path, sid: str) -> LogFile | None:
    """Find a candidate. Callers must verify the ID and cwd inside the log."""
    previous = _SCANS.get(provider)
    if previous and previous.root == root and sid in previous.paths:
        return previous.current(sid)

    # Match provider filenames without ever treating a supplied ID as a path.
    suffix = f"{sid}.jsonl"

    def matches(name: str) -> bool:
        return (
            name == suffix
            or (provider == "codex" and name.startswith("rollout-") and name.endswith("-" + suffix))
            or (provider == "pi" and name.endswith("_" + suffix))
        )

    scan = LogScan(root)
    logs = walk_logs(root, scan.versions, matches)
    candidate = next(logs, None)
    if not candidate or next(logs, None) is not None:
        return None
    if previous and previous.root == root and previous.versions == scan.versions:
        if len(previous.paths) < _MAX_PATHS:
            previous.paths.setdefault(sid, candidate[0])
    else:
        scan.add(sid, candidate[0])
        scan.publish(provider)
    return candidate


def walk_logs(
    directory: Path, versions: dict[Path, int], matches: Callable[[str], bool] | None = None
) -> Iterator[LogFile]:
    if not directory.is_dir():
        return
    stack: list[Path] = [directory]
    seen: set[Path] = set()
    while stack:
        current = stack.pop()
        if current in seen:
            continue
        seen.add(current)
        try:
            # A second copy of a session may appear under a different date.
            versions[current] = current.stat().st_mtime_ns
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_symlink():
                            resolved = Path(entry.path).resolve()
                            if not resolved.is_relative_to(directory):
                                continue
                            if resolved.is_dir():
                                stack.append(resolved)
                            elif resolved.is_file() and entry.name.endswith(".jsonl"):
                                if matches and not matches(resolved.name):
                                    continue
                                st = resolved.stat()
                                yield (resolved, st.st_mtime_ns, st.st_size, st.st_ctime_ns)
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.name.endswith(".jsonl") and entry.is_file(follow_symlinks=False):
                            if matches and not matches(entry.name):
                                continue
                            st = entry.stat(follow_symlinks=False)
                            yield (Path(entry.path), st.st_mtime_ns, st.st_size, st.st_ctime_ns)
                    except (OSError, RuntimeError):
                        continue
        except OSError:
            continue
