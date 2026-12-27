"""Cross-process workspace advisory locks, lease-gated metadata writes, and draft sync."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.utils.paths import PathLayout

from .common import _json_object, _now

_DIR_LOCKS: dict[str, asyncio.Lock] = {}
_MAX_DELIVERABLE_BYTES = 512 * 1024


def safe_workspace_segment(raw: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (raw or "").strip())
    return cleaned[:80] or fallback


def workspaces_base_dir(octop_home: Path | None = None) -> Path:
    return PathLayout.resolve(octop_home).ai_team_workspaces_dir


def _acquire_os_file_lock(lock_file: Path) -> Any:
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    fh = lock_file.open("a+b")
    try:
        if sys.platform == "win32":
            import msvcrt

            fh.seek(0)
            fh.write(b"1")
            fh.flush()
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        return fh
    except Exception:
        fh.close()
        raise


def _release_os_file_lock(fh: Any) -> None:
    try:
        if sys.platform == "win32":
            import msvcrt

            fh.seek(0)
            with contextlib.suppress(OSError):
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            with contextlib.suppress(OSError):
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    finally:
        with contextlib.suppress(Exception):
            fh.close()


@contextlib.asynccontextmanager
async def lock_task_workspace_scope(
    group: Any,
    *,
    octop_home: Path | None = None,
) -> AsyncIterator[Path]:
    """Acquire in-process + cross-process advisory lock on the task's workspace root before I/O."""
    group_id = str(group["group_id"])
    owner_user_id = int(group["user_id"])
    ws_root = (
        workspaces_base_dir(octop_home)
        / safe_workspace_segment(str(owner_user_id))
        / safe_workspace_segment(group_id)
    )
    key = f"ws:{str(ws_root.resolve()).lower()}"
    async_lock = _DIR_LOCKS.setdefault(key, asyncio.Lock())
    async with async_lock:
        fh = await asyncio.to_thread(_acquire_os_file_lock, ws_root / ".oteam-workspace.lock")
        try:
            yield ws_root
        finally:
            await asyncio.to_thread(_release_os_file_lock, fh)


@contextlib.asynccontextmanager
async def lock_directory_path(work_dir: Path, *, enabled: bool = True) -> AsyncIterator[None]:
    """Serialize concurrent writes when directly editing a non-Git local directory."""
    if not enabled:
        yield
        return
    key = str(work_dir.resolve()).lower()
    lock = _DIR_LOCKS.setdefault(key, asyncio.Lock())
    async with lock:
        fh = await asyncio.to_thread(_acquire_os_file_lock, work_dir / ".oteam-dir.lock")
        try:
            yield
        finally:
            await asyncio.to_thread(_release_os_file_lock, fh)


def stat_deliverable_file(ws: Any | None) -> tuple[int, int] | None:
    if ws is None or getattr(ws, "mode", "") != "documents":
        return None
    deliverable_path: Path | None = getattr(ws, "deliverable_path", None)
    if deliverable_path is None:
        return None
    try:
        st = deliverable_path.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def read_deliverable_text(path: Path) -> str:
    """Apply the byte limit before decoding, even for large or growing files."""
    with path.open("rb") as stream:
        # Request one extra byte to detect growth without allocating the
        # entire budget for a small, stable document.
        size = min(os.fstat(stream.fileno()).st_size + 1, _MAX_DELIVERABLE_BYTES)
        data = stream.read(size)
        if len(data) == size and size < _MAX_DELIVERABLE_BYTES:
            data += stream.read(_MAX_DELIVERABLE_BYTES - size)
    return data.decode("utf-8", errors="replace").strip()


def sync_workspace_deliverable_draft(
    ws: Any | None,
    *,
    stage_text: str,
    engine_kind: Literal["external", "model"],
    before_stat: tuple[int, int] | None,
) -> str:
    """Keep ``deliverables/deliverable.md`` and in-memory *stage_text* strictly in sync."""
    if ws is None or getattr(ws, "mode", "") != "documents":
        return stage_text
    deliverable_path: Path | None = getattr(ws, "deliverable_path", None)
    if deliverable_path is None:
        return stage_text
    trimmed = stage_text.strip()
    after_stat = stat_deliverable_file(ws)
    disk_updated = after_stat is not None and after_stat != before_stat
    prefer_disk = engine_kind == "external" and (
        disk_updated or not trimmed or trimmed == "已完成工作区执行。"
    )
    if prefer_disk and deliverable_path.is_file():
        with contextlib.suppress(OSError):
            disk_text = read_deliverable_text(deliverable_path)
            if disk_text:
                return disk_text
    if trimmed:
        with contextlib.suppress(OSError):
            deliverable_path.parent.mkdir(parents=True, exist_ok=True)
            deliverable_path.write_text(trimmed, encoding="utf-8")
    return stage_text


def lease_still_valid(conn: Any, group_id: str, lease: tuple[str, str] | None) -> bool:
    if lease is None:
        return True
    hit = conn.execute(
        "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND request_id = ? "
        "AND lease_token = ? AND finished = 0 AND lease_until > ?",
        (group_id, lease[0], lease[1], _now()),
    ).fetchone()
    return hit is not None


_lease_still_valid = lease_still_valid


def persist_workspace_meta(
    db: DatabasePool,
    group_id: str,
    ws_meta: dict[str, Any],
    *,
    lease: tuple[str, str] | None = None,
    source_id: str = "",
) -> None:
    try:
        suffix = " FOR UPDATE" if db.dialect in ("postgres", "postgresql") else ""
        with db.transaction() as conn:
            row = conn.execute(
                "SELECT code_source_id, code_context_json FROM bot_groups WHERE group_id = ?"
                + suffix,
                (group_id,),
            ).fetchone()
            if row is None or not _lease_still_valid(conn, group_id, lease):
                return
            if lease is not None and str(row["code_source_id"] or "") != source_id:
                return
            ctx = _json_object(row["code_context_json"])
            ctx["task_workspace"] = ws_meta
            conn.execute(
                "UPDATE bot_groups SET code_context_json = ? WHERE group_id = ?",
                (json.dumps(ctx, ensure_ascii=False), group_id),
            )
    except Exception:
        return


def persist_workspace_outcome(
    db: DatabasePool,
    group_id: str,
    outcome: Any,
    *,
    lease: tuple[str, str] | None = None,
) -> None:
    try:
        suffix = " FOR UPDATE" if db.dialect in ("postgres", "postgresql") else ""
        with db.transaction() as conn:
            row = conn.execute(
                "SELECT code_context_json FROM bot_groups WHERE group_id = ?" + suffix,
                (group_id,),
            ).fetchone()
            if row is None or not _lease_still_valid(conn, group_id, lease):
                return
            ctx = _json_object(row["code_context_json"])
            raw_meta = ctx.get("task_workspace")
            ws_meta: dict[str, Any] = dict(raw_meta) if isinstance(raw_meta, dict) else {}
            ws_meta["last_outcome"] = outcome.to_metadata()
            ctx["task_workspace"] = ws_meta
            conn.execute(
                "UPDATE bot_groups SET code_context_json = ? WHERE group_id = ?",
                (json.dumps(ctx, ensure_ascii=False), group_id),
            )
    except Exception:
        return


__all__ = [
    "lock_directory_path",
    "lock_task_workspace_scope",
    "persist_workspace_meta",
    "persist_workspace_outcome",
    "safe_workspace_segment",
    "stat_deliverable_file",
    "sync_workspace_deliverable_draft",
    "workspaces_base_dir",
]
