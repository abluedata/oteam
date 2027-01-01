"""Detect and best-effort install ACP CLIs on the Octop host.

Mirrors :mod:`octop.infra.utils.docker_env`: never raise for a missing binary.
Return a status payload the dashboard can show with an install script and an
agent prompt. A successful probe means the process answered ACP ``initialize``.
"""

from __future__ import annotations

import asyncio
import logging
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, cast

from octop.infra.agents.settings.acp import host_cli_path, host_runner_argv, is_npx_launch
from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS, RunnerSpec
from octop.infra.agents.settings.codex_launch import (
    apply_codex_launch_env,
    codex_adapter_argv,
    is_codex_acp_command,
)

logger = logging.getLogger(__name__)

_INSTALL_TIMEOUT_SEC = 180
_PROBE_TIMEOUT_SEC = 20
_NPX_PROBE_TIMEOUT_SEC = 50
_ASK_TIMEOUT_SEC = 90
_ASK_PROMPT = "who are you?"


def _platform_key() -> str:
    if sys.platform.startswith("linux"):
        return "linux"
    if sys.platform == "darwin":
        return "darwin"
    if sys.platform.startswith("win"):
        return "win32"
    return sys.platform


def _host_env(extra: dict[str, str] | None) -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if isinstance(value, str)}
    if extra:
        env.update({str(key): str(value) for key, value in extra.items()})
    if not extra or "PATH" not in extra:
        env["PATH"] = host_cli_path(env.get("PATH", ""))
    return env


def _which(name: str, env: dict[str, str]) -> str | None:
    return shutil.which(name, path=env.get("PATH")) if name else None


def _shell_ok(plat: str) -> bool:
    if plat == "win32":
        return shutil.which("powershell") is not None or shutil.which("pwsh") is not None
    return shutil.which("bash") is not None or shutil.which("sh") is not None


def _resolve_launch(
    spec: RunnerSpec | None,
    *,
    command: str,
    args: list[str] | None,
) -> tuple[str, list[str]]:
    if command.strip():
        return command.strip(), [str(item) for item in (args or [])]
    if spec is None:
        return "", []
    return spec.command, list(spec.args)


def _uses_adapter(spec: RunnerSpec, command: str) -> bool:
    return bool(spec.requires) and Path(command).name.lower() in {"npx", "npx.cmd", "npx.exe"}


def _missing_binary(
    *,
    command: str,
    spec: RunnerSpec | None,
    env: dict[str, str],
    args: list[str] | None = None,
) -> str | None:
    argv = spec.args if args is None and spec else args or []
    launcher, _ = codex_adapter_argv(command, argv, env)
    if _which(launcher, env) is None:
        leaf = Path(command).name.lower()
        if leaf in {"npx", "npx.cmd", "npm", "npm.cmd"}:
            return "node_missing"
        return "command_missing"
    if spec is not None and _uses_adapter(spec, command):
        for required in spec.requires:
            if _which(required, env) is None:
                return "agent_missing"
    return None


def _run_install(script: str, plat: str) -> tuple[bool, str]:
    line = "\n".join(
        part for part in script.splitlines() if part.strip() and not part.strip().startswith("#")
    ).strip()
    if not line:
        return False, "no_installer"
    env = _host_env(None)
    if plat == "win32":
        exe = shutil.which("powershell") or shutil.which("pwsh")
        if exe is None:
            return False, "powershell_missing"
        argv = [exe, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", line]
    else:
        exe = shutil.which("bash") or shutil.which("sh")
        if exe is None:
            return False, "shell_missing"
        argv = [exe, "-c", line]
    try:
        result = subprocess.run(
            argv,
            check=False,
            capture_output=True,
            text=True,
            timeout=_INSTALL_TIMEOUT_SEC,
            env=env,
        )
    except subprocess.TimeoutExpired:
        logger.warning("ACP install timed out")
        return False, "install_timeout"
    except OSError as exc:
        logger.warning("ACP install failed to start: %s", exc)
        return False, "install_failed"
    if result.returncode != 0:
        stderr = (result.stderr or result.stdout or "").strip()
        logger.warning("ACP install exited %s: %s", result.returncode, stderr[:300])
        return False, stderr[:300] or "install_failed"
    return True, ""


def _kill_process(pid: int) -> None:
    try:
        import psutil
    except ImportError:
        os.kill(pid, signal.SIGTERM)
        return
    try:
        parent = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return
    try:
        children = parent.children(recursive=True)
    except psutil.NoSuchProcess:
        return
    for child in children:
        try:
            child.kill()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    try:
        parent.kill()
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return


class _ProbeClient:
    """ACP client for initialize and a single probe prompt."""

    def __init__(self) -> None:
        self.text = ""

    def on_connect(self, conn: Any) -> None:
        _ = conn

    async def request_permission(self, *_args: Any, **_kwargs: Any) -> Any:
        from acp.schema import DeniedOutcome, RequestPermissionResponse

        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))

    async def session_update(self, *_args: Any, **kwargs: Any) -> None:
        update = kwargs.get("update")
        if update is None and len(_args) >= 2:
            update = _args[1]
        from acp.schema import AgentMessageChunk

        if isinstance(update, AgentMessageChunk):
            _merge_text(self, _chunk_text(getattr(update, "content", None)))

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


