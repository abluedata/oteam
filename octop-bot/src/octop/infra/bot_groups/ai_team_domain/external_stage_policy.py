"""Stage permission policy, safe child environment, and strict option helpers for ACP stages.

Extracted from ``external_runner.py`` so stage security rules stay isolated,
testable, and well under the 600-line module size cap.
"""

from __future__ import annotations

import logging
import os
import re
import shlex
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Literal

from octop.infra.utils.network_policy import child_network

logger = logging.getLogger(__name__)

StageKind = Literal["planning", "executing", "checking"]

READONLY_SESSION_MODE: dict[str, str] = {
    "codex": "read-only",
    "antigravity": "plan",
    "pi": "read-only",
}
EXECUTE_SESSION_MODE: dict[str, str] = {
    "codex": "auto",
    "antigravity": "auto",
    "pi": "workspace-write",
}
READONLY_STAGE_NOTE = (
    "【当前阶段权限】当前为只读规划/检查阶段，严禁写入/修改/删除文件或执行构建、安装、测试等变更命令；"
    "允许在当前工作目录内使用只读文件读取和只读目录/搜索命令（如 ls、find、rg、grep、git status/log）快速定位关键代码。"
    "请先高效查看目录结构再按需读取关键文件，避免盲目猜测不存在的文件路径，直接按要求格式输出结果。"
)
DENIED_FALLBACK_PROMPT = (
    "上述受限工具已被当前阶段权限策略拦截。请勿再调用写入、变更命令或越界工具，"
    "直接按要求格式输出本阶段结果。"
)

_HARD_WRITE_KEYWORDS = (
    "write",
    "edit",
    "delete",
    "remove",
    "apply_patch",
    "create",
    "replace",
    "mkdir",
    "move",
    "rename",
)
_SHELL_KEYWORDS = (
    "shell",
    "terminal",
    "exec",
    "command",
    "bash",
    "powershell",
)
_READONLY_SAFE_TOOL_KINDS = frozenset({"read", "search", "think"})
_READONLY_SAFE_TITLE_TOKENS = (
    "read",
    "search",
    "grep",
    "rg",
    "glob",
    "find",
    "list",
    "ls",
    "outline",
    "view",
    "inspect",
    "cat",
    "stat",
    "git_status",
    "git_log",
    "git_diff",
    "think",
)
_READONLY_SHELL_CMDS = frozenset(
    {
        "ls",
        "ll",
        "dir",
        "tree",
        "pwd",
        "find",
        "fd",
        "rg",
        "grep",
        "egrep",
        "fgrep",
        "ag",
        "cat",
        "head",
        "tail",
        "wc",
        "stat",
        "file",
        "nl",
        "cut",
        "sort",
        "uniq",
        "tr",
        "basename",
        "dirname",
        "realpath",
        "which",
        "echo",
    }
)
_READONLY_GIT_SUBCMDS = frozenset(
    {
        "status",
        "log",
        "diff",
        "show",
        "branch",
        "tag",
        "rev-parse",
        "ls-files",
        "ls-tree",
        "grep",
        "blame",
        "shortlog",
        "describe",
    }
)
_GIT_BRANCH_TAG_MUTATING_FLAGS = frozenset(
    {
        "-d",
        "-D",
        "-m",
        "-M",
        "-c",
        "-C",
        "-f",
        "-u",
        "--delete",
        "--move",
        "--copy",
        "--force",
        "--set-upstream-to",
        "--unset-upstream",
        "--edit-description",
        "--annotate",
        "-a",
        "-s",
        "--sign",
    }
)
_FIND_MUTATING_FLAGS = frozenset(
    {"-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"}
)
_FD_MUTATING_FLAGS = frozenset({"-x", "--exec", "-X", "--exec-batch"})
_STDERR_DEVNULL_RE = re.compile(r"(?:^|\s)2>\s*(?:/dev/null|&1)(?=\s|$)")

_SAFE_HOST_ENV_KEYS = frozenset(
    {
        "PATH",
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TERM",
        "TMPDIR",
        "TEMP",
        "TMP",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "SECURITYSESSIONID",
        "SSH_AUTH_SOCK",
        "SYSTEMROOT",
        "SYSTEMDRIVE",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMDATA",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "NODE_EXTRA_CA_CERTS",
        "REQUESTS_CA_BUNDLE",
        "CODEX_HOME",
        "NPM_CONFIG_CACHE",
    }
)


