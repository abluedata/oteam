"""tests/unit/test_acp_settings.py — user-scoped global ACP runner settings."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from octop.infra.agents.settings.acp import ACPSettingsStore
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.users import UserRepo


@pytest.fixture
def acp_store(tmp_path: Path) -> tuple[ACPSettingsStore, AgentRepo, int]:
    db = SqlitePool(tmp_path / "test.db")
    run_migrations(db)
    settings = SettingsRepo(db)
    agents = AgentRepo(db)
    user_id = UserRepo(db).create(username="u", password_hash="h", role="user")
    store = ACPSettingsStore(settings_repo=settings, agents_repo=agents)
    return store, agents, user_id


def test_load_defaults_include_codebuddy(
    acp_store: tuple[ACPSettingsStore, AgentRepo, int],
) -> None:
    store, _, user_id = acp_store
    runners = store.load_runners(user_id=user_id)
    assert "opencode" in runners
    assert "codebuddy" in runners
    assert "kimi_code" in runners
    assert "cursor_cli" in runners
    assert "pi" in runners
    assert runners["kimi_code"]["command"] == "kimi"
    assert runners["kimi_code"]["args"] == ["acp"]
    assert runners["cursor_cli"]["command"] == "cursor-agent"
    assert runners["cursor_cli"]["args"] == ["acp"]
    assert runners["pi"]["command"] == "npx"
    assert runners["pi"]["args"] == ["-y", "pi-acp"]
    assert runners["qwen_code"]["command"] == "qwen"
    assert runners["qwen_code"]["args"] == ["--acp"]


def test_only_enabled_builtin_launchers_can_use_the_host_account(acp_store):
    store, _, owner = acp_store
    runners = store.load_runners(owner)
    assert runners["codex"]["args"] == ["-y", "@agentclientprotocol/codex-acp"]
    assert "codex" not in store.enabled_builtin_runners(owner)
    runners["codex"]["enabled"] = True
    runners["antigravity"].update(enabled=True, env={"ACCOUNT": "another"})
    store.save_runners(owner, runners)
    assert "codex" in store.enabled_builtin_runners(owner)
    assert "antigravity" not in store.enabled_builtin_runners(owner)
    runners["codex"]["args"] = ["-y", "custom-codex-acp"]
    store.save_runners(owner, runners)
    assert store.load_runners(owner)["codex"]["args"] == runners["codex"]["args"]
    assert "codex" not in store.enabled_builtin_runners(owner)


def test_builtin_launches_match_the_detected_catalog_and_keep_overrides(acp_store):
    from octop.infra.agents.managed import managed_project_root
    from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS

    store, _, owner = acp_store
    runners = store.load_runners(owner)
    assert len(ACP_RUNNERS) == 21
    assert runners.keys() == ACP_RUNNERS.keys()
    for name, spec in ACP_RUNNERS.items():
        assert runners[name]["command"] == spec.command
        assert runners[name]["args"] == list(spec.args)
        assert not runners[name]["enabled"]
        assert managed_project_root(name) != ".octop"
    assert runners["claude_code"]["args"] == ["-y", "@agentclientprotocol/claude-agent-acp"]
    runners["claude_code"]["args"] = ["-y", "@zed-industries/claude-agent-acp"]
    runners["codex"].update(
        args=["-y", "@zed-industries/codex-acp", "-c", "model=test"], env={"PROFILE": "work"}
    )
    runners["gemini_cli"].update(command="my-gemini", args=["--config"], env={"PROFILE": "work"})
    saved = store.save_runners(owner, runners)
    assert saved["claude_code"]["args"] == ["-y", "@agentclientprotocol/claude-agent-acp"]
    assert saved["codex"]["args"] == ["-y", "@agentclientprotocol/codex-acp", "-c", "model=test"]
    assert saved["codex"]["env"] == {"PROFILE": "work"}
    assert saved["gemini_cli"] == runners["gemini_cli"]


def test_discovery_and_runtime_use_the_same_path_without_replacing_a_custom_one(
    monkeypatch, tmp_path, acp_store
):
    import os

    from octop.infra.agents.settings.acp import host_cli_path, runtime_acp_config

    store, _, owner = acp_store
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    local_dir = tmp_path / ".local" / "bin"
    local_dir.mkdir(parents=True)
    inherited = str(tmp_path / "base")
    monkeypatch.setenv("PATH", inherited)
    expanded = host_cli_path(inherited)
    assert expanded.split(os.pathsep)[:2] == [inherited, str(local_dir)]
    assert host_cli_path(expanded) == expanded
    runners = store.load_runners(owner)
    runners["gemini_cli"]["enabled"] = True
    runners["goose"].update(enabled=True, env={"PATH": inherited})
    active = runtime_acp_config(runners)
    assert active.runners["gemini_cli"].env["PATH"] == expanded
    assert active.runners["goose"].env["PATH"] == inherited
    assert runners["gemini_cli"]["env"] == {}


async def test_connect_does_not_enable_a_changed_command_or_leak_credentials(
    acp_store, monkeypatch
):
    from octop.infra.agents.settings import acp_discovery

    store, _, owner = acp_store

    async def probe(spec, config):
        if spec.cli == "gemini":
            edited = store.load_runners(owner)
            edited["gemini_cli"]["command"] = "edited-gemini"
            store.save_runners(owner, edited)
            return True, ""
        if spec.cli == "goose":
            raise OSError("private path")
        return False, "timed out, credential details"

    monkeypatch.setattr(acp_discovery, "acp_host_connect", probe)
    results, changed = await acp_discovery.connect_local_agents(
        store, owner, ["gemini_cli", "goose", "cline"]
    )
    assert not changed
    assert [r["detail"] for r in results] == [
        "configuration_changed",
        "session_failed",
        "session_timeout",
    ]
    assert all(r["status"] == "failed" for r in results)
    edited = store.load_runners(owner)
    assert edited["gemini_cli"]["enabled"] is False
    assert edited["gemini_cli"]["command"] == "edited-gemini"


def test_save_and_load_round_trip(acp_store: tuple[ACPSettingsStore, AgentRepo, int]) -> None:
    store, _, user_id = acp_store
    saved = store.save_runners(
        user_id,
        {
            "opencode": {
                "enabled": True,
                "command": "opencode",
                "args": ["acp"],
                "env": {},
                "trusted": True,
                "tool_parse_mode": "update_detail",
                "stdio_buffer_limit_bytes": 52428800,
            },
        },
    )
    assert saved["opencode"]["enabled"] is True
    reloaded = store.load_runners(user_id)
    assert reloaded["opencode"]["enabled"] is True


def test_migrate_legacy_per_agent_runners(
    acp_store: tuple[ACPSettingsStore, AgentRepo, int],
) -> None:
    store, agents, user_id = acp_store
    legacy = {
        "acp": {
            "tool_enabled": True,
            "runners": {
                "opencode": {
                    "enabled": True,
                    "command": "opencode",
                    "args": ["acp"],
                    "env": {},
                    "trusted": True,
                    "tool_parse_mode": "update_detail",
                    "stdio_buffer_limit_bytes": 52428800,
                },
            },
        },
    }
    agents.create(
        agent_id="bot1",
        user_id=user_id,
        name="bot",
        config_json=json.dumps(legacy),
    )
    runners = store.load_runners(user_id)
    assert runners["opencode"]["enabled"] is True
    row = agents.get("bot1")
    assert row is not None
    cfg = json.loads(row.config_json or "{}")
    assert "runners" not in (cfg.get("acp") or {})
    assert cfg["acp"]["tool_enabled"] is True


async def test_connect_preserves_a_concurrent_settings_write(acp_store, monkeypatch):
    from unittest.mock import AsyncMock

    from octop.infra.agents.settings import acp_discovery

    store, _, owner = acp_store
    store.save_runners(owner, store.load_runners(owner))
    settings = store._settings
    original_set = settings.set
    original_replace = settings.replace_if_current
    intervened = False

    def edit(key):
        nonlocal intervened
        if not intervened:
            intervened = True
            updated = store.load_runners(owner)
            updated["gemini_cli"]["command"] = "updated"
            original_set(key, json.dumps({"runners": updated}))

    def racing_set(key, value):
        edit(key)
        original_set(key, value)

    def racing_replace(key, expected, value):
        edit(key)
        return original_replace(key, expected, value)

    monkeypatch.setattr(settings, "set", racing_set)
    monkeypatch.setattr(settings, "replace_if_current", racing_replace)
    monkeypatch.setattr(acp_discovery, "acp_host_connect", AsyncMock(return_value=(True, "")))
    results, changed = await acp_discovery.connect_local_agents(store, owner, ["gemini_cli"])
    assert store.load_runners(owner)["gemini_cli"]["command"] == "updated"
    assert not changed
    assert results == [
        {"runner": "gemini_cli", "status": "failed", "detail": "configuration_changed"}
    ]


def test_legacy_cursor_default_matches_catalog_but_custom_commands_survive(acp_store, tmp_path):
    store, _, owner = acp_store
    runners = store.load_runners(owner)
    cursor = runners["cursor_cli"]
    cursor.update(command="agent", enabled=True)
    migrated = store.save_runners(owner, runners)["cursor_cli"]
    assert migrated == {**cursor, "command": "cursor-agent"}
    for custom in (
        {"command": str(tmp_path / "agent")},
        {"args": ["acp", "--profile", "custom"]},
        {"env": {"PROFILE": "custom"}},
    ):
        override = {**cursor, **custom}
        assert store.save_runners(owner, {"cursor_cli": override})["cursor_cli"] == override
