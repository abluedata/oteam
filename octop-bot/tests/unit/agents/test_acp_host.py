"""Host ACP probe / install status, without spawning a real CLI."""

from __future__ import annotations

from pathlib import Path

import pytest

from octop.infra.agents.settings import acp_host


@pytest.mark.parametrize(("error", "success"), [(0, True), (-32000, False), (-32603, False)])
async def test_connect_opens_isolated_session_without_prompting_a_model(tmp_path, error, success):
    """Drive the installed ACP SDK over stdio, using only a local Python test peer."""
    import sys

    from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS

    trace = tmp_path / "requests.txt"
    script = """
import json, os, pathlib, sys
for line in sys.stdin:
    msg = json.loads(line)
    method, params = msg["method"], msg["params"]
    reply = {"id": msg["id"], "jsonrpc": "2.0"}
    with open(sys.argv[1], "a", encoding="utf-8") as trace:
        print(method, file=trace)
    if method == "initialize":
        assert "clientCapabilities" in params and "_meta" not in params
        reply["result"] = {"protocolVersion": params["protocolVersion"], "agentCapabilities": {}}
    elif method == "session/new":
        assert pathlib.Path(params["cwd"]).samefile(os.getcwd())
        assert not list(pathlib.Path.cwd().iterdir())
        if int(sys.argv[2]):
            reply["error"] = {"code": int(sys.argv[2]), "message": "denied"}
        else:
            reply["result"] = {"sessionId": "ok"}
    else:
        raise AssertionError(method)
    print(json.dumps(reply), flush=True)
"""
    ok, detail = await acp_host.acp_host_connect(
        ACP_RUNNERS["gemini_cli"],
        {
            "command": sys.executable,
            "args": ["-I", "-c", script, str(trace), str(error)],
            "env": {},
        },
    )
    assert ok is success, detail
    if error:
        assert str(error) in detail
    assert trace.read_text(encoding="utf-8").splitlines() == ["initialize", "session/new"]


@pytest.mark.parametrize(
    ("command", "args"),
    [
        ("node.exe", ["npx-cli.js", "-y", "@agentclientprotocol/codex-acp"]),
        ("npx.cmd", ["-y", "@zed-industries/codex-acp"]),
        ("npx", ["-y", "@zed-industries/claude-agent-acp"]),
    ],
)
async def test_npx_adapter_launch_ignores_parent_package_manager(tmp_path, command, args):
    from octop.infra.agents.settings.acp import adapter_launch_dir

    (tmp_path / "package.json").write_text('{"devEngines":{"packageManager":{"name":"pnpm"}}}')
    work = tmp_path / "agents" / "chief"
    work.mkdir(parents=True)
    async with adapter_launch_dir(command, args, str(work)) as cwd:
        launch = Path(cwd)
        assert not launch.is_relative_to(tmp_path)
        assert not list(launch.iterdir())
    assert not launch.exists()
    assert work.exists()
    async with adapter_launch_dir("npx", ["./local-acp"], str(work)) as cwd:
        assert cwd == str(work)


def test_windows_npx_runner_keeps_arguments_out_of_the_shell(tmp_path, monkeypatch):
    from octop.infra.agents.settings import acp

    shim = tmp_path / "npx.cmd"
    script = tmp_path / "node_modules" / "npm" / "bin" / "npx-cli.js"
    script.parent.mkdir(parents=True)
    script.touch()
    node = tmp_path / "node.exe"
    monkeypatch.setattr(acp.sys, "platform", "win32")
    monkeypatch.setattr(
        acp.shutil, "which", lambda name, path: str(shim if name == "npx" else node)
    )
    assert acp.host_runner_argv("npx", ["adapter with spaces", "x&y"], {}) == (
        str(node),
        [str(script), "adapter with spaces", "x&y"],
    )


def test_windows_non_npx_runner_resolves_from_env_path(tmp_path, monkeypatch):
    from octop.infra.agents.settings import acp

    agy = tmp_path / "agy.EXE"
    agy.touch()
    monkeypatch.setattr(acp.sys, "platform", "win32")
    monkeypatch.setattr(
        acp.shutil,
        "which",
        lambda name, path=None: str(agy) if name == "agy" and path == str(tmp_path) else None,
    )
    assert acp.host_runner_argv("agy", ["acp"], {"PATH": str(tmp_path)}) == (
        str(agy),
        ["acp"],
    )


@pytest.mark.asyncio
async def test_ready_when_handshake_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "linux")
    monkeypatch.setattr(acp_host, "_which", lambda name, env: f"/bin/{name}")

    async def ok(command: str, args: list[str], env: dict[str, str]) -> tuple[bool, str]:
        assert command == "opencode"
        assert args == ["acp"]
        assert env
        return True, ""

    monkeypatch.setattr(acp_host, "_handshake", ok)
    result = await acp_host.acp_host_status(runner="opencode", locale="zh")
    assert result["status"] == "ready"
    assert result["acp_ok"] is True
    assert result["can_auto_install"] is False
    assert "无需再安装" in result["agent_prompt"]
    assert "opencode.ai/v2/install" in result["scripts"]["linux"]
    assert result["scripts"]["win32"].startswith("#")