def build_safe_stage_env(cfg_env: Mapping[str, str]) -> dict[str, str]:
    """Construct a minimal child environment without leaking Oteam DB/API/secret variables."""
    env: dict[str, str] = {}
    for key, val in os.environ.items():
        if key.upper() in _SAFE_HOST_ENV_KEYS and isinstance(val, str):
            env[key] = val
    for key, val in cfg_env.items():
        if isinstance(val, str):
            env[key] = val
    env.setdefault("PYTHONUTF8", "1")
    return child_network(env) or env


def pick_permission_option(options: Any, *, allow: bool) -> str | None:
    if not isinstance(options, list):
        return None
    preferred_kinds = (
        ("allow_always", "allow_once", "allow")
        if allow
        else ("reject_once", "reject_always", "reject", "deny")
    )
    name_tokens = (
        ("allow", "approve", "yes", "允许", "同意")
        if allow
        else ("reject", "deny", "decline", "refuse", "拒绝", "不允许")
    )
    parsed: list[tuple[str, str, str]] = []
    for opt in options:
        oid = str(
            (opt.get("optionId") or opt.get("option_id"))
            if isinstance(opt, dict)
            else (getattr(opt, "optionId", None) or getattr(opt, "option_id", None) or "")
        )
        kind = str(
            (opt.get("kind") if isinstance(opt, dict) else getattr(opt, "kind", None)) or ""
        ).lower()
        name = str(
            (opt.get("name") if isinstance(opt, dict) else getattr(opt, "name", None)) or ""
        ).lower()
        parsed.append((oid, kind, name))
    for preferred in preferred_kinds:
        for oid, kind, _ in parsed:
            if oid and kind == preferred:
                return oid
    for oid, _, name in parsed:
        if oid and any(tok in name for tok in name_tokens):
            return oid
    return None


def extract_shell_command(raw_input: Any) -> str:
    if isinstance(raw_input, str):
        return raw_input.strip()
    if isinstance(raw_input, dict):
        for key in ("command", "CommandLine", "cmd", "script", "input"):
            val = raw_input.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
        args = raw_input.get("args")
        if isinstance(args, list) and args and all(isinstance(a, str) for a in args):
            return shlex.join(args)
    return ""


def _is_outside_workspace(title: str, raw_input: Any, workspace: Path) -> bool:
    text = f"{title} {raw_input or ''}".lower()
    if any(bad in text for bad in ("rm -rf /", "format c:", "del /s /q c:\\", "git push")):
        return True
    if isinstance(raw_input, dict):
        ws_root = workspace.resolve()
        for key in ("path", "file_path", "target", "cwd", "directory", "Path"):
            val = raw_input.get(key)
            if isinstance(val, str) and val.strip():
                candidate = Path(val.strip())
                resolved = (
                    candidate.resolve()
                    if candidate.is_absolute()
                    else (ws_root / candidate).resolve()
                )
                try:
                    resolved.relative_to(ws_root)
                except ValueError:
                    return True
    return False


def _path_token_escapes_workspace(token: str, ws_root: Path) -> bool:
    cleaned = token.strip()
    if not cleaned or cleaned == "/dev/null":
        return False
    if cleaned.startswith("~"):
        return True
    if cleaned.startswith("-"):
        if "=" in cleaned:
            _, rhs = cleaned.split("=", 1)
            return _path_token_escapes_workspace(rhs, ws_root)
        return False
    normalized = cleaned.replace("\\", "/")
    if ".." in normalized.split("/"):
        return True
    if normalized.startswith("/") or (len(normalized) >= 2 and normalized[1] == ":"):
        try:
            resolved = Path(cleaned).resolve()
            resolved.relative_to(ws_root)
        except (OSError, ValueError):
            return True
    return False


