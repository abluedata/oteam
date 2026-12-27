"""Rotating file logging helpers and handler lifecycle for OctopServer."""

from __future__ import annotations

import gzip
import logging
import os
import re
import shutil
import time
from collections.abc import Iterator
from contextlib import suppress
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path

# Default 100 MiB per active log file before size-triggered rollover (in addition to daily).
DEFAULT_LOG_MAX_BYTES = 100 * 1024 * 1024
DEFAULT_LOG_RETENTION_DAYS = 14


class SizeTimedRotatingFileHandler(TimedRotatingFileHandler):
    """Daily rotation with an optional per-file byte cap (whichever triggers first)."""

    def __init__(
        self,
        filename: str | os.PathLike[str],
        *,
        max_bytes: int = 0,
        compress_rotated: bool = True,
        **kwargs: object,
    ) -> None:
        super().__init__(filename, **kwargs)  # type: ignore[arg-type]
        self.max_bytes = max(0, max_bytes)
        self.compress_rotated = compress_rotated

    def shouldRollover(self, record: logging.LogRecord) -> bool:
        if super().shouldRollover(record):
            return True
        if self.max_bytes <= 0:
            return False
        if self.stream is None:
            self.stream = self._open()
        self.stream.flush()
        return self.stream.tell() >= self.max_bytes

    def rotate(self, source: str, dest: str) -> None:
        super().rotate(source, dest)
        if self.compress_rotated:
            # logrotate delaycompress: leave this cycle's dest plain; gzip prior plains.
            delaycompress_rotated_logs(Path(dest).parent, enabled=True, keep=Path(dest))

    def rotation_filename(self, default_name: str) -> str:
        """Place the date before ``.log``, and avoid clobbering an existing backup.

        A second size-triggered roll the same day becomes ``octop.YYYY-MM-DD.log.001``.
        """
        named = super().rotation_filename(default_name)
        if not os.path.exists(named) and not os.path.exists(f"{named}.gz"):
            return named
        index = 1
        while True:
            candidate = f"{named}.{index:03d}"
            if not os.path.exists(candidate) and not os.path.exists(f"{candidate}.gz"):
                return candidate
            index += 1


def _dated_log_namer(default_name: str) -> str:
    """Turn ``octop.log.2026-10-16`` into ``octop.2026-10-16.log``."""
    directory, filename = os.path.split(default_name)
    if "." not in filename:
        return default_name
    base, date = filename.rsplit(".", 1)
    stem, ext = os.path.splitext(base)
    if not ext or not date:
        return default_name
    renamed = f"{stem}.{date}{ext}"
    return os.path.join(directory, renamed) if directory else renamed


# ``octop.log.2026-10-16``, ``octop.log.2026-10-16-001``, and their ``.gz`` forms.
_LEGACY_ROTATED_LOG = re.compile(r"^octop\.log\.(\d{4}-\d{2}-\d{2})(?:-(\d+))?(\.gz)?$")
# New names plus any legacy file a rename could not move.
_ROTATED_LOG_NAME = re.compile(
    r"^octop\.(?:"
    r"\d{4}-\d{2}-\d{2}\.log(?:\.\d+)?"
    r"|"
    r"log\.\d{4}-\d{2}-\d{2}(?:-\d+)?"
    r")(?:\.gz)?$"
)


def _migrate_legacy_rotated_logs(log_dir: Path) -> None:
    """Rename ``octop.log.YYYY-MM-DD`` to ``octop.YYYY-MM-DD.log``."""
    if not log_dir.is_dir():
        return
    for entry in list(log_dir.iterdir()):
        match = _LEGACY_ROTATED_LOG.fullmatch(entry.name)
        if match is None or not entry.is_file():
            continue
        date, index, gz = match.group(1), match.group(2), match.group(3) or ""
        index_part = f".{index}" if index else ""
        dest = log_dir / f"octop.{date}.log{index_part}{gz}"
        if dest.exists():
            continue
        with suppress(OSError):
            entry.rename(dest)


def _iter_rotated_logs(log_dir: Path) -> Iterator[Path]:
    if not log_dir.is_dir():
        return
    for entry in log_dir.iterdir():
        if entry.is_file() and _ROTATED_LOG_NAME.fullmatch(entry.name):
            yield entry


def gzip_rotated_log(path: Path) -> None:
    """Compress a rotated log file to ``{name}.gz`` and remove the plain file."""
    if not path.is_file() or path.suffix == ".gz":
        return
    gz_path = path.with_name(f"{path.name}.gz")
    if gz_path.exists():
        return
    try:
        with path.open("rb") as src, gzip.open(gz_path, "wb", compresslevel=6) as dst:
            shutil.copyfileobj(src, dst)
        path.unlink()
    except OSError:
        with suppress(OSError):
            if gz_path.exists():
                gz_path.unlink()


def _parse_log_compress() -> bool:
    raw = (os.environ.get("OCTOP_LOG_COMPRESS", "1") or "1").strip().lower()
    return raw not in ("0", "false", "no", "off")