def _chunk_text(content: Any) -> str:
    if hasattr(content, "text") and isinstance(getattr(content, "text", None), str):
        return str(content.text)
    if isinstance(content, list):
        return "".join(_chunk_text(item) for item in content)
    if isinstance(content, dict) and content.get("type") == "text":
        return str(content.get("text") or "")
    return ""


def _merge_text(client: _ProbeClient, text: str) -> None:
    if not text or text == client.text:
        return
    if not client.text or text.startswith(client.text):
        client.text = text
        return
    client.text += text


async def _handshake(
    command: str, args: list[str], env: dict[str, str], *, session_dir: str | None = None
) -> tuple[bool, str]:
    from acp import PROTOCOL_VERSION, RequestError, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation

    from octop.infra.agents.settings.antigravity_launch import (  # noqa: PLC0415
        antigravity_isolated_dirs,
        apply_antigravity_launch_args,
        apply_antigravity_launch_env,
        is_antigravity_command,
    )

    command, args = await asyncio.to_thread(host_runner_argv, command, args, env)
    npx = is_npx_launch(command, args)
    timeout = _NPX_PROBE_TIMEOUT_SEC if npx else _PROBE_TIMEOUT_SEC
    if session_dir or (npx and is_codex_acp_command(command, args)):
        timeout = _INSTALL_TIMEOUT_SEC if npx else 60
    launch_cwd = session_dir or str(Path.home())
    launch_env = env
    if is_antigravity_command(command, args):
        _, empty_cwd = await asyncio.to_thread(antigravity_isolated_dirs)
        launch_cwd = str(empty_cwd)
        args = await asyncio.to_thread(
            apply_antigravity_launch_args, args, process_per_session=False
        )
        launch_env = apply_antigravity_launch_env(env)
    elif is_codex_acp_command(command, args):
        launch_env = await asyncio.to_thread(apply_codex_launch_env, env)
    result: tuple[bool, str] | None = None
    try:
        async with asyncio.timeout(timeout):
            async with spawn_agent_process(
                cast(Any, _ProbeClient()),
                command,
                *args,
                cwd=launch_cwd,
                env=launch_env,
            ) as (conn, process):
                try:
                    initialized = await conn.initialize(
                        protocol_version=PROTOCOL_VERSION,
                        client_capabilities=ClientCapabilities(),
                        client_info=Implementation(name="octop-acp-probe", version="0.1.0"),
                    )
                    version = initialized.protocol_version
                    if version != PROTOCOL_VERSION:
                        result = (False, f"protocol {version}")
                    else:
                        if session_dir:
                            await conn.new_session(cwd=launch_cwd)
                        result = (True, "")
                except RequestError as exc:
                    result = (False, f"[code {exc.code}] {exc}"[:400])
                finally:
                    pid = getattr(process, "pid", None)
                    if isinstance(pid, int) and getattr(process, "returncode", None) is None:
                        await asyncio.to_thread(_kill_process, pid)
    except TimeoutError:
        return result or (False, "timed out waiting for ACP")
    except Exception as exc:
        # Process teardown can raise after the runner has already answered.
        return result or (False, f"{type(exc).__name__}: {exc}"[:400])
    return result


def acp_host_detect(runners: dict[str, Any]) -> list[dict[str, Any]]:
    """Only inspect executables. In particular, npx alone proves nothing about Codex."""
    env = _host_env(None)
    found = []
    for name, spec in ACP_RUNNERS.items():
        saved = runners.get(name, {})
        command = saved.get("command", spec.command)
        launch_env = {**env, **saved.get("env", {})}
        launcher, _ = codex_adapter_argv(command, saved.get("args", spec.args), launch_env)
        path = _which(launcher, launch_env)
        if path and _uses_adapter(spec, command):
            path = _which(spec.cli, launch_env)
        if path:
            found.append({"runner": name, "path": path, "enabled": bool(saved.get("enabled"))})
    return found


