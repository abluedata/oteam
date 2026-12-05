"""Persistent isolated task workspaces for AI Team external-agent execution.

Provides one unified workspace contract for both code-bound tasks and pure
document tasks:
- Remote Git repos: isolated writable checkout under ``OCTOP_HOME/ai-team-workspaces``.
- Local Git repos: dedicated ``git worktree`` on a task branch so the user's
  existing working tree and uncommitted changes are never clobbered.
- Non-Git directories: validated safe host directory protected by a per-path
  async task lock.
- Pure document tasks: persistent ``documents/`` folder with ``inbound/`` and
  ``deliverables/`` subdirectories.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.git.binary import GitBinary, resolve_git_binary
from octop.infra.utils.host_dirs import assert_safe_host_path

from .code_sources import (
    _git_env_for_remote,
    _open_credential,
    _run_git_cmd,
    _sanitize_git_error,
    get_code_source_row,
)
from .common import _json_object

WorkspaceMode = Literal["git_checkout", "git_worktree", "local_dir", "documents"]

_DIR_LOCKS: dict[str, asyncio.Lock] = {}
_SKIP_SCAN_DIRS = frozenset(
    {".git", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".ruff_cache", "dist"}
)
_MAX_SCAN_FILES = 4000
_MAX_DELIVERABLE_BYTES = 512 * 1024


@dataclass
class TaskWorkspace:
    group_id: str
    owner_user_id: int
    mode: WorkspaceMode
    workspace_root: Path
    work_dir: Path
    source_id: str | None = None
    source_name: str = ""
    branch: str = ""
    subdirectory: str = ""
    baseline_commit: str = ""
    baseline_files: dict[str, tuple[int, int]] = field(default_factory=dict)
    deliverable_path: Path | None = None
    needs_dir_lock: bool = False
    warning: str = ""

    def to_metadata(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "workspace_root": str(self.workspace_root),
            "work_dir": str(self.work_dir),
            "source_id": self.source_id,
            "source_name": self.source_name,
            "branch": self.branch,
            "subdirectory": self.subdirectory,
            "baseline_commit": self.baseline_commit,
            "deliverable_path": str(self.deliverable_path) if self.deliverable_path else "",
            "warning": self.warning,
        }


@dataclass
class WorkspaceOutcome:
    mode: WorkspaceMode
    work_dir: str
    changed_files: list[str] = field(default_factory=list)
    diff_stat: str = ""
    head_commit: str = ""
    deliverable_markdown: str = ""
    artifacts: list[dict[str, Any]] = field(default_factory=list)

    def to_metadata(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "work_dir": self.work_dir,
            "changed_files": list(self.changed_files),
            "diff_stat": self.diff_stat,
            "head_commit": self.head_commit,
            "artifacts": list(self.artifacts),
        }


def _safe_segment(raw: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (raw or "").strip())
    return cleaned[:80] or fallback


def _workspaces_base(octop_home: Path | None = None) -> Path:
    base = octop_home or Path(os.environ.get("OCTOP_HOME") or (Path.home() / ".octop"))
    return base / "ai-team-workspaces"


def _snapshot_files(root: Path) -> dict[str, tuple[int, int]]:
    snap: dict[str, tuple[int, int]] = {}
    if not root.is_dir():
        return snap
    count = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_SCAN_DIRS]
        for fname in filenames:
            count += 1
            if count > _MAX_SCAN_FILES:
                return snap
            full = Path(dirpath) / fname
            try:
                st = full.stat()
                rel = full.relative_to(root).as_posix()
                snap[rel] = (st.st_mtime_ns, st.st_size)
            except OSError:
                continue
    return snap


def _apply_subdirectory(base: Path, subdirectory: str) -> Path:
    sub = (subdirectory or "").strip().strip("/\\")
    if not sub:
        return base
    candidate = (base / sub).resolve()
    try:
        candidate.relative_to(base.resolve())
    except ValueError:
        return base
    return candidate if candidate.is_dir() else base


@contextlib.asynccontextmanager
async def task_workspace_lock(ws: TaskWorkspace) -> AsyncIterator[None]:
    """Serialize concurrent writes when directly editing a non-Git local directory."""
    if not ws.needs_dir_lock:
        yield
        return
    key = str(ws.work_dir.resolve()).lower()
    lock = _DIR_LOCKS.setdefault(key, asyncio.Lock())
    async with lock:
        yield


async def _git_head_sha(binary: GitBinary, cwd: Path) -> str:
    code, out, _ = await _run_git_cmd(
        binary, ["rev-parse", "--short", "HEAD"], cwd=cwd, timeout=5.0
    )
    return out.strip()[:12] if code == 0 and out.strip() else ""


async def _git_branch(binary: GitBinary, cwd: Path) -> str:
    code, out, _ = await _run_git_cmd(
        binary, ["rev-parse", "--abbrev-ref", "HEAD"], cwd=cwd, timeout=5.0
    )
    val = out.strip()
    return val if code == 0 and val and val != "HEAD" else ""


async def prepare_task_workspace(
    db: DatabasePool,
    group: Any,
    *,
    goal_text: str = "",
    criteria_text: str = "",
    input_doc_name: str = "任务输入资料.md",
    input_content: str = "",
    previous_deliverable: str = "",
    configured_git: str | None = None,
    octop_home: Path | None = None,
) -> TaskWorkspace:
    """Prepare a real, persistent, isolated workspace directory for an AI Team task."""
    group_id = str(group["group_id"])
    owner_user_id = int(group["user_id"])
    keys = set(group.keys()) if hasattr(group, "keys") else set()
    code_source_id = str(group["code_source_id"] or "").strip() if "code_source_id" in keys else ""
    code_branch = str(group["code_branch"] or "").strip() if "code_branch" in keys else ""
    code_subdir = (
        str(group["code_subdirectory"] or "").strip() if "code_subdirectory" in keys else ""
    )
    code_ctx = _json_object(group["code_context_json"]) if "code_context_json" in keys else {}

    ws_root = (
        _workspaces_base(octop_home) / _safe_segment(str(owner_user_id)) / _safe_segment(group_id)
    )
    ws_root.mkdir(parents=True, exist_ok=True)

    source_row = None
    if code_source_id:
        with contextlib.suppress(Exception):
            team_id = str(group["user_group_id"] or "") if "user_group_id" in keys else None
            source_row = get_code_source_row(db, owner_user_id, code_source_id, team_id=team_id)

    source_type = str(
        (source_row["source_type"] if source_row is not None else code_ctx.get("source_type")) or ""
    ).strip()
    location = str(
        (source_row["location"] if source_row is not None else code_ctx.get("location")) or ""
    ).strip()
    source_name = str(
        (source_row["name"] if source_row is not None else code_ctx.get("name")) or ""
    ).strip()

    binary = await asyncio.to_thread(resolve_git_binary, configured_git)

    if code_source_id and source_type == "git" and location and binary is not None:
        repo_dir = ws_root / "repo"
        token = (
            _open_credential(db, str(source_row["credential_enc"] or ""))
            if source_row is not None
            else ""
        )
        env = _git_env_for_remote(location, token)
        warning = ""
        if not (repo_dir / ".git").exists():
            clone_args = ["clone", "--depth", "1", "--single-branch"]
            if code_branch:
                clone_args.extend(["--branch", code_branch])
            clone_args.extend([location, str(repo_dir)])
            code_c, out_c, err_c = await _run_git_cmd(binary, clone_args, env=env, timeout=30.0)
            if code_c != 0 or not repo_dir.is_dir():
                warning = f"克隆远程仓库失败：{_sanitize_git_error(err_c or out_c, token)}"
                repo_dir.mkdir(parents=True, exist_ok=True)
        work_dir = _apply_subdirectory(repo_dir, code_subdir)
        sha = await _git_head_sha(binary, repo_dir) if (repo_dir / ".git").exists() else ""
        br = code_branch or (
            await _git_branch(binary, repo_dir) if (repo_dir / ".git").exists() else ""
        )
        ws = TaskWorkspace(
            group_id=group_id,
            owner_user_id=owner_user_id,
            mode="git_checkout",
            workspace_root=ws_root,
            work_dir=work_dir,
            source_id=code_source_id,
            source_name=source_name,
            branch=br,
            subdirectory=code_subdir,
            baseline_commit=sha,
            baseline_files=await asyncio.to_thread(_snapshot_files, work_dir),
            warning=warning,
        )
        _persist_workspace_meta(db, group_id, ws.to_metadata())
        return ws

    if code_source_id and source_type in {"local_dir", "server_dir"} and location:
        resolved = await asyncio.to_thread(
            assert_safe_host_path, location, restrict_to_home=False, restrict_to_root=None
        )
        if resolved.is_dir():
            # If the bound folder is a Git repo, isolate task edits in a dedicated worktree.
            is_git_repo = False
            if binary is not None:
                c_top, out_top, _ = await _run_git_cmd(
                    binary, ["rev-parse", "--show-toplevel"], cwd=resolved, timeout=5.0
                )
                is_git_repo = c_top == 0 and bool(out_top.strip())
            if is_git_repo and binary is not None:
                wt_dir = ws_root / "worktree"
                task_branch = f"oteam-task/{_safe_segment(group_id)[-16:]}"
                warning = ""
                if not (wt_dir / ".git").exists():
                    base_ref = code_branch or "HEAD"
                    # Create worktree on a dedicated task branch (fallback to detached if branch exists).
                    c_wt, _, err_wt = await _run_git_cmd(
                        binary,
                        ["worktree", "add", "-B", task_branch, str(wt_dir), base_ref],
                        cwd=resolved,
                        timeout=20.0,
                    )
                    if c_wt != 0:
                        c_wt2, _, err_wt2 = await _run_git_cmd(
                            binary,
                            ["worktree", "add", "--detach", str(wt_dir), "HEAD"],
                            cwd=resolved,
                            timeout=20.0,
                        )
                        if c_wt2 != 0:
                            warning = f"未能建立独立工作树，已改用原目录加锁执行：{(err_wt2 or err_wt)[:180]}"
                if (wt_dir / ".git").exists():
                    work_dir = _apply_subdirectory(wt_dir, code_subdir)
                    sha = await _git_head_sha(binary, wt_dir)
                    ws = TaskWorkspace(
                        group_id=group_id,
                        owner_user_id=owner_user_id,
                        mode="git_worktree",
                        workspace_root=ws_root,
                        work_dir=work_dir,
                        source_id=code_source_id,
                        source_name=source_name,
                        branch=task_branch,
                        subdirectory=code_subdir,
                        baseline_commit=sha,
                        baseline_files=await asyncio.to_thread(_snapshot_files, work_dir),
                        warning=warning,
                    )
                    _persist_workspace_meta(db, group_id, ws.to_metadata())
                    return ws
            work_dir = _apply_subdirectory(resolved, code_subdir)
            ws = TaskWorkspace(
                group_id=group_id,
                owner_user_id=owner_user_id,
                mode="local_dir",
                workspace_root=ws_root,
                work_dir=work_dir,
                source_id=code_source_id,
                source_name=source_name,
                branch=code_branch,
                subdirectory=code_subdir,
                baseline_files=await asyncio.to_thread(_snapshot_files, work_dir),
                needs_dir_lock=True,
            )
            _persist_workspace_meta(db, group_id, ws.to_metadata())
            return ws

    # Pure document task (or fallback when no code directory is bound).
    doc_dir = ws_root / "documents"
    inbound_dir = doc_dir / "inbound"
    deliverables_dir = doc_dir / "deliverables"
    inbound_dir.mkdir(parents=True, exist_ok=True)
    deliverables_dir.mkdir(parents=True, exist_ok=True)

    brief_lines = [
        f"# 任务：{group['name']}",
        "",
        f"## 目标\n{goal_text or '(未补充)'}",
    ]
    if criteria_text:
        brief_lines.append(f"\n## 验收标准\n{criteria_text}")
    (inbound_dir / "task_brief.md").write_text("\n".join(brief_lines), encoding="utf-8")

    if input_content.strip():
        safe_doc = _safe_segment(input_doc_name, "input_material.md")
        if "." not in safe_doc:
            safe_doc += ".md"
        (inbound_dir / safe_doc).write_text(input_content, encoding="utf-8")

    deliverable_path = deliverables_dir / "deliverable.md"
    if previous_deliverable.strip() and not deliverable_path.exists():
        deliverable_path.write_text(previous_deliverable, encoding="utf-8")

    ws = TaskWorkspace(
        group_id=group_id,
        owner_user_id=owner_user_id,
        mode="documents",
        workspace_root=ws_root,
        work_dir=doc_dir,
        deliverable_path=deliverable_path,
        baseline_files=await asyncio.to_thread(_snapshot_files, doc_dir),
    )
    _persist_workspace_meta(db, group_id, ws.to_metadata())
    return ws


async def collect_workspace_outcome(
    ws: TaskWorkspace,
    *,
    fallback_text: str,
    configured_git: str | None = None,
) -> WorkspaceOutcome:
    """Collect modified files, git diff summary, and final deliverable markdown after execution."""
    changed_files: list[str] = []
    diff_stat = ""
    head_commit = ws.baseline_commit
    artifacts: list[dict[str, Any]] = []

    if ws.mode in {"git_checkout", "git_worktree"}:
        binary = await asyncio.to_thread(resolve_git_binary, configured_git)
        if binary is not None:
            git_root = ws.workspace_root / ("repo" if ws.mode == "git_checkout" else "worktree")
            if (git_root / ".git").exists():
                head_commit = await _git_head_sha(binary, git_root)
                c_st, out_st, _ = await _run_git_cmd(
                    binary, ["status", "--porcelain"], cwd=git_root, timeout=10.0
                )
                if c_st == 0 and out_st.strip():
                    for line in out_st.splitlines():
                        entry = line[3:].strip() if len(line) > 3 else line.strip()
                        if entry and entry not in changed_files:
                            changed_files.append(entry)
                c_df, out_df, _ = await _run_git_cmd(
                    binary, ["diff", "--stat"], cwd=git_root, timeout=10.0
                )
                if c_df == 0 and out_df.strip():
                    diff_stat = out_df.strip()[:4000]
                if (
                    not changed_files
                    and ws.baseline_commit
                    and head_commit
                    and head_commit != ws.baseline_commit
                ):
                    c_ch, out_ch, _ = await _run_git_cmd(
                        binary,
                        ["diff", "--name-only", f"{ws.baseline_commit}..{head_commit}"],
                        cwd=git_root,
                        timeout=10.0,
                    )
                    if c_ch == 0:
                        changed_files = [ln.strip() for ln in out_ch.splitlines() if ln.strip()]
                    c_ds, out_ds, _ = await _run_git_cmd(
                        binary,
                        ["diff", "--stat", f"{ws.baseline_commit}..{head_commit}"],
                        cwd=git_root,
                        timeout=10.0,
                    )
                    if c_ds == 0 and out_ds.strip():
                        diff_stat = out_ds.strip()[:4000]

    # Always also compare directory snapshot so untracked/document outputs are captured.
    after_files = await asyncio.to_thread(_snapshot_files, ws.work_dir)
    for rel, meta in sorted(after_files.items()):
        if rel not in ws.baseline_files or ws.baseline_files[rel] != meta:
            if rel not in changed_files:
                changed_files.append(rel)
            if not rel.startswith("inbound/"):
                artifacts.append({"path": rel, "size": meta[1]})

    deliverable_markdown = ""
    if ws.mode == "documents":
        candidate = ws.deliverable_path
        if candidate is not None and candidate.is_file():
            rel = candidate.relative_to(ws.work_dir).as_posix()
            if rel in changed_files or not fallback_text.strip():
                with contextlib.suppress(OSError):
                    raw = candidate.read_bytes()[:_MAX_DELIVERABLE_BYTES]
                    deliverable_markdown = raw.decode("utf-8", errors="replace").strip()
        if not deliverable_markdown:
            deliv_dir = ws.work_dir / "deliverables"
            if deliv_dir.is_dir():
                md_files = sorted(
                    deliv_dir.glob("*.md"),
                    key=lambda p: p.stat().st_mtime_ns if p.exists() else 0,
                    reverse=True,
                )
                for md in md_files:
                    rel = md.relative_to(ws.work_dir).as_posix()
                    if rel in changed_files:
                        with contextlib.suppress(OSError):
                            deliverable_markdown = (
                                md.read_bytes()[:_MAX_DELIVERABLE_BYTES]
                                .decode("utf-8", errors="replace")
                                .strip()
                            )
                            break

    if not deliverable_markdown:
        deliverable_markdown = fallback_text.strip()
        if ws.mode == "documents" and ws.deliverable_path is not None and deliverable_markdown:
            with contextlib.suppress(OSError):
                ws.deliverable_path.parent.mkdir(parents=True, exist_ok=True)
                ws.deliverable_path.write_text(deliverable_markdown, encoding="utf-8")

    # For code tasks, ensure the deliverable includes concrete workspace diff / file list.
    if ws.mode != "documents" and changed_files and "## 实际改动文件" not in deliverable_markdown:
        lines = ["\n\n---\n## 实际改动文件与工作区摘要"]
        lines.append(f"- 工作目录：`{ws.work_dir}`")
        if ws.branch:
            lines.append(f"- 分支：`{ws.branch}`")
        lines.append("- 变更文件：")
        for item in changed_files[:40]:
            lines.append(f"  - `{item}`")
        if len(changed_files) > 40:
            lines.append(f"  - … 其余 {len(changed_files) - 40} 个文件")
        if diff_stat:
            lines.append(f"\n```text\n{diff_stat}\n```")
        deliverable_markdown = (deliverable_markdown + "\n".join(lines)).strip()

    return WorkspaceOutcome(
        mode=ws.mode,
        work_dir=str(ws.work_dir),
        changed_files=changed_files[:100],
        diff_stat=diff_stat,
        head_commit=head_commit,
        deliverable_markdown=deliverable_markdown,
        artifacts=artifacts[:50],
    )


def _persist_workspace_meta(db: DatabasePool, group_id: str, ws_meta: dict[str, Any]) -> None:
    try:
        with db.transaction() as conn:
            row = conn.execute(
                "SELECT code_context_json FROM bot_groups WHERE group_id = ?",
                (group_id,),
            ).fetchone()
            ctx = _json_object(row["code_context_json"]) if row is not None else {}
            ctx["task_workspace"] = ws_meta
            conn.execute(
                "UPDATE bot_groups SET code_context_json = ? WHERE group_id = ?",
                (json.dumps(ctx, ensure_ascii=False), group_id),
            )
    except Exception:
        return


def persist_workspace_outcome(db: DatabasePool, group_id: str, outcome: WorkspaceOutcome) -> None:
    try:
        with db.transaction() as conn:
            row = conn.execute(
                "SELECT code_context_json FROM bot_groups WHERE group_id = ?",
                (group_id,),
            ).fetchone()
            ctx = _json_object(row["code_context_json"]) if row is not None else {}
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
    "TaskWorkspace",
    "WorkspaceMode",
    "WorkspaceOutcome",
    "collect_workspace_outcome",
    "persist_workspace_outcome",
    "prepare_task_workspace",
    "task_workspace_lock",
]