def delaycompress_rotated_logs(
    log_dir: Path,
    *,
    enabled: bool,
    keep: Path | None = None,
) -> None:
    """Gzip older rotated plains; leave ``keep`` (or the newest) uncompressed.

    Matches logrotate ``compress`` + ``delaycompress``: postpone compression of the
    previous log file until the next rotation cycle
    (https://github.com/logrotate/logrotate).
    """
    if not enabled or not log_dir.is_dir():
        return
    plains = [entry for entry in _iter_rotated_logs(log_dir) if not entry.name.endswith(".gz")]
    if not plains:
        return
    keep_path = max(plains, key=lambda p: p.stat().st_mtime) if keep is None else keep
    keep_resolved = keep_path.resolve()
    for entry in plains:
        if entry.resolve() == keep_resolved:
            continue
        gzip_rotated_log(entry)


def _parse_log_retention_days() -> int:
    raw = os.environ.get("OCTOP_LOG_RETENTION_DAYS", str(DEFAULT_LOG_RETENTION_DAYS)) or str(
        DEFAULT_LOG_RETENTION_DAYS
    )
    try:
        return int(raw)
    except ValueError:
        return DEFAULT_LOG_RETENTION_DAYS


def _parse_log_max_bytes() -> int:
    raw = os.environ.get("OCTOP_LOG_MAX_BYTES", str(DEFAULT_LOG_MAX_BYTES)) or str(
        DEFAULT_LOG_MAX_BYTES
    )
    try:
        return max(0, int(raw))
    except ValueError:
        return DEFAULT_LOG_MAX_BYTES


class _OctopLogFormatter(logging.Formatter):
    """Process log line, with the active harness agent id when one is in scope."""

    def format(self, record: logging.LogRecord) -> str:
        text = super().format(record)
        agent = getattr(record, "agent", None)
        if not agent:
            from octop_harness.observability.logging import current_log_agent_id

            agent = current_log_agent_id()
        if not agent:
            return text
        return f"{text} [agent={agent}]"


def _build_log_handler(
    log_path: Path,
    retention_days: int,
    *,
    max_bytes: int = DEFAULT_LOG_MAX_BYTES,
    compress_rotated: bool = True,
) -> SizeTimedRotatingFileHandler:
    """Create a daily + size-capped rotating file handler with retention."""
    handler = SizeTimedRotatingFileHandler(
        log_path,
        when="midnight",
        interval=1,
        backupCount=retention_days,
        encoding="utf-8",
        max_bytes=max_bytes,
        compress_rotated=compress_rotated,
    )
    # Rotated files are ``octop.YYYY-MM-DD.log`` (date before the extension).
    handler.suffix = "%Y-%m-%d"
    handler.namer = _dated_log_namer
    handler.setFormatter(_OctopLogFormatter("%(asctime)s %(levelname)-5s %(name)s — %(message)s"))
    return handler


def _purge_stale_logs(log_dir: Path, retention_days: int) -> None:
    """Delete rotated octop log files older than ``retention_days`` (mtime based).

    ``TimedRotatingFileHandler`` only trims by count at rollover time, so a service
    that is offline for a long stretch can accumulate stale files. This purges them
    on startup as a safety net.
    """
    if retention_days <= 0:
        return
    cutoff = time.time() - retention_days * 86400
    for entry in _iter_rotated_logs(log_dir):
        if entry.stat().st_mtime < cutoff:
            with suppress(OSError):
                entry.unlink()


_LOG_TARGETS = ("", "uvicorn", "uvicorn.access", "uvicorn.error")
_HANDLER_LEASES: dict[TimedRotatingFileHandler, int] = {}


def _attach_log_handler(target: logging.Logger, handler: TimedRotatingFileHandler) -> None:
    """Add ``handler`` to ``target`` only if an equivalent one is not present yet."""
    if not any(
        isinstance(h, TimedRotatingFileHandler) and h.baseFilename == handler.baseFilename
        for h in target.handlers
    ):
        target.addHandler(handler)


def acquire_server_log_handler(
    log_path: Path,
    retention_days: int,
    *,
    max_bytes: int = DEFAULT_LOG_MAX_BYTES,
    compress_rotated: bool = True,
) -> TimedRotatingFileHandler:
    """Attach or share a refcounted rotating file handler across target loggers."""
    target_filename = os.fspath(log_path.resolve())
    root = logging.getLogger()
    existing = next(
        (
            h
            for h in root.handlers
            if isinstance(h, TimedRotatingFileHandler)
            and os.path.abspath(h.baseFilename) == target_filename
        ),
        None,
    )
    handler = (
        existing
        if existing is not None
        else _build_log_handler(
            log_path,
            retention_days,
            max_bytes=max_bytes,
            compress_rotated=compress_rotated,
        )
    )
    for name in _LOG_TARGETS:
        _attach_log_handler(logging.getLogger(name), handler)
    _HANDLER_LEASES[handler] = _HANDLER_LEASES.get(handler, 0) + 1
    return handler


def release_server_log_handler(owned_handler: TimedRotatingFileHandler | None) -> None:
    """Decrement lease count and detach/close the handler when the last owner stops."""
    if owned_handler is None:
        return
    remaining = _HANDLER_LEASES.get(owned_handler, 1) - 1
    if remaining > 0:
        _HANDLER_LEASES[owned_handler] = remaining
        return
    _HANDLER_LEASES.pop(owned_handler, None)
    for name in _LOG_TARGETS:
        target = logging.getLogger(name)
        if owned_handler in target.handlers:
            target.removeHandler(owned_handler)
    with suppress(Exception):
        owned_handler.close()