def _is_readonly_git_segment(tokens: list[str], ws_root: Path) -> bool:
    idx = 1
    while idx < len(tokens):
        tok = tokens[idx]
        if tok in {"--no-pager", "-P", "--literal-pathspecs"}:
            idx += 1
            continue
        if tok == "-C":
            if idx + 1 >= len(tokens) or _path_token_escapes_workspace(tokens[idx + 1], ws_root):
                return False
            idx += 2
            continue
        if tok.startswith("-"):
            return False
        break
    if idx >= len(tokens):
        return False
    subcmd = tokens[idx].lower()
    if subcmd not in _READONLY_GIT_SUBCMDS:
        return False
    rest = tokens[idx + 1 :]
    if any(arg == "--output" or arg.startswith("--output=") for arg in rest):
        return False
    if subcmd in {"branch", "tag"}:
        for arg in rest:
            if subcmd == "branch" and arg in {
                "-a",
                "--all",
                "-r",
                "--remotes",
                "-v",
                "-vv",
                "--list",
                "--show-current",
                "--merged",
                "--no-merged",
            }:
                continue
            if subcmd == "tag" and arg in {"-l", "--list", "-n", "--contains", "--points-at"}:
                continue
            if arg in _GIT_BRANCH_TAG_MUTATING_FLAGS or not arg.startswith("-"):
                return False
    return True


def _is_readonly_shell_command(raw_input: Any, workspace: Path) -> bool:
    cmd = extract_shell_command(raw_input)
    if not cmd or len(cmd) > 2000:
        return False
    if "\n" in cmd or "\r" in cmd or "`" in cmd or "$(" in cmd or "<(" in cmd or ">(" in cmd:
        return False
    cleaned = _STDERR_DEVNULL_RE.sub(" ", cmd).strip()
    if not cleaned:
        return False
    try:
        lexer = shlex.shlex(cleaned, posix=True, punctuation_chars=";&|<>")
        lexer.whitespace_split = True
        tokens = list(lexer)
    except ValueError:
        return False
    if not tokens:
        return False

    ws_root = workspace.resolve()
    segments: list[list[str]] = []
    curr: list[str] = []
    for tok in tokens:
        if tok in {"|", "&&", "||", ";"}:
            if not curr:
                return False
            segments.append(curr)
            curr = []
            continue
        if tok in {">", ">>", "<", "<<", "<>", ">|", "&", "&>", "&>>"} or tok.startswith(
            (">", "<")
        ):
            return False
        curr.append(tok)
    if not curr:
        return False
    segments.append(curr)

    for seg in segments:
        exe = Path(seg[0]).name.lower()
        args = seg[1:]
        if any(_path_token_escapes_workspace(arg, ws_root) for arg in args):
            return False
        if exe == "git":
            if not _is_readonly_git_segment(seg, ws_root):
                return False
            continue
        if exe == "sed":
            if any(
                arg == "-i" or arg.startswith(("-i", "--in-place", "-f", "--file")) for arg in args
            ):
                return False
            if "-n" not in args:
                return False
            continue
        if exe not in _READONLY_SHELL_CMDS:
            return False
        if exe == "find" and any(
            arg in _FIND_MUTATING_FLAGS or arg.startswith(("-exec", "-ok", "-fprint"))
            for arg in args
        ):
            return False
        if exe == "fd" and any(arg in _FD_MUTATING_FLAGS for arg in args):
            return False
    return True


def is_stage_tool_allowed(
    stage: StageKind,
    title: str,
    kind: str,
    raw_input: Any,
    workspace: Path,
) -> tuple[bool, str]:
    """Enforce strict read-only plan/check allowlist vs workspace-scoped execute policy."""
    if _is_outside_workspace(title, raw_input, workspace):
        return False, "outside_workspace"
    if stage in {"planning", "checking"}:
        clean_kind = (kind or "").strip().lower()
        clean_title = (title or "").strip().lower()
        combined = f"{clean_kind} {clean_title}"
        if any(kw in combined for kw in _HARD_WRITE_KEYWORDS):
            return False, "readonly_stage"
        if any(kw in combined for kw in _SHELL_KEYWORDS):
            if _is_readonly_shell_command(raw_input, workspace):
                return True, "ok"
            return False, "readonly_stage"
        if clean_kind in _READONLY_SAFE_TOOL_KINDS:
            return True, "ok"
        if any(tok in clean_title for tok in _READONLY_SAFE_TITLE_TOKENS):
            return True, "ok"
        return False, "readonly_stage"
    return True, "ok"


