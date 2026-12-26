"""Oteam's controlled Pi command, capability checks and stage isolation."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from octop.infra.agents.settings import execution_engine as engines
from octop.infra.bot_groups.ai_team_domain.external_stage_policy import (
    EXECUTE_SESSION_MODE,
    READONLY_SESSION_MODE,
)
from octop.infra.organization import personal_acp

BRIDGE = ["-I", "-m", "octop.infra.agents.acp.pi_bridge"]


def test_pi_uses_installed_cli_in_a_fixed_adapter(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(tmp_path / "pi"))
    monkeypatch.setenv("OCTOP_ADMIN_PASSWORD", "must-not-propagate")
    cfg = engines.external_runner_config_for("pi")
    assert cfg.command == sys.executable
    assert list(cfg.args) == BRIDGE
    assert "OCTOP_ADMIN_PASSWORD" not in cfg.env
    assert cfg.env["PI_CODING_AGENT_DIR"] == str(tmp_path / "pi")
    argv, env = personal_acp.launch("pi", tmp_path)
    assert argv == [sys.executable, *BRIDGE, "--profile", "private"]
    assert "CODEX_CONFIG" not in env and "OCTOP_ADMIN_PASSWORD" not in env
    assert READONLY_SESSION_MODE["pi"] == "read-only"
    assert EXECUTE_SESSION_MODE["pi"] == "workspace-write"


async def test_pi_probe_checks_the_native_cli_without_downloading_adapters(monkeypatch):
    engines.clear_probe_cache("pi")
    observed = []
    monkeypatch.setattr(
        engines, "_missing_binary", lambda **kw: None if kw["command"] == "pi" else "node_missing"
    )
    monkeypatch.setattr(engines, "_read_cli_version", lambda runner, env: "1.10.0")

    async def probe(command, args, env):
        observed.append((command, args))
        return True, ["test/code"], ""

    async def handshake(command, args, env):
        observed.append((command, args))
        return True, ""

    monkeypatch.setattr(engines, "_probe_account_session", probe)
    monkeypatch.setattr(engines, "_handshake", handshake)
    try:
        snapshot = engines.quick_external_agent_snapshot("pi")
        assert snapshot["binary_found"] and snapshot["command"] == "pi"
        assert "pi-acp" not in snapshot["install_script"]
        assert observed == []
        assert (await engines.probe_external_agent("pi")).status == "installed"
        assert (await engines.probe_external_agent("pi", check_account=True)).status == "ready"
        assert observed == [(sys.executable, [*BRIDGE, "--profile", "private"])] * 2
    finally:
        engines.clear_probe_cache("pi")


@pytest.mark.parametrize(
    "error", ["No API key found for provider local", "No models available", "Invalid API key"]
)
def test_pi_authentication_errors_are_actionable(error):
    assert engines.classify_account_error(error)[0] == "auth_required"


@pytest.mark.parametrize(
    "url",
    [
        "https://example.org/api/internal/mcp/team-workspace?token=tok",
        "http://127.0.0.1:7643/api/internal/mcp/plugins?token=tok",
        "http://localhost:7643/api/admin?token=tok",
        "http://localhost:7643/api/internal/mcp/team-workspace",
    ],
)
async def test_pi_rejects_unassigned_endpoints(url):
    from acp.schema import HttpMcpServer

    from octop.infra.agents.acp.pi_mcp import PiTools
    from octop.infra.agents.acp.pi_rpc import PiError

    with pytest.raises(PiError):
        await PiTools.create(
            "private",
            [HttpMcpServer(type="http", name="octop-team-workspace", url=url, headers=[])],
        )


def test_pi_catalog_does_not_hide_secondary_providers():
    from types import SimpleNamespace

    items = [{"value": f"provider-{i // 25}/model-{i}", "name": f"Name {i}"} for i in range(65)]
    session = SimpleNamespace(
        field_meta={"oteamRunner": "pi"},
        config_options=[{"id": "model", "currentValue": items[-1]["value"], "options": items}],
    )
    store = {}
    repo = SimpleNamespace(get=store.get, set=store.__setitem__)
    catalog = engines.extract_session_catalog(session)
    engines.save_external_agent_catalog(repo, "pi", catalog)
    saved = engines.load_external_agent_catalog(repo, "pi")
    assert saved["available_models"] == [i["value"] for i in items]
    assert saved["model_options"][-1] == {"id": items[-1]["value"], "name": "Name 64"}
    assert saved["default_model"] == items[-1]["value"]
    session.field_meta = {}
    assert len(engines.extract_session_catalog(session)["available_models"]) == 20


def test_pi_isolated_index_only_lists_titles_from_the_actual_home(tmp_path, monkeypatch):
    import json
    import subprocess
    from types import SimpleNamespace

    from octop.infra.agents.acp import smart_approval as smart

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    root = tmp_path / ".pi/agent/sessions/--test--"
    root.mkdir(parents=True)
    entries = [
        {"type": "session", "id": "pi-123", "cwd": str(tmp_path / "project")},
        {"type": "message", "message": {"role": "user", "content": "first question"}},
        {"type": "message", "message": {"role": "toolResult", "content": "not for the index"}},
        {"type": "session_info", "name": "Pi test title"},
    ]
    (root / "record.jsonl").write_text("".join(json.dumps(e) + "\n" for e in entries))
    private = tmp_path / "outside.jsonl"
    private.write_text(
        json.dumps({"type": "session", "id": "must-not-appear", "cwd": str(tmp_path / "private")})
    )
    if sys.platform != "win32":
        (root / "alias.jsonl").symlink_to(private)
    completed = subprocess.run(
        [sys.executable, "-I", "-B", "-S", str(smart._READER), "pi", "2"],
        capture_output=True,
        text=True,
        check=True,
    )
    row = json.loads(completed.stdout)
    assert row[0] == "pi-123" and row[2:] == [str(tmp_path / "project"), "Pi test title"]
    if smart._SAFE_PREFIX:
        cmd = smart._PREFIX + " pi 10"
        assert smart.safe_read(
            SimpleNamespace(kind="execute", raw_input={"CommandLine": cmd}), str(tmp_path)
        )
        assert not smart.safe_read(
            SimpleNamespace(kind="execute", raw_input={"CommandLine": cmd + " ../"}), str(tmp_path)
        )


async def test_managed_pi_never_replaces_an_unavailable_assignment_with_host_tools(
    tmp_path, monkeypatch
):
    from acp import RequestError
    from acp.schema import HttpMcpServer

    from octop.infra.agents.acp import pi_bridge

    bridge = pi_bridge.PiBridge("managed")
    bridge.command = ["pi"]
    workspace = HttpMcpServer(
        type="http", name="octop-team-workspace", url="http://localhost/invalid", headers=[]
    )
    launched = []

    def observe(*args, **kwargs):
        launched.append(kwargs["tools"])
        raise pi_bridge.PiError("Unexpected Pi launch")

    monkeypatch.setattr(pi_bridge, "open_pi", observe)
    # The ACP host retries session/new without MCP if the first open failed.
    for servers in ([workspace], []):
        with pytest.raises(RequestError):
            await bridge.new_session(str(tmp_path), mcp_servers=servers)
    assert not launched


@pytest.mark.parametrize("options", [{"model": "wrong/provider"}, {"thought_level": "bad-level"}])
async def test_pi_selected_options_cannot_silently_use_other_defaults(options):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from octop.infra.agents.acp.runtime_options import apply_acp_session_options
    from octop.infra.bot_groups.ai_team_domain.external_stage_policy import (
        apply_stage_session_options,
    )

    conn = SimpleNamespace(set_config_option=AsyncMock(side_effect=ValueError("unavailable")))
    conversation = SimpleNamespace(runner="pi")
    with pytest.raises(ValueError, match="unavailable"):
        await apply_acp_session_options(conn, "session", conversation=conversation, **options)
    assert await apply_stage_session_options(conn, "session", runner="pi", **options)


def test_pi_bridge_can_start_from_a_portable_desktop_install(tmp_path, monkeypatch):
    import json
    import subprocess

    from octop.infra.agents.settings import acp

    packages = tmp_path / "Oteam App" / "packages"
    agents = packages / "octop" / "infra" / "agents"
    for folder in (agents / "acp", agents, agents.parent, agents.parent.parent):
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "__init__.py").touch()
    (agents / "acp" / "pi_bridge.py").write_text("import json,sys; print(json.dumps(sys.argv[1:]))")
    monkeypatch.setattr(acp, "__file__", str(agents / "settings" / "acp.py"))
    # Neither user PYTHONPATH nor the workspace may shadow the installed runtime.
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    (tmp_path / "octop.py").write_text("raise AssertionError('workspace import')")
    command, args = acp.pi_bridge_argv()
    result = subprocess.run(
        [command, *args, "--profile", "private"],
        cwd=tmp_path,
        capture_output=True,
        input="",
        text=True,
        timeout=10,
    )
    assert result.returncode == 0 and result.stdout.strip(), result.stderr
    assert json.loads(result.stdout) == ["--profile", "private"]