async def acp_host_connect(spec: RunnerSpec, saved: dict[str, Any]) -> tuple[bool, str]:
    """Check authentication in a temporary ACP session without sending a prompt."""
    env = await asyncio.to_thread(_host_env, saved["env"])
    command = saved["command"]
    missing = await asyncio.to_thread(
        _missing_binary, command=command, spec=spec, env=env, args=saved["args"]
    )
    if missing:
        return False, missing
    cwd = await asyncio.to_thread(tempfile.TemporaryDirectory, prefix="oteam-connect-")
    try:
        return await _handshake(command, list(saved["args"]), env, session_dir=cwd.name)
    finally:
        await asyncio.to_thread(cwd.cleanup)


async def _ask(command: str, args: list[str], env: dict[str, str]) -> tuple[bool, str]:
    """Open one ACP session, send a fixed prompt, and return the assistant text."""
    from acp import PROTOCOL_VERSION, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    client = _ProbeClient()
    command, args = host_runner_argv(command, args, env)
    launch_env = apply_codex_launch_env(env) if is_codex_acp_command(command, args) else env
    try:
        async with asyncio.timeout(_ASK_TIMEOUT_SEC):
            async with spawn_agent_process(
                cast(Any, client),
                command,
                *args,
                cwd=str(Path.home()),
                env=launch_env,
            ) as (conn, process):
                try:
                    initialized = await conn.initialize(
                        protocol_version=PROTOCOL_VERSION,
                        client_capabilities=ClientCapabilities(),
                        client_info=Implementation(name="octop-acp-probe", version="0.1.0"),
                    )
                    version = getattr(initialized, "protocol_version", None)
                    if version != PROTOCOL_VERSION:
                        return False, f"protocol {version}"
                    session = await conn.new_session(cwd=str(Path.home()))
                    await conn.prompt(
                        session_id=session.session_id,
                        prompt=[TextContentBlock(type="text", text=_ASK_PROMPT)],
                    )
                finally:
                    pid = getattr(process, "pid", None)
                    if isinstance(pid, int) and getattr(process, "returncode", None) is None:
                        _kill_process(pid)
        from octop.infra.agents.settings.execution_engine import (  # noqa: PLC0415
            detect_external_error_reply,
        )

        text = client.text.strip()
        if not text:
            return False, "empty reply"
        err_reply = detect_external_error_reply(text)
        if err_reply:
            return False, err_reply
        return True, text[:4000]
    except TimeoutError:
        from octop.infra.agents.settings.execution_engine import (  # noqa: PLC0415
            detect_external_error_reply,
        )

        partial = client.text.strip()
        if partial:
            err_reply = detect_external_error_reply(partial)
            if err_reply:
                return False, err_reply
            return True, partial[:4000]
        return False, "timed out waiting for ACP reply"
    except Exception as exc:
        text = f"{type(exc).__name__}: {exc}"
        return False, text[:400]


def _label(spec: RunnerSpec | None, runner: str, locale: str) -> str:
    if spec is None:
        return runner or "ACP"
    if locale.startswith("en"):
        return spec.label_en
    return spec.label_zh


def _scripts(spec: RunnerSpec | None) -> dict[str, str]:
    if spec is None:
        return {}
    return {plat: entry.script for plat, entry in spec.scripts.items()}


def _host_script(spec: RunnerSpec | None, plat: str) -> str:
    if spec is None:
        return ""
    item = spec.scripts.get(plat)
    return "" if item is None else item.script


def _can_auto(spec: RunnerSpec | None, plat: str, *, acp_ok: bool) -> bool:
    if spec is None or acp_ok:
        return False
    item = spec.scripts.get(plat)
    if item is None or not item.auto:
        return False
    return _shell_ok(plat)


def _agent_prompt(
    *,
    locale: str,
    status: str,
    plat: str,
    label: str,
    command: str,
    script: str,
    host: str,
) -> str:
    en = locale.startswith("en")
    plat_name = {"linux": "Linux", "darwin": "macOS", "win32": "Windows"}.get(plat, plat)
    if status in {"ready", "installed"}:
        if en:
            return (
                f"{label} answered ACP initialize on this machine ({host}). "
                "No further install is needed."
            )
        return f"本机的 {label} 已能通过 ACP initialize（系统：{host}）。无需再安装。"
    if not script:
        if en:
            return (
                f"Install `{command or label}` on the machine that runs Octop ({host}, {plat_name}) "
                "and confirm `ACP initialize` succeeds over stdio."
            )
        return (
            f"请在运行 Octop 的这台机器上安装 `{command or label}`（系统：{host}，{plat_name}），"
            "并确认它能通过 stdio 完成 ACP initialize。"
        )
    if en:
        return (
            f"Install {label} on this Octop host ({host}, {plat_name}) with:\n{script}\n"
            "Then confirm the configured command answers ACP initialize. "
            "Do not write tokens into the command."
        )
    return (
        f"请在运行 Octop 的这台机器上安装 {label}（系统：{host}，{plat_name}）。"
        f"使用下面的命令：\n{script}\n"
        "装好后确认当前启动命令能通过 ACP initialize。不要把密钥写进命令。"
    )


