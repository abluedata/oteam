"""Secure task workspace and deliverable file browsing & preview helpers."""

from __future__ import annotations

import contextlib
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.host_dirs import assert_safe_host_path
from octop.infra.utils.paths import PathLayout

from .code_sources import get_code_source_row
from .common import _json_object, _task_row
from .isolation import _assert_group_team_access

_MAX_TASK_FILE_BYTES = 20 * 1024 * 1024
_MAX_LIST_ENTRIES = 500
_SKIP_DIR_NAMES = frozenset(
    {".git", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".ruff_cache"}
)
_LINE_ANCHOR_RE = re.compile(r"#L\d+(?:-L?\d+)?$", re.IGNORECASE)


@dataclass(frozen=True)
class _TaskFileContext:
    group: Any
    mode: str
    primary_root: Path | None
    room_root: Path | None


def _safe_segment(raw: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (raw or "").strip())
    return cleaned[:80] or fallback


def _apply_subdir(base: Path, subdir: str) -> Path:
    sub = (subdir or "").strip().strip("/\\")
    if not sub:
        return base
    cand = (base / sub).resolve()
    try:
        cand.relative_to(base.resolve())
    except ValueError:
        return base
    return cand if cand.is_dir() else base


def _resolve_task_file_context(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    team_id: str | None = None,
    octop_home: Path | None = None,
) -> _TaskFileContext:
    with db.connect() as conn:
        group = _task_row(conn, db, group_id, caller_user_id)
    resolved_team = _assert_group_team_access(db, caller_user_id, group)
    if team_id and resolved_team and resolved_team != team_id:
        raise OctopError.localized(ErrorCode.FORBIDDEN)

    keys = set(group.keys()) if hasattr(group, "keys") else set()
    ctx = _json_object(group["code_context_json"]) if "code_context_json" in keys else {}
    raw_ws = ctx.get("task_workspace")
    ws_meta: dict[str, Any] = raw_ws if isinstance(raw_ws, dict) else {}
    mode = str(ws_meta.get("mode") or "")
    primary_root: Path | None = None

    raw_work_dir = str(ws_meta.get("work_dir") or "").strip()
    if raw_work_dir:
        with contextlib.suppress(Exception):
            cand = assert_safe_host_path(
                raw_work_dir, restrict_to_home=False, restrict_to_root=None
            )
            if cand.is_dir():
                primary_root = cand

    if primary_root is None and "code_source_id" in keys and group["code_source_id"]:
        source_id = str(group["code_source_id"] or "").strip()
        subdir = (
            str(group["code_subdirectory"] or "").strip() if "code_subdirectory" in keys else ""
        )
        with contextlib.suppress(Exception):
            src = get_code_source_row(db, int(group["user_id"]), source_id, team_id=resolved_team)
            if src is not None and str(src["source_type"] or "") in {"local_dir", "server_dir"}:
                loc = str(src["location"] or "").strip()
                if loc:
                    cand = assert_safe_host_path(loc, restrict_to_home=False, restrict_to_root=None)
                    if cand.is_dir():
                        primary_root = _apply_subdir(cand, subdir)
                        mode = mode or "local_dir"

    layout = PathLayout.resolve(octop_home)
    owner_seg = _safe_segment(str(group["user_id"]))
    group_seg = _safe_segment(group_id)
    if primary_root is None:
        doc_dir = layout.ai_team_workspaces_dir / owner_seg / group_seg / "documents"
        if doc_dir.is_dir():
            primary_root = doc_dir.resolve()
            mode = mode or "documents"

    room_dir = layout.root / "bot-groups" / str(int(group["user_id"])) / group_id
    room_root = room_dir.resolve() if room_dir.is_dir() else None
    return _TaskFileContext(
        group=group,
        mode=mode or "documents",
        primary_root=primary_root,
        room_root=room_root,
    )


def _sanitize_rel_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned or cleaned == ".":
        return "."
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise OctopError(ErrorCode.FORBIDDEN, "非法文件路径")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    if not cleaned:
        return "."
    rel = Path(cleaned)
    if rel.drive or rel.is_absolute() or any(part in ("..", "") for part in rel.parts):
        raise OctopError(ErrorCode.FORBIDDEN, "无权访问任务工作区之外的文件")
    if any(part.startswith(".") or ":" in part for part in rel.parts):
        raise OctopError(ErrorCode.FORBIDDEN, "不允许访问隐藏或系统内部文件")
    return rel.as_posix()


def _resolve_under_root(root: Path, rel_str: str) -> Path:
    root_resolved = root.resolve()
    target = root_resolved if rel_str == "." else (root_resolved / rel_str).resolve()
    if not target.is_relative_to(root_resolved):
        raise OctopError(ErrorCode.FORBIDDEN, "无权访问任务工作区之外的文件")
    if target != root_resolved:
        actual = target.relative_to(root_resolved)
        if any(part.startswith(".") for part in actual.parts):
            raise OctopError(ErrorCode.FORBIDDEN, "不允许访问隐藏或系统内部文件")
    return target


