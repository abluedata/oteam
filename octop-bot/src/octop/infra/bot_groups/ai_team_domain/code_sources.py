"""Team-scoped project code sources, Git branch discovery, and safe repo context snapshots."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import re
from collections import deque
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.git.binary import GitBinary, resolve_git_binary
from octop.infra.utils.host_dirs import (
    assert_safe_host_path,
    host_path_text,
    probe_host_root_dir,
    running_in_container,
)
from octop.infra.utils.paths import PathLayout
from octop.infra.utils.ulid import new_ulid

from .common import (
    AiTeamInputError,
    _json_object,
    _now,
    open_setting_secret,
    seal_setting_secret,
)
from .isolation import _resolve_active_team_id, _team_scope
from .sop_code_context import detach_deleted_code_source
from .task_workspace_sync import lease_still_valid

CodeSourceType = Literal["git", "local_dir", "server_dir"]
_VALID_SOURCE_TYPES = {"git", "local_dir", "server_dir"}
_GIT_PROBE_TIMEOUT_S = 15.0
_GIT_SYNC_TIMEOUT_S = 25.0
_MAX_BRANCHES = 100
_MAX_TREE_ENTRIES = 100
_MAX_SCAN_DEPTH = 4
_MAX_CHILDREN_DEEP = 16
_MAX_MANIFEST_CHARS = 3600
_MANIFEST_NAMES = (
    *("README.md", "pom.xml", "build.gradle", "build.gradle.kts"),
    *("package.json", "pyproject.toml", "Cargo.toml", "go.mod"),
)

_SKIP_SCAN_DIRS = frozenset(
    (
        *(".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__"),
        *(".mypy_cache", ".pytest_cache", ".ruff_cache", "dist", "build"),
        *(".next", ".nuxt", "target", "coverage", ".idea", ".vscode"),
    )
)

_SCP_SSH_RE = re.compile(
    r"^(?P<user>[A-Za-z0-9._-]+)@(?P<host>[A-Za-z0-9._-]+):(?P<path>[A-Za-z0-9._/@~+-]+)$"
)
_INVALID_BRANCH_RE = re.compile(r"[\s~^:?*\[\]\\]|\.\.|@\{|//")
_FORBIDDEN_GIT_PREFIXES = ("-", "file:", "ext::", "fd::", "javascript:", "ftp:", "gopher:")


def normalize_and_validate_subdirectory(raw: str | None) -> str:
    text = (raw or "").strip().replace("\\", "/").strip("/")
    if not text or text == ".":
        return ""
    if len(text) > 240:
        raise AiTeamInputError("子目录路径不能超过 240 个字符")
    if text.startswith("-") or ":" in text or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        raise AiTeamInputError("子目录路径包含非法字符")
    parts = [part for part in text.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise AiTeamInputError("子目录路径不能包含上级目录跳转（..）")
    return "/".join(parts)


def normalize_and_validate_branch(raw: str | None) -> str:
    text = (raw or "").strip()
    if not text:
        return ""
    if len(text) > 160:
        raise AiTeamInputError("分支名不能超过 160 个字符")
    if (
        text.startswith("-")
        or text.startswith("/")
        or text.endswith("/")
        or text.endswith(".")
        or text.endswith(".lock")
        or _INVALID_BRANCH_RE.search(text)
        or any(ord(ch) < 32 or ord(ch) == 127 for ch in text)
    ):
        raise AiTeamInputError("分支名称格式不合法")
    return text


def normalize_and_validate_git_url(raw: str) -> str:
    text = (raw or "").strip()
    if not text:
        raise AiTeamInputError("请填写 Git 仓库地址")
    if len(text) > 500:
        raise AiTeamInputError("Git 仓库地址不能超过 500 个字符")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in text):
        raise AiTeamInputError("Git 仓库地址不能包含空格或控制字符")
    lower = text.lower()
    if any(lower.startswith(prefix) for prefix in _FORBIDDEN_GIT_PREFIXES):
        raise AiTeamInputError("不支持该仓库地址协议，请使用 HTTPS 或 SSH Git 地址")

    if lower.startswith(("https://", "http://")):
        parsed = urlsplit(text)
        if not parsed.hostname or not parsed.path.strip("/"):
            raise AiTeamInputError(
                "请输入完整的 Git 仓库地址，例如 https://github.com/org/repo.git"
            )
        if parsed.username is not None or parsed.password is not None:
            raise AiTeamInputError(
                "仓库地址中不要直接写入账号、密码或访问令牌，请在下方「访问凭据」中单独填写"
            )
        return text

    if lower.startswith("ssh://"):
        parsed = urlsplit(text)
        if not parsed.hostname or not parsed.path.strip("/"):
            raise AiTeamInputError("请输入完整的 SSH 仓库地址")
        if parsed.password is not None:
            raise AiTeamInputError("SSH 地址中不要直接写入密码")
        return text

    scp = _SCP_SSH_RE.match(text)
    if scp is not None:
        if ".." in scp.group("path"):
            raise AiTeamInputError("SSH 仓库路径不合法")
        return text

    raise AiTeamInputError(
        "请输入有效的 Git 仓库地址（支持 https://、http://、ssh:// 或 git@host:org/repo.git）"
    )


def _infer_name_from_location(source_type: str, location: str) -> str:
    cleaned = location.strip().replace("\\", "/").rstrip("/")
    if source_type == "git":
        if ":" in cleaned and not cleaned.startswith(("http://", "https://", "ssh://")):
            cleaned = cleaned.split(":", 1)[1]
        tail = cleaned.rsplit("/", 1)[-1]
        if tail.endswith(".git"):
            tail = tail[:-4]
        return tail[:60] or "Git 代码项目"
    tail = cleaned.rsplit("/", 1)[-1]
    return tail[:60] or "代码目录"


def _display_location(source_type: str, location: str, *, is_admin: bool) -> str:
    if source_type == "git":
        return location
    parts = [p for p in location.replace("\\", "/").split("/") if p]
    tail = "/".join(parts[-2:]) if len(parts) >= 2 else (parts[0] if parts else location)
    if source_type == "server_dir" and not is_admin:
        return f"服务器目录 · …/{tail}"
    return location


def _sanitize_git_error(raw: str, secret: str = "") -> str:
    text = (raw or "").strip()
    if secret:
        text = text.replace(secret, "***")
        b64 = base64.b64encode(f"x-access-token:{secret}".encode()).decode("ascii")
        text = text.replace(b64, "***")
    text = re.sub(r"(https?://)[^/\s@]+@", r"\1***@", text)
    return text[:320]


def _git_env_for_remote(url: str, token: str = "") -> dict[str, str]:
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GIT_ASKPASS"] = ""
    env["GCM_INTERACTIVE"] = "never"
    if url.lower().startswith("ssh://") or _SCP_SSH_RE.match(url):
        env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=10")
    if token and url.lower().startswith(("https://", "http://")):
        parsed = urlsplit(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        encoded = base64.b64encode(f"x-access-token:{token}".encode()).decode("ascii")
        env["GIT_CONFIG_COUNT"] = "1"
        env["GIT_CONFIG_KEY_0"] = f"http.{origin}.extraheader"
        env["GIT_CONFIG_VALUE_0"] = f"Authorization: Basic {encoded}"
    return env


async def _run_git_cmd(
    binary: GitBinary,
    args: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    timeout: float = _GIT_PROBE_TIMEOUT_S,
) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        binary.path,
        "-c",
        "core.fsmonitor=",
        *args,
        cwd=str(cwd) if cwd is not None else None,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env or _git_env_for_remote(""),
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        with contextlib.suppress(Exception):
            await proc.wait()
        return 124, "", f"Git 操作超时（超过 {int(timeout)} 秒）"
    return (
        int(proc.returncode or 0),
        stdout_b.decode("utf-8", "replace"),
        stderr_b.decode("utf-8", "replace"),
    )


def _validate_directory_access(
    raw_path: str,
    *,
    source_type: str,
    is_admin: bool,
    allowed_root: str | None,
    subdirectory: str = "",
) -> tuple[Path, str]:
    if source_type == "server_dir" and not is_admin:
        raise OctopError(ErrorCode.FORBIDDEN, "仅管理员可添加或配置服务器目录")
    if source_type == "local_dir" and running_in_container() and not is_admin:
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "当前运行在容器服务端环境，请使用「Git 仓库」或由管理员配置「服务器目录」",
        )
    cleaned = (raw_path or "").strip()
    if not cleaned:
        raise AiTeamInputError("请选择项目代码目录")
    try:
        resolved = assert_safe_host_path(
            cleaned,
            restrict_to_home=False,
            restrict_to_root=allowed_root,
        )
    except ValueError as exc:
        raise AiTeamInputError(f"目录路径不可用：{exc}") from exc
    probe = probe_host_root_dir(
        str(resolved),
        restrict_to_home=False,
        restrict_to_root=allowed_root,
    )
    if not probe.get("ok"):
        code = str(probe.get("code") or "")
        msg_map = {
            "not_directory": "所选路径不存在或不是文件夹",
            "permission_denied": "当前服务没有读取该文件夹的权限",
            "write_failed": "当前服务无法在该文件夹中正常读写",
            "not_allowed": "该系统目录受安全保护，不能作为项目代码目录",
            "outside_root": "所选目录超出了管理员允许的工作目录范围",
        }
        raise AiTeamInputError(msg_map.get(code, str(probe.get("detail") or "目录不可用")))

    normalized = host_path_text(resolved)
    if subdirectory:
        sub_target = (resolved / subdirectory).resolve()
        if not sub_target.is_relative_to(resolved):
            raise AiTeamInputError("子目录路径超出项目根目录范围")
        if not sub_target.is_dir():
            raise AiTeamInputError(f"子目录「{subdirectory}」不存在")
    return resolved, normalized


def _format_source_row(
    row: Any,
    *,
    caller_user_id: int,
    is_admin: bool,
) -> dict[str, Any]:
    source_type = str(row["source_type"])
    location = str(row["location"])
    created_by = int(row["created_by"])
    hide_raw_path = source_type == "server_dir" and not is_admin
    return {
        "source_id": str(row["source_id"]),
        "team_id": str(row["user_group_id"] or ""),
        "project_id": str(row["project_id"] or "default"),
        "name": str(row["name"]),
        "source_type": source_type,
        "location": "" if hide_raw_path else location,
        "location_display": _display_location(source_type, location, is_admin=is_admin),
        "default_branch": str(row["default_branch"] or ""),
        "subdirectory": str(row["subdirectory"] or ""),
        "auth_kind": str(row["auth_kind"] or "none"),
        "has_credential": bool(str(row["credential_enc"] or "").strip()),
        "created_by": created_by,
        "can_manage": bool(is_admin or created_by == caller_user_id),
        "created_at": int(row["created_at"] or 0),
        "updated_at": int(row["updated_at"] or 0),
        "last_used_at": int(row["last_used_at"] or 0),
    }


def list_code_sources(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    is_admin: bool = False,
) -> list[dict[str, Any]]:
    scope_sql, params = _team_scope(db, caller_user_id, team_id, "s.user_group_id", "s.created_by")
    with db.connect() as conn:
        rows = conn.execute(
            f"""
            SELECT s.*
            FROM ai_team_code_sources s
            WHERE {scope_sql}
            ORDER BY s.last_used_at DESC, s.updated_at DESC, s.created_at DESC
            """,
            tuple(params),
        ).fetchall()
    return [
        _format_source_row(row, caller_user_id=caller_user_id, is_admin=is_admin) for row in rows
    ]


def get_code_source_row(
    db: DatabasePool,
    caller_user_id: int,
    source_id: str,
    *,
    team_id: str | None = None,
) -> Any:
    scope_sql, params = _team_scope(db, caller_user_id, team_id, "s.user_group_id", "s.created_by")
    with db.connect() as conn:
        row = conn.execute(
            f"SELECT s.* FROM ai_team_code_sources s WHERE s.source_id = ? AND {scope_sql}",
            (source_id, *params),
        ).fetchone()
    if row is None:
        raise OctopError(ErrorCode.NOT_FOUND, "未找到对应的代码项目或无权访问")
    return row


def create_code_source(
    db: DatabasePool,
    caller_user_id: int,
    *,
    name: str = "",
    source_type: str = "git",
    location: str,
    default_branch: str = "",
    subdirectory: str = "",
    credential: str = "",
    project_id: str = "default",
    team_id: str | None = None,
    is_admin: bool = False,
    allowed_root: str | None = None,
) -> dict[str, Any]:
    if source_type not in _VALID_SOURCE_TYPES:
        raise AiTeamInputError("不支持的代码来源类型")
    sub = normalize_and_validate_subdirectory(subdirectory)
    branch = normalize_and_validate_branch(default_branch)
    if source_type == "git":
        norm_loc = normalize_and_validate_git_url(location)
    else:
        _, norm_loc = _validate_directory_access(
            location,
            source_type=source_type,
            is_admin=is_admin,
            allowed_root=allowed_root,
            subdirectory=sub,
        )

    final_name = (name or "").strip()[:80] or _infer_name_from_location(source_type, norm_loc)
    resolved_team = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    cleaned_cred = (credential or "").strip() if source_type == "git" else ""
    auth_kind = "token" if cleaned_cred else "none"
    cred_enc = seal_setting_secret(db, cleaned_cred, strict=True) if cleaned_cred else ""
    now = _now()
    sid = f"code_{new_ulid().lower()}"

    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO ai_team_code_sources(
                source_id, user_group_id, project_id, name, source_type, location,
                default_branch, subdirectory, auth_kind, credential_enc,
                created_by, created_at, updated_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sid,
                resolved_team,
                (project_id or "default").strip() or "default",
                final_name,
                source_type,
                norm_loc,
                branch,
                sub,
                auth_kind,
                cred_enc,
                caller_user_id,
                now,
                now,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM ai_team_code_sources WHERE source_id = ?", (sid,)
        ).fetchone()
    return _format_source_row(row, caller_user_id=caller_user_id, is_admin=is_admin)


def update_code_source(
    db: DatabasePool,
    caller_user_id: int,
    source_id: str,
    *,
    name: str | None = None,
    location: str | None = None,
    default_branch: str | None = None,
    subdirectory: str | None = None,
    credential: str | None = None,
    clear_credential: bool = False,
    project_id: str | None = None,
    is_admin: bool = False,
    allowed_root: str | None = None,
) -> dict[str, Any]:
    existing = get_code_source_row(db, caller_user_id, source_id)
    if not is_admin and int(existing["created_by"]) != caller_user_id:
        raise OctopError(ErrorCode.FORBIDDEN, "仅创建人或管理员可修改该代码项目")
    source_type = str(existing["source_type"])
    if source_type == "server_dir" and not is_admin:
        raise OctopError(ErrorCode.FORBIDDEN, "仅管理员可修改服务器目录")

    new_sub = (
        normalize_and_validate_subdirectory(subdirectory)
        if subdirectory is not None
        else str(existing["subdirectory"] or "")
    )
    new_branch = (
        normalize_and_validate_branch(default_branch)
        if default_branch is not None
        else str(existing["default_branch"] or "")
    )
    if location is not None:
        if source_type == "git":
            new_loc = normalize_and_validate_git_url(location)
        else:
            _, new_loc = _validate_directory_access(
                location,
                source_type=source_type,
                is_admin=is_admin,
                allowed_root=allowed_root,
                subdirectory=new_sub,
            )
    else:
        new_loc = str(existing["location"])
        if subdirectory is not None and source_type != "git":
            _validate_directory_access(
                new_loc,
                source_type=source_type,
                is_admin=is_admin,
                allowed_root=allowed_root,
                subdirectory=new_sub,
            )

    new_name = (
        (name.strip()[:80] or _infer_name_from_location(source_type, new_loc))
        if name is not None
        else str(existing["name"])
    )
    new_project = (
        (project_id.strip() or "default")
        if project_id is not None
        else str(existing["project_id"] or "default")
    )

    cred_enc = str(existing["credential_enc"] or "")
    auth_kind = str(existing["auth_kind"] or "none")
    if source_type == "git":
        if clear_credential:
            cred_enc = ""
            auth_kind = "none"
        elif credential is not None and credential.strip():
            cred_enc = seal_setting_secret(db, credential.strip(), strict=True)
            auth_kind = "token"

    with db.transaction() as conn:
        conn.execute(
            """
            UPDATE ai_team_code_sources
            SET name = ?, location = ?, default_branch = ?, subdirectory = ?,
                project_id = ?, auth_kind = ?, credential_enc = ?, updated_at = ?
            WHERE source_id = ?
            """,
            (
                new_name,
                new_loc,
                new_branch,
                new_sub,
                new_project,
                auth_kind,
                cred_enc,
                _now(),
                source_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM ai_team_code_sources WHERE source_id = ?", (source_id,)
        ).fetchone()
    return _format_source_row(row, caller_user_id=caller_user_id, is_admin=is_admin)


def delete_code_source(
    db: DatabasePool,
    caller_user_id: int,
    source_id: str,
    *,
    is_admin: bool = False,
) -> dict[str, Any]:
    existing = get_code_source_row(db, caller_user_id, source_id)
    if not is_admin and int(existing["created_by"]) != caller_user_id:
        raise OctopError(ErrorCode.FORBIDDEN, "仅创建人或管理员可删除该代码项目")
    with db.transaction() as conn:
        detach_deleted_code_source(conn, source_id, caller_user_id)
        conn.execute("DELETE FROM ai_team_code_sources WHERE source_id = ?", (source_id,))
    return {"deleted": True, "source_id": source_id}


def _parse_ls_remote(stdout: str) -> tuple[str, list[str], str]:
    default_branch = ""
    head_sha = ""
    branches: list[str] = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("ref: "):
            parts = line.split()
            if len(parts) >= 3 and parts[2] == "HEAD" and parts[1].startswith("refs/heads/"):
                default_branch = parts[1].removeprefix("refs/heads/")
            continue
        parts = line.split("\t", 1)
        if len(parts) != 2:
            continue
        sha, ref = parts[0].strip(), parts[1].strip()
        if ref == "HEAD" and not head_sha:
            head_sha = sha[:8]
        elif ref.startswith("refs/heads/"):
            bname = ref.removeprefix("refs/heads/")
            if bname and bname not in branches:
                branches.append(bname)
    if not default_branch:
        for preferred in ("main", "master"):
            if preferred in branches:
                default_branch = preferred
                break
        if not default_branch and branches:
            default_branch = branches[0]
    if default_branch and default_branch in branches:
        branches.remove(default_branch)
        branches.insert(0, default_branch)
    return default_branch, branches[:_MAX_BRANCHES], head_sha


def _list_top_entries(target_dir: Path) -> list[str]:
    entries: list[str] = []
    try:
        items = sorted(
            target_dir.iterdir(),
            key=lambda p: (not p.is_dir(), p.name.lower()),
        )
    except OSError:
        return []
    for item in items:
        if item.name in _SKIP_SCAN_DIRS or item.name.startswith("."):
            continue
        entries.append(f"{item.name}/" if item.is_dir() else item.name)
        if len(entries) >= 12:
            break
    return entries


async def probe_code_source_async(
    db: DatabasePool,
    caller_user_id: int,
    *,
    source_id: str | None = None,
    source_type: str = "git",
    location: str = "",
    subdirectory: str = "",
    credential: str = "",
    is_admin: bool = False,
    allowed_root: str | None = None,
    configured_git: str | None = None,
) -> dict[str, Any]:
    token = (credential or "").strip()
    if source_id:
        row = get_code_source_row(db, caller_user_id, source_id)
        source_type = str(row["source_type"])
        location = location.strip() or str(row["location"])
        if not subdirectory:
            subdirectory = str(row["subdirectory"] or "")
        if not token and source_type == "git":
            token = open_setting_secret(db, str(row["credential_enc"] or ""))

    if source_type not in _VALID_SOURCE_TYPES:
        raise AiTeamInputError("不支持的代码来源类型")
    sub = normalize_and_validate_subdirectory(subdirectory)

    if source_type == "git":
        url = normalize_and_validate_git_url(location)
        binary = await asyncio.to_thread(resolve_git_binary, configured_git)
        if binary is None:
            return {
                "ok": False,
                "source_type": "git",
                "is_git_repo": True,
                "suggested_name": _infer_name_from_location("git", url),
                "default_branch": "",
                "branches": [],
                "head_commit": "",
                "dirty_files": 0,
                "top_entries": [],
                "message": "当前运行环境未检测到 Git，请先安装 Git 后再检测远程仓库",
            }
        code, stdout, stderr = await _run_git_cmd(
            binary,
            ["ls-remote", "--symref", url, "HEAD", "refs/heads/*"],
            env=_git_env_for_remote(url, token),
            timeout=_GIT_PROBE_TIMEOUT_S,
        )
        if code != 0:
            err = _sanitize_git_error(stderr or stdout, token)
            hint = "无法连接到该 Git 仓库，请检查地址或访问凭据"
            if err:
                hint = f"{hint}：{err}"
            return {
                "ok": False,
                "source_type": "git",
                "is_git_repo": True,
                "suggested_name": _infer_name_from_location("git", url),
                "default_branch": "",
                "branches": [],
                "head_commit": "",
                "dirty_files": 0,
                "top_entries": [],
                "message": hint,
            }
        default_branch, branches, head_sha = _parse_ls_remote(stdout)
        return {
            "ok": True,
            "source_type": "git",
            "is_git_repo": True,
            "suggested_name": _infer_name_from_location("git", url),
            "default_branch": default_branch,
            "branches": branches,
            "head_commit": head_sha,
            "dirty_files": 0,
            "top_entries": [],
            "message": f"连接成功，已读取 {len(branches)} 个分支"
            + (f"（默认 {default_branch}）" if default_branch else ""),
        }

    resolved, norm_loc = await asyncio.to_thread(
        _validate_directory_access,
        location,
        source_type=source_type,
        is_admin=is_admin,
        allowed_root=allowed_root,
        subdirectory=sub,
    )
    target_dir = (resolved / sub).resolve() if sub else resolved
    top_entries = await asyncio.to_thread(_list_top_entries, target_dir)
    binary = await asyncio.to_thread(resolve_git_binary, configured_git)
    is_git = False
    default_branch = ""
    local_branches: list[str] = []
    head_sha = ""
    dirty_files = 0
    if binary is not None:
        code, out, _ = await _run_git_cmd(
            binary,
            ["rev-parse", "--is-inside-work-tree"],
            cwd=target_dir,
            timeout=5.0,
        )
        if code == 0 and out.strip().lower() == "true":
            is_git = True
            c1, b_out, _ = await _run_git_cmd(
                binary, ["rev-parse", "--abbrev-ref", "HEAD"], cwd=target_dir, timeout=5.0
            )
            if c1 == 0:
                cur = b_out.strip()
                if cur and cur != "HEAD":
                    default_branch = cur
            c2, s_out, _ = await _run_git_cmd(
                binary, ["rev-parse", "--short", "HEAD"], cwd=target_dir, timeout=5.0
            )
            if c2 == 0:
                head_sha = s_out.strip()[:12]
            c3, list_out, _ = await _run_git_cmd(
                binary,
                ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
                cwd=target_dir,
                timeout=5.0,
            )
            if c3 == 0:
                local_branches = [ln.strip() for ln in list_out.splitlines() if ln.strip()][
                    :_MAX_BRANCHES
                ]
                if default_branch and default_branch in local_branches:
                    local_branches.remove(default_branch)
                    local_branches.insert(0, default_branch)
            c4, st_out, _ = await _run_git_cmd(
                binary,
                ["status", "--porcelain"],
                cwd=target_dir,
                timeout=8.0,
            )
            if c4 == 0:
                dirty_files = sum(1 for ln in st_out.splitlines() if ln.strip())

    msg = (
        f"目录可用，已识别 Git 分支 {default_branch or '（未提交）'}"
        if is_git
        else "目录可用（普通代码文件夹，非 Git 仓库）"
    )
    if dirty_files > 0:
        msg += f" · 当前有 {dirty_files} 处未提交改动"
    return {
        "ok": True,
        "source_type": source_type,
        "location": "" if (source_type == "server_dir" and not is_admin) else norm_loc,
        "location_display": _display_location(source_type, norm_loc, is_admin=is_admin),
        "is_git_repo": is_git,
        "suggested_name": _infer_name_from_location(source_type, norm_loc),
        "default_branch": default_branch,
        "branches": local_branches,
        "head_commit": head_sha,
        "dirty_files": dirty_files,
        "top_entries": top_entries,
        "message": msg,
    }


def _scan_directory_snapshot(root: Path, subdirectory: str = "") -> dict[str, Any]:
    target = (root / subdirectory).resolve() if subdirectory else root.resolve()
    if not target.is_relative_to(root.resolve()) or not target.is_dir():
        return {"entries": [], "manifests": []}

    entries: list[str] = []
    manifest_dirs: list[Path] = [target]
    queue: deque[tuple[Path, int]] = deque([(target, 0)])

    while queue and len(entries) < _MAX_TREE_ENTRIES:
        curr, depth = queue.popleft()
        try:
            children = sorted(curr.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            continue
        shown_in_dir = 0
        for child in children:
            if len(entries) >= _MAX_TREE_ENTRIES:
                break
            if child.name in _SKIP_SCAN_DIRS or (
                child.name.startswith(".") and child.name not in {".env.example"}
            ):
                continue
            if depth >= 2 and shown_in_dir >= _MAX_CHILDREN_DEEP:
                break
            shown_in_dir += 1
            rel = child.relative_to(target).as_posix()
            if child.is_dir():
                entries.append(f"{rel}/")
                if depth < _MAX_SCAN_DEPTH:
                    queue.append((child, depth + 1))
                if depth < 2 and len(manifest_dirs) < 20:
                    manifest_dirs.append(child)
            else:
                entries.append(rel)

    manifests: list[dict[str, str]] = []
    seen_manifests: set[str] = set()
    remaining = _MAX_MANIFEST_CHARS
    for base_dir in manifest_dirs:
        if remaining <= 200:
            break
        for fname in _MANIFEST_NAMES:
            if remaining <= 200:
                break
            fp = base_dir / fname
            if not fp.is_file():
                continue
            rel_name = fp.relative_to(target).as_posix()
            if rel_name in seen_manifests:
                continue
            try:
                raw = fp.read_text(encoding="utf-8", errors="replace").strip()
            except OSError:
                continue
            if not raw:
                continue
            seen_manifests.add(rel_name)
            snippet = raw[: min(remaining, 1200)]
            manifests.append({"file": rel_name, "excerpt": snippet})
            remaining -= len(snippet)

    return {"entries": entries, "manifests": manifests}


def make_task_branch_name(group_id: str) -> str:
    tail = re.sub(r"[^a-z0-9]", "", group_id.lower().removeprefix("group_"))[-10:] or "task"
    return f"oteam/task-{tail}"


def build_initial_code_context(
    source_row: Any,
    *,
    branch: str = "",
    subdirectory: str = "",
    group_id: str = "",
) -> dict[str, Any]:
    source_type = str(source_row["source_type"])
    location = str(source_row["location"])
    effective_branch = (
        normalize_and_validate_branch(branch) if branch else str(source_row["default_branch"] or "")
    )
    effective_sub = (
        normalize_and_validate_subdirectory(subdirectory)
        if subdirectory
        else str(source_row["subdirectory"] or "")
    )
    is_git_like = source_type == "git" or bool(effective_branch)
    return {
        "source_id": str(source_row["source_id"]),
        "name": str(source_row["name"]),
        "source_type": source_type,
        "location": location,
        "branch": effective_branch,
        "subdirectory": effective_sub,
        "task_branch": make_task_branch_name(group_id) if (group_id and is_git_like) else "",
        "access_mode": "readonly_analysis",
        "sync_status": "pending",
        "sync_message": "",
        "head_commit": "",
        "recent_commits": [],
        "entries": [],
        "manifests": [],
    }


def format_task_code_source(group_row: Any, *, is_admin: bool = False) -> dict[str, Any] | None:
    keys = set(group_row.keys()) if hasattr(group_row, "keys") else set()
    ctx = _json_object(group_row["code_context_json"]) if "code_context_json" in keys else {}
    sid = str(group_row["code_source_id"] or "") if "code_source_id" in keys else ""
    if not sid and not (ctx.get("source_type") or ctx.get("location") or ctx.get("source_id")):
        return None
    source_type, location = str(ctx.get("source_type") or "git"), str(ctx.get("location") or "")
    branch = (
        str(group_row["code_branch"] or "")
        if "code_branch" in keys and group_row["code_branch"]
        else str(ctx.get("branch") or "")
    )
    subdirectory = (
        str(group_row["code_subdirectory"] or "")
        if "code_subdirectory" in keys and group_row["code_subdirectory"]
        else str(ctx.get("subdirectory") or "")
    )
    hide_raw = source_type == "server_dir" and not is_admin
    return {
        "source_id": sid or str(ctx.get("source_id") or ""),
        "name": str(ctx.get("name") or _infer_name_from_location(source_type, location)),
        "source_type": source_type,
        "location": "" if hide_raw else location,
        "location_display": _display_location(source_type, location, is_admin=is_admin)
        if location
        else "",
        "branch": branch,
        "subdirectory": subdirectory,
        "task_branch": str(ctx.get("task_branch") or ""),
        "access_mode": str(ctx.get("access_mode") or "readonly_analysis"),
        "sync_status": str(ctx.get("sync_status") or "pending"),
        "sync_message": str(ctx.get("sync_message") or ""),
        "head_commit": str(ctx.get("head_commit") or ""),
        "file_count_preview": len(ctx.get("entries") or []),
    }


def touch_code_source_used(conn: Any, source_id: str) -> None:
    conn.execute(
        "UPDATE ai_team_code_sources SET last_used_at = ? WHERE source_id = ?",
        (_now(), source_id),
    )


async def refresh_task_code_snapshot_async(
    db: DatabasePool,
    group_id: str,
    *,
    octop_home: Path | None = None,
    configured_git: str | None = None,
    lease: tuple[str, str] | None = None,
) -> dict[str, Any] | None:
    """Inspect linked codebase (local dir or shallow-cached Git repo) for AI prompt grounding."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT code_source_id, code_branch, code_subdirectory, code_context_json "
            "FROM bot_groups WHERE group_id = ? AND control_scope = ''",
            (group_id,),
        ).fetchone()
        if row is None:
            return None
        sid = str(row["code_source_id"] or "")
        snapshot = row["code_context_json"] or ""
        ctx = _json_object(snapshot)
        has_code_ctx = bool(ctx.get("source_type") or ctx.get("location") or ctx.get("source_id"))
        if not sid and not has_code_ctx:
            return None
        source_row = (
            conn.execute(
                "SELECT * FROM ai_team_code_sources WHERE source_id = ?", (sid,)
            ).fetchone()
            if sid
            else None
        )

    if source_row is not None and not has_code_ctx:
        preserved_ws = ctx.get("task_workspace") if isinstance(ctx, dict) else None
        ctx = build_initial_code_context(
            source_row,
            branch=str(row["code_branch"] or ""),
            subdirectory=str(row["code_subdirectory"] or ""),
            group_id=group_id,
        )
        if preserved_ws is not None:
            ctx["task_workspace"] = preserved_ws

    source_type = str(ctx.get("source_type") or "")
    location = str(ctx.get("location") or "")
    branch = str(row["code_branch"] or ctx.get("branch") or "")
    sub = str(row["code_subdirectory"] or ctx.get("subdirectory") or "")
    binary = await asyncio.to_thread(resolve_git_binary, configured_git)

    updated = dict(ctx)
    updated["branch"] = branch
    updated["subdirectory"] = sub
    target_dir: Path | None = None

    if source_type in {"local_dir", "server_dir"}:
        try:
            resolved = await asyncio.to_thread(
                assert_safe_host_path, location, restrict_to_home=False, restrict_to_root=None
            )
            if resolved.is_dir():
                target_dir = resolved
                updated["sync_status"] = "ready"
                updated["sync_message"] = "已读取目录代码结构"
            else:
                updated["sync_status"] = "unreachable"
                updated["sync_message"] = "绑定的代码目录当前不存在"
        except ValueError as exc:
            updated["sync_status"] = "unreachable"
            updated["sync_message"] = f"目录校验未通过：{exc}"
    elif source_type == "git":
        if binary is None:
            updated["sync_status"] = "unreachable"
            updated["sync_message"] = "当前环境未安装 Git，未能拉取仓库快照"
        else:
            token = (
                open_setting_secret(db, str(source_row["credential_enc"] or ""))
                if source_row is not None
                else ""
            )
            safe_gid = re.sub(r"[^A-Za-z0-9._-]", "_", group_id)
            cache_dir = PathLayout.resolve(octop_home).ai_team_repos_dir / safe_gid
            env = _git_env_for_remote(location, token)
            try:
                cache_dir.parent.mkdir(parents=True, exist_ok=True)
                if (cache_dir / ".git").exists():
                    fetch_args = ["fetch", "--depth", "1", "origin"]
                    if branch:
                        fetch_args.append(branch)
                    c_f, out_f, err_f = await _run_git_cmd(
                        binary, fetch_args, cwd=cache_dir, env=env, timeout=_GIT_SYNC_TIMEOUT_S
                    )
                    if c_f == 0:
                        await _run_git_cmd(
                            binary,
                            ["checkout", "--force", "FETCH_HEAD"],
                            cwd=cache_dir,
                            env=env,
                            timeout=10.0,
                        )
                        target_dir = cache_dir
                        updated["sync_status"] = "ready"
                        updated["sync_message"] = "已同步远程仓库只读快照"
                    else:
                        target_dir = cache_dir
                        updated["sync_status"] = "stale"
                        updated["sync_message"] = (
                            f"同步最新分支失败，已回退本地缓存：{_sanitize_git_error(err_f or out_f, token)}"
                        )
                else:
                    clone_args = ["clone", "--depth", "1", "--single-branch"]
                    if branch:
                        clone_args.extend(["--branch", branch])
                    clone_args.extend([location, str(cache_dir)])
                    c_c, out_c, err_c = await _run_git_cmd(
                        binary, clone_args, env=env, timeout=_GIT_SYNC_TIMEOUT_S
                    )
                    if c_c == 0 and cache_dir.is_dir():
                        target_dir = cache_dir
                        updated["sync_status"] = "ready"
                        updated["sync_message"] = "已拉取远程仓库只读快照"
                    else:
                        updated["sync_status"] = "unreachable"
                        updated["sync_message"] = (
                            f"拉取远程仓库失败：{_sanitize_git_error(err_c or out_c, token)}"
                        )
            except OSError as exc:
                updated["sync_status"] = "unreachable"
                updated["sync_message"] = f"准备仓库缓存目录失败：{exc}"

    if target_dir is not None:
        scan = await asyncio.to_thread(_scan_directory_snapshot, target_dir, sub)
        updated["entries"] = scan["entries"]
        updated["manifests"] = scan["manifests"]
        if binary is not None:
            git_cwd = (
                (target_dir / sub).resolve() if sub and (target_dir / sub).is_dir() else target_dir
            )
            c_sha, out_sha, _ = await _run_git_cmd(
                binary, ["rev-parse", "--short", "HEAD"], cwd=git_cwd, timeout=5.0
            )
            if c_sha == 0 and out_sha.strip():
                updated["head_commit"] = out_sha.strip()[:12]
            if not updated.get("branch"):
                c_br, out_br, _ = await _run_git_cmd(
                    binary, ["rev-parse", "--abbrev-ref", "HEAD"], cwd=git_cwd, timeout=5.0
                )
                if c_br == 0 and out_br.strip() and out_br.strip() != "HEAD":
                    updated["branch"] = out_br.strip()
            c_log, out_log, _ = await _run_git_cmd(
                binary, ["log", "-n", "5", "--oneline"], cwd=git_cwd, timeout=5.0
            )
            if c_log == 0:
                updated["recent_commits"] = [
                    ln.strip()[:140] for ln in out_log.splitlines() if ln.strip()
                ][:5]

    with db.transaction() as conn:
        if not lease_still_valid(conn, group_id, lease):
            return updated
        conn.execute(
            """UPDATE bot_groups SET code_context_json = ? WHERE group_id = ? AND control_scope = ''
               AND COALESCE(code_source_id, '') = ? AND COALESCE(code_context_json, '') = ?""",
            (json.dumps(updated, ensure_ascii=False), group_id, sid, snapshot),
        )
    return updated


