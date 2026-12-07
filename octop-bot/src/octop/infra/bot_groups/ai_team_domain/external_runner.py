"""Run one AI Team pipeline stage directly through an unmodified local ACP external agent.

Enforces stage-scoped permission boundaries:
- ``planning`` / ``checking``: strictly read-only (cancels write/shell requests and
  requests ``read-only`` / ``plan`` ACP session mode when supported).
- ``executing``: auto-approves workspace-scoped reads, writes, and verification
  commands inside the isolated ``TaskWorkspace.work_dir``, while rejecting
  dangerous path traversal outside the workspace.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import shlex
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, cast

from octop.infra.agents.settings.acp_host import _kill_process
from octop.infra.agents.settings.execution_engine import (
    _classify_account_error,
    detect_external_error_reply,
    external_agent_label,
    external_runner_config_for,
)

logger = logging.getLogger(__name__)

StageKind = Literal["planning", "executing", "checking"]

_STAGE_TIMEOUT_S = 600.0
_READONLY_SESSION_MODE: dict[str, str] = {
    "codex": "read-only",
    "antigravity": "plan",
}
_EXECUTE_SESSION_MODE: dict[str, str] = {
    "codex": "auto",
    "antigravity": "auto",
}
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
    {
        "-delete",
        "-exec",
        "-execdir",
        "-ok",
        "-okdir",
        "-fprint",
        "-fprint0",
        "-fprintf",
        "-fls",
    }
)
_FD_MUTATING_FLAGS = frozenset({"-x", "--exec", "-X", "--exec-batch"})
_STDERR_DEVNULL_RE = re.compile(r"(?:^|\s)2>\s*(?:/dev/null|&1)(?=\s|$)")


@dataclass(frozen=True)
class ExternalStageResult:
    text: str | None
    ok: bool
    error_code: str = ""
    error_message: str = ""
    session_id: str = ""
    tool_events: int = 0


def _extract_text(content: Any) -> str:
    if hasattr(content, "text") and isinstance(getattr(content, "text", None), str):
        return str(content.text)
    if isinstance(content, list):
        return "".join(_extract_text(item) for item in content)
    if isinstance(content, dict) and content.get("type") == "text":
        return str(content.get("text") or "")
    return ""


_READONLY_STAGE_NOTE = (
    "【当前阶段权限】当前为只读规划/检查阶段，严禁写入/修改/删除文件或执行构建、安装、测试等变更命令；"
    "允许在当前工作目录内使用只读文件读取和只读目录/搜索命令（如 ls、find、rg、grep、git status/log）快速定位关键代码。"
    "请先高效查看目录结构再按需读取关键文件，避免盲目猜测不存在的文件路径，直接按要求格式输出结果。"
)
_DENIED_FALLBACK_PROMPT = (
    "上述受限工具已被当前阶段权限策略拦截。请勿再调用写入、变更命令或越界工具，"
    "直接按要求格式输出本阶段结果。"
)


def _opt_field(opt: Any, *keys: str) -> str:
    for key in keys:
        val = opt.get(key) if isinstance(opt, dict) else getattr(opt, key, None)
        if val:
            return str(val)
    return ""


def _pick_permission_option(options: Any, *, allow: bool) -> str | None:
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
    parsed = [
        (
            _opt_field(opt, "optionId", "option_id"),
            _opt_field(opt, "kind").lower(),
            _opt_field(opt, "name").lower(),
        )
        for opt in options
    ]
    for preferred in preferred_kinds:
        for oid, kind, _ in parsed:
            if oid and kind == preferred:
                return oid
    for oid, _, name in parsed:
        if oid and any(tok in name for tok in name_tokens):
            return oid
    return None


def _is_outside_workspace(title: str, raw_input: Any, workspace: Path) -> bool:
    """Reject obvious path traversal, destructive commands, or remote pushes."""
    text = f"{title} {raw_input or ''}".lower()
    if any(bad in text for bad in ("rm -rf /", "format c:", "del /s /q c:\\", "git push")):
        return True
    if isinstance(raw_input, dict):
        ws_root = workspace.resolve()
        for key in ("path", "file_path", "target", "cwd", "directory"):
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


def _extract_shell_command(raw_input: Any) -> str:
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
    # Reject explicit parent directory traversal components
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
            # Reject config/worktree/git-dir overrides or unknown global flags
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
        # Allow listing flags only; reject create/delete/rename operations
        for arg in rest:
            if subcmd == "branch" and arg in {"-a", "--all", "-r", "--remotes", "-v", "-vv", "--list", "--show-current", "--merged", "--no-merged"}:
                continue
            if subcmd == "tag" and arg in {"-l", "--list", "-n", "--contains", "--points-at"}:
                continue
            if arg in _GIT_BRANCH_TAG_MUTATING_FLAGS or not arg.startswith("-"):
                return False
    return True


def _is_readonly_shell_command(raw_input: Any, workspace: Path) -> bool:
    """Allow strictly read-only inspection commands scoped inside *workspace*."""
    cmd = _extract_shell_command(raw_input)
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
        if tok in {">", ">>", "<", "<<", "<>", ">|", "&", "&>", "&>>"} or tok.startswith((">", "<")):
            # Any unquoted redirection or backgrounding is forbidden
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
                arg == "-i" or arg.startswith(("-i", "--in-place", "-f", "--file"))
                for arg in args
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
    """Enforce read-only plan/check vs workspace-scoped execute permission policy."""
    if _is_outside_workspace(title, raw_input, workspace):
        return False, "outside_workspace"
    if stage in {"planning", "checking"}:
        combined = f"{kind} {title}".lower()
        if any(kw in combined for kw in _HARD_WRITE_KEYWORDS):
            return False, "readonly_stage"
        if any(kw in combined for kw in _SHELL_KEYWORDS):
            if _is_readonly_shell_command(raw_input, workspace):
                return True, "ok"
            return False, "readonly_stage"
        return True, "ok"
    return True, "ok"


def _describe_tool_call(update: Any) -> str:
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
            cmd = _extract_shell_command(raw_input)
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


class _TeamStageAcpClient:
    """Minimal ACP client that enforces stage permissions and streams progress to AI Team SSE."""

    def __init__(
        self,
        *,
        stage: StageKind,
        workspace: Path,
        on_delta: Callable[[str], None] | None,
        on_event: Callable[[str, dict[str, Any]], None] | None,
    ) -> None:
        self._stage = stage
        self._workspace = workspace
        self._on_delta = on_delta
        self._on_event = on_event
        self.text = ""
        self.tool_events = 0
        self.denied_reasons: list[str] = []
        self._thought_buf = ""
        self._last_thought_emit = 0.0
        self._last_thought_len = 0

    def on_connect(self, conn: Any) -> None:
        _ = conn

    async def request_permission(self, *_args: Any, **kwargs: Any) -> Any:
        from acp.schema import AllowedOutcome, DeniedOutcome, RequestPermissionResponse

        tool_call = kwargs.get("tool_call") or (_args[1] if len(_args) >= 2 else None)
        options = kwargs.get("options") or (_args[2] if len(_args) >= 3 else None)
        title = str(getattr(tool_call, "title", None) or "")
        kind = str(getattr(tool_call, "kind", None) or "").lower()
        raw_input = getattr(tool_call, "raw_input", None) or getattr(tool_call, "rawInput", None)

        allowed, reason = is_stage_tool_allowed(
            self._stage, title, kind, raw_input, self._workspace
        )
        if not allowed:
            self.denied_reasons.append(reason)
            if reason == "outside_workspace" and self._on_event is not None:
                self._on_event(
                    "permission_blocked",
                    {"stage": self._stage, "title": title[:160]},
                )

        option_id = _pick_permission_option(options, allow=allowed)
        if option_id:
            return RequestPermissionResponse(
                outcome=AllowedOutcome(outcome="selected", option_id=option_id)
            )
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))

    async def session_update(self, *_args: Any, **kwargs: Any) -> None:
        update = kwargs.get("update")
        if update is None and len(_args) >= 2:
            update = _args[1]
        if update is None:
            return
        type_name = type(update).__name__
        if type_name == "AgentMessageChunk":
            piece = _extract_text(getattr(update, "content", None))
            if piece:
                if not self.text or not piece.startswith(self.text):
                    self.text += piece
                    delta = piece
                else:
                    delta = piece[len(self.text) :]
                    self.text = piece
                if delta and not detect_external_error_reply(self.text):
                    if self._on_delta is not None:
                        self._on_delta(delta)
                    elif self._stage == "planning" and self._on_event is not None:
                        self._on_event(
                            "stage_delta",
                            {"stage": self._stage, "delta": delta},
                        )
            return
        if type_name == "AgentThoughtChunk":
            piece = _extract_text(getattr(update, "content", None))
            if piece:
                if not self._thought_buf or not piece.startswith(self._thought_buf):
                    self._thought_buf += piece
                else:
                    self._thought_buf = piece
                if len(self._thought_buf) > 1200:
                    self._thought_buf = self._thought_buf[-1200:]
                now = time.monotonic()
                if self._on_event is not None and (
                    self._last_thought_emit == 0.0
                    or now - self._last_thought_emit >= 0.35
                    or len(self._thought_buf) - self._last_thought_len >= 80
                ):
                    self._last_thought_emit = now
                    self._last_thought_len = len(self._thought_buf)
                    snippet = " ".join(self._thought_buf[-260:].split())
                    if snippet:
                        self._on_event(
                            "thinking_progress",
                            {"stage": self._stage, "text": snippet},
                        )
            return
        if type_name in {"ToolCallStart", "ToolCallProgress"} or hasattr(update, "tool_call_id"):
            self.tool_events += 1
            status = str(getattr(update, "status", None) or "running")
            title = _describe_tool_call(update)
            event_name = "tool_finished" if status in {"completed", "failed"} else "tool_progress"
            if self._on_event is not None:
                self._on_event(
                    event_name,
                    {
                        "stage": self._stage,
                        "call_id": str(getattr(update, "tool_call_id", "") or ""),
                        "title": title,
                        "kind": str(getattr(update, "kind", None) or ""),
                        "status": status,
                    },
                )

    async def write_text_file(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    async def read_text_file(self, *_args: Any, **_kwargs: Any) -> dict[str, str]:
        return {"content": ""}

    async def create_terminal(self, *_args: Any, **_kwargs: Any) -> dict[str, str]:
        return {"terminalId": ""}

    async def terminal_output(self, *_args: Any, **_kwargs: Any) -> dict[str, str]:
        return {"output": "", "truncated": "false"}

    async def release_terminal(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    async def wait_for_terminal_exit(self, *_args: Any, **_kwargs: Any) -> dict[str, int]:
        return {"exitCode": 0}

    async def kill_terminal(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    async def ext_method(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        _ = method, params
        return {}

    async def ext_notification(self, method: str, params: dict[str, Any]) -> None:
        _ = method, params


_MODEL_UNAVAILABLE_SIGNALS = (
    "plan model not specified",
    "must specify a valid model",
    "model not specified",
    "failed to get model config",
    "model not found",
    "invalid model",
)


def _classify_external_error_code(raw: str) -> str:
    lower = (raw or "").lower()
    if any(sig in lower for sig in _MODEL_UNAVAILABLE_SIGNALS):
        return "external_model_unavailable"
    status, _ = _classify_account_error(raw)
    return {
        "auth_required": "external_auth_required",
        "quota_limited": "external_quota_limited",
        "network_error": "external_network_error",
        "protocol_error": "external_execution_failed",
    }.get(status, "external_execution_failed")


def _friendly_external_error(runner: str, code: str, *, detail: str = "") -> str:
    label = external_agent_label(runner)
    mapping = {
        "external_binary_missing": f"本机未检测到 {label} 命令行，请先在「模型配置 → 本地 → 外部智能体」检查安装状态。",
        "external_auth_required": f"{label} 尚未在本机完成登录，请先在「模型配置 → 本地 → 外部智能体」查看登录指引并完成登录。",
        "external_quota_limited": f"{label} 当前账号额度受限或触发限流，请稍后重试或切换常规模型。",
        "external_network_error": f"{label} 网络连接异常或响应超时，请稍后重试。",
        "external_model_unavailable": f"{label} 未获取到可用模型，请检查网络或代理连接，或在「模型配置 → 本地 → 外部智能体」指定模型后重试。",
        "external_policy_blocked": "当前多人服务器环境未开放全局外部智能体接管，请联系管理员确认后开启。",
    }
    base = mapping.get(
        code,
        f"{label} 执行失败，请在「模型配置 → 本地 → 外部智能体」检测状态后重试。",
    )
    clean_detail = " ".join((detail or "").split())[:160]
    if clean_detail:
        return f"{base.rstrip('。')}（原因：{clean_detail}）。"
    return base


async def run_external_agent_stage(
    *,
    runner: str,
    stage: StageKind,
    cwd: Path,
    prompt: str,
    model: str = "",
    thought_level: str = "",
    on_delta: Callable[[str], None] | None = None,
    on_event: Callable[[str, dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
    timeout_s: float = _STAGE_TIMEOUT_S,
) -> ExternalStageResult:
    """Execute one AI Team pipeline stage in *cwd* via the configured external ACP runner."""

    def _is_cancelled() -> bool:
        return cancel_event is not None and cancel_event.is_set()

    if _is_cancelled():
        raise asyncio.CancelledError

    try:
        cfg = external_runner_config_for(runner)
    except Exception:
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code="external_binary_missing",
            error_message=_friendly_external_error(runner, "external_binary_missing"),
        )

    from acp import PROTOCOL_VERSION, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    from octop.infra.agents.acp.runtime_options import apply_acp_session_options
    from octop.infra.agents.settings.antigravity_launch import (
        antigravity_isolated_dirs,
        apply_antigravity_launch_env,
        is_antigravity_command,
    )

    client = _TeamStageAcpClient(
        stage=stage,
        workspace=cwd,
        on_delta=on_delta,
        on_event=on_event,
    )
    proc_env = dict(os.environ)
    proc_env.update(cfg.env)
    proc_env.setdefault("PYTHONUTF8", "1")
    process_cwd = str(cwd)
    if runner == "antigravity" or is_antigravity_command(cfg.command, cfg.args):
        _, empty_cwd = antigravity_isolated_dirs()
        process_cwd = str(empty_cwd)
        proc_env = apply_antigravity_launch_env(proc_env)

    pid_box: list[int] = []
    remove_hook: Callable[[], None] | None = None

    def _cancel_proc() -> None:
        if pid_box:
            with contextlib.suppress(Exception):
                _kill_process(pid_box[0])

    if register_cancel_hook is not None:
        remove_hook = register_cancel_hook(_cancel_proc)

    session_id = ""
    try:
        if on_event is not None:
            on_event("engine_started", {"runner": runner, "stage": stage, "cwd": str(cwd)})
        async with asyncio.timeout(timeout_s):
            async with spawn_agent_process(
                cast(Any, client),
                cfg.command,
                *cfg.args,
                cwd=process_cwd,
                env=proc_env,
            ) as (conn, process):
                pid = getattr(process, "pid", None)
                if isinstance(pid, int):
                    pid_box.append(pid)
                try:
                    initialized = await conn.initialize(
                        protocol_version=PROTOCOL_VERSION,
                        capabilities=ClientCapabilities(),
                        client_info=Implementation(name="octop-ai-team", version="0.1.0"),
                    )
                    if getattr(initialized, "protocol_version", None) != PROTOCOL_VERSION:
                        return ExternalStageResult(
                            text=None,
                            ok=False,
                            error_code="external_execution_failed",
                            error_message=_friendly_external_error(
                                runner, "external_execution_failed"
                            ),
                        )
                    session = await conn.new_session(cwd=str(cwd))
                    session_id = str(getattr(session, "session_id", "") or "")
                    if model or thought_level:
                        await apply_acp_session_options(
                            conn,
                            session_id,
                            model=model,
                            thought_level=thought_level,
                            session=session,
                        )
                    readonly = stage in {"planning", "checking"}
                    mode_id = (
                        _READONLY_SESSION_MODE.get(runner)
                        if readonly
                        else _EXECUTE_SESSION_MODE.get(runner)
                    )
                    if mode_id and hasattr(conn, "set_session_mode"):
                        with contextlib.suppress(Exception):
                            await conn.set_session_mode(session_id=session_id, mode_id=mode_id)
                    effective_prompt = f"{_READONLY_STAGE_NOTE}\n\n{prompt}" if readonly else prompt
                    await conn.prompt(
                        session_id=session_id,
                        prompt=[TextContentBlock(type="text", text=effective_prompt)],
                    )
                    if not client.text.strip() and client.denied_reasons and not _is_cancelled():
                        await conn.prompt(
                            session_id=session_id,
                            prompt=[TextContentBlock(type="text", text=_DENIED_FALLBACK_PROMPT)],
                        )
                finally:
                    if pid_box and getattr(process, "returncode", None) is None:
                        with contextlib.suppress(Exception):
                            _kill_process(pid_box[0])

        if _is_cancelled():
            raise asyncio.CancelledError

        final_text = client.text.strip()
        detected_error = detect_external_error_reply(final_text)
        if detected_error is not None:
            err_code = _classify_external_error_code(detected_error)
            logger.warning(
                "AI Team external stage returned error text runner=%s stage=%s code=%s err=%s",
                runner,
                stage,
                err_code,
                detected_error[:240],
            )
            return ExternalStageResult(
                text=None,
                ok=False,
                error_code=err_code,
                error_message=_friendly_external_error(runner, err_code, detail=detected_error),
                session_id=session_id,
                tool_events=client.tool_events,
            )
        if not final_text and stage != "executing":
            logger.warning(
                "AI Team external stage returned empty output runner=%s stage=%s tools=%d denied=%s",
                runner,
                stage,
                client.tool_events,
                client.denied_reasons,
            )
            return ExternalStageResult(
                text=None,
                ok=False,
                error_code="external_execution_failed",
                error_message=_friendly_external_error(runner, "external_execution_failed"),
                session_id=session_id,
                tool_events=client.tool_events,
            )
        return ExternalStageResult(
            text=final_text or "已完成工作区执行。",
            ok=True,
            session_id=session_id,
            tool_events=client.tool_events,
        )
    except asyncio.CancelledError:
        _cancel_proc()
        raise
    except FileNotFoundError:
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code="external_binary_missing",
            error_message=_friendly_external_error(runner, "external_binary_missing"),
        )
    except TimeoutError:
        _cancel_proc()
        if _is_cancelled():
            raise asyncio.CancelledError from None
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code="external_network_error",
            error_message=_friendly_external_error(runner, "external_network_error"),
        )
    except Exception as exc:
        _cancel_proc()
        if _is_cancelled():
            raise asyncio.CancelledError from None
        code = getattr(exc, "code", None)
        raw = f"[code {code}] {exc}" if code is not None else str(exc)
        err_code = _classify_external_error_code(raw)
        logger.warning(
            "AI Team external stage failed runner=%s stage=%s err=%s", runner, stage, raw[:240]
        )
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code=err_code,
            error_message=_friendly_external_error(runner, err_code, detail=raw),
            session_id=session_id,
            tool_events=client.tool_events,
        )
    finally:
        if remove_hook is not None:
            remove_hook()


__all__ = ["ExternalStageResult", "StageKind", "run_external_agent_stage"]