def _virtual_files(db: DatabasePool, group: Any) -> dict[str, bytes]:
    gid = str(group["group_id"])
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT version, content_md, input_doc_name FROM deliverable_versions "
            "WHERE group_id = ? ORDER BY version DESC",
            (gid,),
        ).fetchall()
    out: dict[str, bytes] = {}
    if rows:
        latest_md = str(rows[0]["content_md"] or "")
        if latest_md:
            out["deliverables/deliverable.md"] = latest_md.encode("utf-8")
        for row in rows:
            md = str(row["content_md"] or "")
            if md:
                out[f"deliverables/v{int(row['version'])}.md"] = md.encode("utf-8")
    memory_text = str(group["memory"] or "").strip()
    if memory_text:
        goal_obj = _json_object(group["goal"])
        input_name = str(
            goal_obj.get("input_doc_name")
            or (rows[0]["input_doc_name"] if rows else "")
            or "任务输入资料.md"
        ).strip()
        safe_name = Path(input_name.replace("\\", "/")).name or "任务输入资料.md"
        if safe_name.startswith("."):
            safe_name = "input_material.md"
        out[f"inbound/{safe_name}"] = memory_text.encode("utf-8")
    return out


def _list_physical_dir(root: Path, rel_str: str, prefix: str = "") -> list[dict[str, Any]]:
    target = _resolve_under_root(root, rel_str)
    if not target.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    with contextlib.suppress(OSError):
        for child in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if child.name.startswith(".") or child.name in _SKIP_DIR_NAMES:
                continue
            try:
                resolved = child.resolve()
                if not resolved.is_relative_to(root.resolve()):
                    continue
                st = child.stat()
            except OSError:
                continue
            rel_child = child.relative_to(root.resolve()).as_posix()
            full_rel = f"{prefix}/{rel_child}" if prefix else rel_child
            entries.append(
                {
                    "name": child.name,
                    "path": full_rel,
                    "is_dir": child.is_dir(),
                    "size": 0 if child.is_dir() else int(st.st_size),
                    "mtime": int(st.st_mtime),
                }
            )
            if len(entries) >= _MAX_LIST_ENTRIES:
                break
    return entries


def list_task_files(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    path: str = ".",
    team_id: str | None = None,
    octop_home: Path | None = None,
) -> dict[str, Any]:
    """List files inside an AI Team task workspace, room attachments, and virtual deliverables."""
    ctx = _resolve_task_file_context(
        db, caller_user_id, group_id, team_id=team_id, octop_home=octop_home
    )
    rel = _normalize_request_path(ctx, path, allow_empty_root=True)
    by_path: dict[str, dict[str, Any]] = {}

    if rel == "uploads" or rel.startswith("uploads/"):
        sub = "." if rel == "uploads" else rel[len("uploads/") :]
        if ctx.room_root is not None:
            for item in _list_physical_dir(ctx.room_root, sub, prefix="uploads"):
                by_path[item["path"]] = item
    else:
        if ctx.primary_root is not None:
            for item in _list_physical_dir(ctx.primary_root, rel):
                by_path[item["path"]] = item
        if rel == "." and ctx.room_root is not None:
            room_entries = _list_physical_dir(ctx.room_root, ".")
            if room_entries:
                if ctx.primary_root is None:
                    for item in room_entries:
                        by_path.setdefault(item["path"], item)
                else:
                    by_path.setdefault(
                        "uploads",
                        {
                            "name": "uploads",
                            "path": "uploads",
                            "is_dir": True,
                            "size": 0,
                            "mtime": 0,
                        },
                    )
        elif ctx.primary_root is None and ctx.room_root is not None:
            for item in _list_physical_dir(ctx.room_root, rel):
                by_path.setdefault(item["path"], item)

        virtual = _virtual_files(db, ctx.group)
        for vpath, data in virtual.items():
            parent = str(Path(vpath).parent.as_posix())
            if rel == ".":
                top = vpath.split("/", 1)[0]
                if "/" in vpath:
                    by_path.setdefault(
                        top,
                        {"name": top, "path": top, "is_dir": True, "size": 0, "mtime": 0},
                    )
                else:
                    by_path.setdefault(
                        vpath,
                        {
                            "name": vpath,
                            "path": vpath,
                            "is_dir": False,
                            "size": len(data),
                            "mtime": 0,
                        },
                    )
            elif parent == rel:
                by_path.setdefault(
                    vpath,
                    {
                        "name": Path(vpath).name,
                        "path": vpath,
                        "is_dir": False,
                        "size": len(data),
                        "mtime": 0,
                    },
                )

    entries = sorted(
        by_path.values(), key=lambda x: (not bool(x["is_dir"]), str(x["name"]).lower())
    )
    return {
        "group_id": group_id,
        "path": rel,
        "mode": ctx.mode,
        "has_workspace": ctx.primary_root is not None or bool(entries),
        "entries": entries[:_MAX_LIST_ENTRIES],
    }