def build_code_context_prompt_block(ctx: dict[str, Any] | None, *, writable: bool = False) -> str:
    if not ctx or not (ctx.get("source_type") or ctx.get("location") or ctx.get("name")):
        return ""
    source_label = {
        "git": "Git 远程仓库",
        "local_dir": "本机代码目录",
        "server_dir": "服务器代码目录",
    }.get(str(ctx.get("source_type") or ""), "代码项目")
    mode_header = (
        "【关联代码项目上下文（工作区可执行模式：规划与检查阶段只读，执行阶段可在任务工作区内修改代码与运行测试）】"
        if writable
        else "【关联代码项目上下文（只读分析模式：当前流程输出方案与具体改动指引，不直接改写磁盘代码）】"
    )
    lines = [
        mode_header,
        f"- 项目名称：{ctx.get('name') or '未命名项目'}（{source_label}）",
    ]
    if ctx.get("branch"):
        lines.append(f"- 目标分支：{ctx['branch']}")
    if ctx.get("task_branch"):
        lines.append(f"- 建议任务隔离分支：{ctx['task_branch']}")
    if ctx.get("subdirectory"):
        lines.append(f"- 关注子目录：{ctx['subdirectory']}")
    if ctx.get("head_commit"):
        lines.append(f"- 基线提交：{ctx['head_commit']}")
    if ctx.get("sync_status") != "ready" and ctx.get("sync_message"):
        lines.append(f"- 同步状态：{ctx['sync_message']}（请勿编造未读取到的源码内容）")
    recent = ctx.get("recent_commits") or []
    if recent:
        lines.append("- 最近提交记录：")
        lines.extend(f"  - {item}" for item in recent[:5])
    entries = ctx.get("entries") or []
    if entries:
        shown = entries[:_MAX_TREE_ENTRIES]
        lines.append(f"- 目录结构摘要（前 {len(shown)} 项）：")
        lines.append("  " + ", ".join(shown))
    manifests = ctx.get("manifests") or []
    for m in manifests:
        fname = m.get("file")
        excerpt = m.get("excerpt")
        if fname and excerpt:
            lines.append(f"- 关键文件摘录 `{fname}`：\n```\n{excerpt}\n```")
    return "\n".join(lines)