def describe_tool_call(update: Any) -> str:
    """Build a concise human-readable label for a tool call progress event."""
    title = str(getattr(update, "title", None) or getattr(update, "kind", None) or "tool").strip()
    raw_input = getattr(update, "raw_input", None) or getattr(update, "rawInput", None)
    detail = ""
    if isinstance(raw_input, dict):
        for key in ("Path", "path", "file_path", "target"):
            val = raw_input.get(key)
            if isinstance(val, str) and val.strip():
                p = val.strip().strip('"').replace("\\", "/")
                parts = [seg for seg in p.split("/") if seg]
                detail = "/".join(parts[-2:]) if len(parts) >= 2 else (parts[0] if parts else p)
                break
        if not detail:
            cmd = extract_shell_command(raw_input)
            if cmd:
                detail = cmd.replace("\n", " ").strip()[:80]
        if not detail:
            for key in ("pattern", "query", "Role", "TypeName"):
                val = raw_input.get(key)
                if isinstance(val, str) and val.strip():
                    detail = val.strip().strip('"')[:60]
                    break
    if not detail:
        locs = getattr(update, "locations", None)
        if isinstance(locs, list) and locs:
            loc_path = str(getattr(locs[0], "path", None) or "").strip().replace("\\", "/")
            if loc_path:
                parts = [seg for seg in loc_path.split("/") if seg]
                detail = "/".join(parts[-2:]) if len(parts) >= 2 else loc_path
    if detail and detail.lower() not in title.lower():
        return f"{title}: {detail}"[:160]
    return title[:160]


async def apply_stage_session_options(
    conn: Any,
    session_id: str,
    *,
    runner: str,
    model: str = "",
    thought_level: str = "",
    session: Any | None = None,
    strict: bool = False,
) -> str | None:
    """Apply ACP model/thought_level options; return an error detail string when *strict* fails."""
    clean_model = (model or "").strip()
    clean_thought = (thought_level or "").strip()
    if not clean_model and not clean_thought:
        return None

    from octop.infra.agents.settings.execution_engine_catalog import extract_session_catalog

    # A missing Pi model must not silently route the task to a different provider.
    strict = strict or runner == "pi"
    catalog = extract_session_catalog(session) if session is not None else {}
    adv_models = set(catalog.get("available_models") or [])
    if strict and clean_model and adv_models and clean_model not in adv_models:
        return f"模型 {clean_model} 不在当前 {runner} 可用模型列表中"

    thought_opts = {
        str(opt.get("id") or "")
        for opt in (catalog.get("thought_level_options") or [])
        if isinstance(opt, dict) and opt.get("id")
    }
    # Pi validates levels against the requested model after applying it.
    if (
        runner != "pi"
        and strict
        and clean_thought
        and thought_opts
        and clean_thought not in thought_opts
    ):
        return f"思考档位 {clean_thought} 不受当前 {runner} 模型支持"

    setter = getattr(conn, "set_config_option", None)
    if not callable(setter) or not session_id:
        if strict:
            return f"{runner} 会话不支持动态设置模型或思考档位"
        return None

    if clean_model:
        try:
            await setter(config_id="model", session_id=session_id, value=clean_model)
        except Exception as exc:
            logger.warning("ACP set_config_option(model=%s) failed: %s", clean_model, exc)
            if strict:
                return f"设置模型 {clean_model} 失败：{exc}"

    if clean_thought:
        discovered = str(catalog.get("thought_level_config_id") or "").strip()
        if discovered:
            candidates: tuple[str, ...] = (discovered,)
        elif runner == "codex":
            candidates = ("reasoning_effort", "thought_level")
        else:
            candidates = ("thought_level", "reasoning_effort")
        last_exc: Exception | None = None
        applied = False
        for cfg_id in candidates:
            try:
                await setter(config_id=cfg_id, session_id=session_id, value=clean_thought)
                applied = True
                break
            except Exception as exc:
                last_exc = exc
        if not applied:
            logger.warning(
                "ACP set_config_option(thought_level=%s) failed: %s", clean_thought, last_exc
            )
            if strict:
                return f"设置思考档位 {clean_thought} 失败：{last_exc}"
    return None


__all__ = [
    "DENIED_FALLBACK_PROMPT",
    "EXECUTE_SESSION_MODE",
    "READONLY_SESSION_MODE",
    "READONLY_STAGE_NOTE",
    "StageKind",
    "apply_stage_session_options",
    "build_safe_stage_env",
    "describe_tool_call",
    "extract_shell_command",
    "is_stage_tool_allowed",
    "pick_permission_option",
]