@pytest.mark.asyncio
async def test_missing_binary_skips_handshake(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "darwin")
    monkeypatch.setattr(acp_host, "_which", lambda name, env: None)
    monkeypatch.setattr(acp_host, "_shell_ok", lambda plat: True)

    async def boom(*_args: object, **_kwargs: object) -> tuple[bool, str]:
        raise AssertionError("handshake should not run")

    monkeypatch.setattr(acp_host, "_handshake", boom)
    result = await acp_host.acp_host_status(runner="kimi_code", locale="en")
    assert result["status"] == "missing"
    assert result["reason"] == "command_missing"
    assert result["can_auto_install"] is True
    assert "install.sh" in result["install_script"]
    assert "Install Kimi Code" in result["agent_prompt"]


@pytest.mark.asyncio
async def test_adapter_requires_agent_binary(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "linux")

    def which(name: str, env: dict[str, str]) -> str | None:
        _ = env
        return "/usr/bin/npx" if name == "npx" else None

    monkeypatch.setattr(acp_host, "_which", which)

    async def boom(*_args: object, **_kwargs: object) -> tuple[bool, str]:
        raise AssertionError("handshake should not run")

    monkeypatch.setattr(acp_host, "_handshake", boom)
    result = await acp_host.acp_host_status(runner="claude_code")
    assert result["status"] == "missing"
    assert result["reason"] == "agent_missing"
    assert "claude.ai/install.sh" in result["scripts"]["darwin"]


@pytest.mark.asyncio
async def test_handshake_failure_is_degraded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "linux")
    monkeypatch.setattr(acp_host, "_which", lambda name, env: f"/bin/{name}")

    async def fail(*_args: object, **_kwargs: object) -> tuple[bool, str]:
        return False, "timed out waiting for ACP initialize"

    monkeypatch.setattr(acp_host, "_handshake", fail)
    result = await acp_host.acp_host_status(
        runner="custom",
        command="my-agent",
        args=["--acp"],
        locale="en",
    )
    assert result["status"] == "degraded"
    assert result["reason"] == "handshake_timeout"
    assert result["install_script"] == ""
    assert result["can_auto_install"] is False
    assert "my-agent" in result["agent_prompt"]


@pytest.mark.asyncio
async def test_install_then_probe(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "win32")
    monkeypatch.setattr(acp_host, "_shell_ok", lambda plat: True)
    present = {"ok": False}

    def which(name: str, env: dict[str, str]) -> str | None:
        _ = env
        if present["ok"] and name == "agent":
            return r"C:\agent.cmd"
        return None

    def install(script: str, plat: str) -> tuple[bool, str]:
        assert plat == "win32"
        assert "cursor.com/install?win32=true" in script
        present["ok"] = True
        return True, ""

    async def ok(command: str, args: list[str], env: dict[str, str]) -> tuple[bool, str]:
        assert command == "agent"
        assert args == ["acp"]
        assert env
        return True, ""

    monkeypatch.setattr(acp_host, "_which", which)
    monkeypatch.setattr(acp_host, "_run_install", install)
    monkeypatch.setattr(acp_host, "_handshake", ok)
    result = await acp_host.acp_host_status(runner="cursor_cli", attempt_install=True, locale="zh")
    assert result["status"] == "installed"
    assert "irm" in result["scripts"]["win32"]


@pytest.mark.asyncio
async def test_ask_returns_reply(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_which", lambda name, env: f"/bin/{name}")

    async def answer(command: str, args: list[str], env: dict[str, str]) -> tuple[bool, str]:
        assert command == "opencode"
        assert args == ["acp"]
        assert env
        return True, "I am OpenCode."

    monkeypatch.setattr(acp_host, "_ask", answer)
    result = await acp_host.acp_host_ask(runner="opencode")
    assert result["ok"] is True
    assert result["prompt"] == "who are you?"
    assert result["text"] == "I am OpenCode."


@pytest.mark.asyncio
async def test_ask_skips_when_command_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_which", lambda name, env: None)

    async def boom(*_args: object, **_kwargs: object) -> tuple[bool, str]:
        raise AssertionError("ask should not spawn")

    monkeypatch.setattr(acp_host, "_ask", boom)
    result = await acp_host.acp_host_ask(runner="kimi_code")
    assert result["ok"] is False
    assert result["reason"] == "command_missing"
    assert result["prompt"] == "who are you?"


@pytest.mark.asyncio
async def test_windows_opencode_skips_auto_install(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "win32")
    monkeypatch.setattr(acp_host, "_which", lambda name, env: None)

    def install(*_args: object, **_kwargs: object) -> tuple[bool, str]:
        raise AssertionError("opencode has no Windows auto installer")

    monkeypatch.setattr(acp_host, "_run_install", install)
    result = await acp_host.acp_host_status(runner="opencode", attempt_install=True)
    assert result["status"] == "skipped"
    assert result["can_auto_install"] is False
    assert "WSL" in result["install_script"]


@pytest.mark.asyncio
async def test_qwen_code_launches_with_acp_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "darwin")
    monkeypatch.setattr(acp_host, "_which", lambda name, env: f"/bin/{name}")

    async def ok(command: str, args: list[str], env: dict[str, str]) -> tuple[bool, str]:
        assert command == "qwen"
        assert args == ["--acp"]
        assert env
        return True, ""

    monkeypatch.setattr(acp_host, "_handshake", ok)
    result = await acp_host.acp_host_status(runner="qwen_code", locale="en")
    assert result["status"] == "ready"
    assert "npm install -g @qwen-code/qwen-code" in result["scripts"]["darwin"]