async def acp_host_status(
    *,
    runner: str,
    command: str = "",
    args: list[str] | None = None,
    env: dict[str, str] | None = None,
    attempt_install: bool = False,
    locale: str = "zh",
) -> dict[str, Any]:
    """Probe one runner. When ``attempt_install`` is set, run the host installer first."""
    plat = _platform_key()
    spec = ACP_RUNNERS.get(runner.strip())
    launch, launch_args = _resolve_launch(spec, command=command, args=args)
    host_env = _host_env(env)
    label = _label(spec, runner.strip(), locale)
    script = _host_script(spec, plat)
    installed_now = False
    install_error = ""

    missing = _missing_binary(command=launch, spec=spec, env=host_env, args=launch_args)
    auto = _can_auto(spec, plat, acp_ok=False) and missing is not None
    if attempt_install and auto and missing is not None:
        ok, install_error = await asyncio.to_thread(_run_install, script, plat)
        installed_now = ok
        host_env = _host_env(env)
        missing = _missing_binary(command=launch, spec=spec, env=host_env, args=launch_args)

    acp_ok = False
    acp_detail = ""
    if missing is None and launch:
        acp_ok, acp_detail = await _handshake(launch, launch_args, host_env)

    if acp_ok and installed_now:
        status, reason, detail = "installed", "install_ok", ""
    elif acp_ok:
        status, reason, detail = "ready", "already_present", ""
    elif missing == "agent_missing":
        status, reason, detail = "missing", "agent_missing", ""
    elif missing in {"command_missing", "node_missing"}:
        if attempt_install and not auto:
            status, reason, detail = "skipped", "manual_install_required", ""
        elif attempt_install and installed_now:
            status, reason, detail = "degraded", "install_failed", "command still missing"
        elif attempt_install and install_error:
            status, reason, detail = "degraded", "install_failed", install_error
        else:
            status, reason, detail = "missing", missing, ""
    elif "timed out" in acp_detail:
        status, reason, detail = "degraded", "handshake_timeout", acp_detail
    else:
        status, reason, detail = "degraded", "handshake_failed", acp_detail

    return {
        "runner": runner.strip(),
        "platform": plat,
        "command": launch,
        "args": launch_args,
        "binary_found": missing is None,
        "acp_ok": acp_ok,
        "docs_url": "" if spec is None else spec.docs_url,
        "install_script": script,
        "scripts": _scripts(spec),
        "agent_prompt": _agent_prompt(
            locale=locale,
            status=status,
            plat=plat,
            label=label,
            command=launch,
            script=script,
            host=platform.platform(),
        ),
        "can_auto_install": _can_auto(spec, plat, acp_ok=acp_ok),
        "status": status,
        "reason": reason,
        "detail": detail,
    }


async def acp_host_ask(
    *,
    runner: str,
    command: str = "",
    args: list[str] | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Send ``who are you?`` to the runner and return the assistant text."""
    spec = ACP_RUNNERS.get(runner.strip())
    launch, launch_args = _resolve_launch(spec, command=command, args=args)
    host_env = _host_env(env)
    missing = _missing_binary(command=launch, spec=spec, env=host_env, args=launch_args)
    if missing is not None or not launch:
        return {
            "ok": False,
            "prompt": _ASK_PROMPT,
            "text": "",
            "reason": missing or "command_missing",
            "detail": "",
            "command": launch,
        }
    ok, text = await _ask(launch, launch_args, host_env)
    if ok:
        return {
            "ok": True,
            "prompt": _ASK_PROMPT,
            "text": text,
            "reason": "ok",
            "detail": "",
            "command": launch,
        }
    reason = "handshake_timeout" if "timed out" in text else "handshake_failed"
    if text == "empty reply":
        reason = "empty_reply"
    return {
        "ok": False,
        "prompt": _ASK_PROMPT,
        "text": "",
        "reason": reason,
        "detail": "" if text == "empty reply" else text,
        "command": launch,
    }


__all__ = ["acp_host_ask", "acp_host_connect", "acp_host_detect", "acp_host_status"]