def _strip_file_uri(raw: str) -> tuple[str, bool]:
    cleaned = _LINE_ANCHOR_RE.sub("", raw.strip().split("?", 1)[0])
    if cleaned.lower().startswith("file://"):
        body = unquote(cleaned[len("file://") :]).replace("\\", "/")
        if body.startswith("//"):
            body = body[1:]
        if re.match(r"^/[A-Za-z]:/", body):
            body = body[1:]
        return body, True
    return cleaned.replace("\\", "/"), False


def _normalize_request_path(
    ctx: _TaskFileContext,
    raw: str,
    *,
    allow_empty_root: bool = False,
) -> str:
    cleaned, from_uri = _strip_file_uri(raw)
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise OctopError(ErrorCode.FORBIDDEN, "非法文件路径")
    if not cleaned:
        if allow_empty_root:
            return "."
        raise OctopError(ErrorCode.FORBIDDEN, "非法文件路径")
    if cleaned == ".":
        return "."

    trimmed = "/" if cleaned == "/" else (cleaned.rstrip("/") or "/")
    candidate_path = Path(trimmed)
    if from_uri or candidate_path.is_absolute() or candidate_path.drive:
        resolved = candidate_path.resolve()
        if ctx.primary_root is not None:
            primary_resolved = ctx.primary_root.resolve()
            if resolved.is_relative_to(primary_resolved):
                rel_actual = resolved.relative_to(primary_resolved)
                if any(part.startswith(".") for part in rel_actual.parts):
                    raise OctopError(ErrorCode.FORBIDDEN, "不允许访问隐藏或系统内部文件")
                return "." if not rel_actual.parts else rel_actual.as_posix()
        if ctx.room_root is not None:
            room_resolved = ctx.room_root.resolve()
            if resolved.is_relative_to(room_resolved):
                rel_actual = resolved.relative_to(room_resolved)
                if any(part.startswith(".") for part in rel_actual.parts):
                    raise OctopError(ErrorCode.FORBIDDEN, "不允许访问隐藏或系统内部文件")
                sub_rel = "." if not rel_actual.parts else rel_actual.as_posix()
                if ctx.primary_root is None:
                    return sub_rel
                return "uploads" if sub_rel == "." else f"uploads/{sub_rel}"
        raise OctopError(ErrorCode.FORBIDDEN, "无权访问任务工作区之外的文件")

    return _sanitize_rel_path(trimmed)


def _dir_target_error(rel_dir: str) -> OctopError:
    return OctopError(
        ErrorCode.WORKSPACE_OP_UNSUPPORTED,
        "目标路径是目录，请浏览目录列表",
        status=400,
        details={"is_dir": True, "rel_path": rel_dir},
    )


def _read_bounded_file(target: Path) -> bytes:
    try:
        st = target.stat()
    except OSError as exc:
        raise OctopError.localized(ErrorCode.NOT_FOUND) from exc
    if st.st_size > _MAX_TASK_FILE_BYTES:
        raise OctopError(ErrorCode.FORBIDDEN, "文件体积超过 20MB 预览上限，请直接在本地打开")
    return target.read_bytes()


def read_task_file(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    path: str,
    team_id: str | None = None,
    octop_home: Path | None = None,
) -> tuple[str, bytes, str]:
    """Read a file strictly scoped to an AI Team task workspace or its deliverables."""
    ctx = _resolve_task_file_context(
        db, caller_user_id, group_id, team_id=team_id, octop_home=octop_home
    )
    rel = _normalize_request_path(ctx, path, allow_empty_root=False)
    if rel == ".":
        raise _dir_target_error(".")

    if rel == "uploads" and ctx.room_root is not None:
        raise _dir_target_error("uploads")

    if rel.startswith("uploads/") and ctx.room_root is not None:
        sub = rel[len("uploads/") :]
        target = _resolve_under_root(ctx.room_root, sub)
        if target.is_dir():
            raise _dir_target_error(rel)
        if target.is_file():
            return target.name, _read_bounded_file(target), rel

    if ctx.primary_root is not None:
        target = _resolve_under_root(ctx.primary_root, rel)
        if target.is_dir():
            raise _dir_target_error(rel)
        if target.is_file():
            return target.name, _read_bounded_file(target), rel

    if ctx.room_root is not None:
        target = _resolve_under_root(ctx.room_root, rel)
        if target.is_dir():
            raise _dir_target_error(rel)
        if target.is_file():
            return target.name, _read_bounded_file(target), rel

    virtual = _virtual_files(db, ctx.group)
    if rel in virtual:
        return Path(rel).name, virtual[rel], rel
    if any(vpath.startswith(f"{rel}/") for vpath in virtual):
        raise _dir_target_error(rel)

    raise OctopError.localized(ErrorCode.NOT_FOUND)


__all__ = ["list_task_files", "read_task_file"]
