"""tests/integration/test_acp_api.py — ACP runner configuration API."""

from __future__ import annotations

import pytest


@pytest.fixture
async def env(env_acp_agent):
    yield env_acp_agent


async def test_acp_config_round_trip(env) -> None:
    c, _srv, auth, agent_id = env

    r = await c.get(f"/api/agents/{agent_id}/acp", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["tool_enabled"] is False
    assert "opencode" in body["runners"]
    assert "qwen_code" in body["runners"]

    payload = {
        "tool_enabled": True,
        "runners": {
            "opencode": {
                "enabled": True,
                "command": "opencode",
                "args": ["acp"],
                "env": {},
                "trusted": False,
                "tool_parse_mode": "update_detail",
                "stdio_buffer_limit_bytes": 52428800,
            },
        },
    }
    r = await c.put(f"/api/agents/{agent_id}/acp", headers=auth, json=payload)
    assert r.status_code == 200
    assert r.json()["tool_enabled"] is True
    assert r.json()["runners"]["opencode"]["enabled"] is True

    r = await c.get(f"/api/agents/{agent_id}/acp/opencode", headers=auth)
    assert r.status_code == 200
    assert r.json()["command"] == "opencode"


async def test_acp_custom_runner_crud(env) -> None:
    c, _srv, auth, agent_id = env

    runner = {
        "enabled": True,
        "command": "python",
        "args": ["-m", "my_runner"],
        "env": {"FOO": "bar"},
        "trusted": True,
        "tool_parse_mode": "call_title",
        "stdio_buffer_limit_bytes": 52428800,
    }
    r = await c.put(f"/api/agents/{agent_id}/acp/my_runner", headers=auth, json=runner)
    assert r.status_code == 200
    assert r.json()["env"]["FOO"] == "bar"

    r = await c.delete(f"/api/agents/{agent_id}/acp/my_runner", headers=auth)
    assert r.status_code == 204

    r = await c.get(f"/api/agents/{agent_id}/acp/my_runner", headers=auth)
    assert r.status_code == 404


async def test_acp_builtin_runner_cannot_delete(env) -> None:
    c, _srv, auth, agent_id = env
    r = await c.delete(f"/api/agents/{agent_id}/acp/opencode", headers=auth)
    assert r.status_code == 403
    r = await c.delete(f"/api/agents/{agent_id}/acp/qwen_code", headers=auth)
    assert r.status_code == 403
    r = await c.delete("/api/acp/gemini_cli", headers=auth)
    assert r.status_code == 403


async def test_acp_detect_and_connect_are_admin_only(env, monkeypatch):
    from octop.api.routers import acp
    from tests.support.auth import create_user

    client, _, auth, _ = env
    member = await create_user(client, auth, username="acp-user")
    monkeypatch.setattr(acp, "acp_host_detect", lambda *_: pytest.fail("scanned host"))
    monkeypatch.setattr(acp, "connect_local_agents", lambda *_: pytest.fail("ran a command"))
    assert (await client.post("/api/acp/detect", headers=member)).status_code == 403
    result = await client.post("/api/acp/connect", headers=member, json={"runners": ["codex"]})
    assert result.status_code == 403


async def test_acp_detect_and_connect_enable_only_verified_runners(env, monkeypatch, tmp_path):
    from octop.api.routers import acp
    from octop.infra.agents.settings import acp_host
    from octop.infra.agents.settings.execution_engine import get_execution_engine
    from octop.infra.organization.personal_experts import text_runners
    from tests.support.fakes import fake_bin_path

    client, srv, auth, original = env
    engine = get_execution_engine(srv.services.settings_repo)
    # Codex resolves installed adapters from PATH before the mocked binary lookup.
    monkeypatch.setattr(acp_host, "_host_env", lambda extra: {"PATH": str(tmp_path)})
    # A generic "agent" command does not identify Cursor, and npx alone does not identify Pi.
    available = {"npx", "codex", "gemini", "goose", "agent"}
    monkeypatch.setattr(
        acp_host, "_which", lambda name, env: fake_bin_path(name) if name in available else None
    )
    launches = []
    reloads = []

    async def handshake(command, args, env, *, session_dir):
        launches.append(command)
        assert session_dir
        if command == "npx":
            return False, "[code -32000] denied"
        if command == "goose":
            return False, "protocol 999, token=private-value"
        return True, ""

    monkeypatch.setattr(acp_host, "_handshake", handshake)
    monkeypatch.setattr(acp, "_schedule_reload_user_agents", lambda *args: reloads.append(True))
    found = (await client.post("/api/acp/detect", headers=auth)).json()["agents"]
    assert {item["runner"] for item in found} == {"codex", "gemini_cli", "goose"}
    assert all(not item["enabled"] for item in found)
    assert not launches and not reloads
    body = {"runners": ["codex", "goose", "gemini_cli", "gemini_cli", "cline", "custom"]}
    resp = await client.post("/api/acp/connect", headers=auth, json=body)
    assert resp.status_code == 200
    results = resp.json()["results"]
    assert [item["status"] for item in results] == [
        "needs_login",
        "failed",
        "connected",
        "failed",
        "failed",
    ]
    assert results[0]["login_command"] == "codex login"
    assert results[1]["detail"] == "session_failed"
    assert "private-value" not in resp.text
    assert sorted(launches) == ["gemini", "goose", "npx"]
    assert reloads == [True]
    runners = (await client.get("/api/acp", headers=auth)).json()["runners"]
    assert [key for key, row in runners.items() if row["enabled"]] == ["gemini_cli"]
    verify = await client.post("/api/acp/connect", headers=auth, json={"runners": ["gemini_cli"]})
    assert verify.json()["results"][0]["status"] == "connected"
    assert launches.count("gemini") == 2
    assert reloads == [True]
    found = (await client.post("/api/acp/detect", headers=auth)).json()["agents"]
    assert [item["runner"] for item in found if item["enabled"]] == ["gemini_cli"]

    # The managed expert can start without a shared model. It does not take over
    # the global engine, private assignments, or delegation for existing experts.
    work = tmp_path / "managed"
    work.mkdir()
    created = await client.post(
        "/api/managed-agents",
        headers=auth,
        json={
            "runner": "gemini_cli",
            "name": "Gemini CLI",
            "workspace_dir": str(work),
            "permission_mode": "ask",
            "visibility": "owner",
        },
    )
    created.raise_for_status()
    manager = srv.app_runtime.agent_registry
    row = manager.get_row(created.json()["agent_id"])
    assert row.kind == "managed" and row.last_state == "running"
    assert manager.get_config(row.agent_id)["managed_runner"] == "gemini_cli"
    assert get_execution_engine(srv.services.settings_repo) == engine
    assert not text_runners(srv.services.db, row.user_id)
    config = (await client.get(f"/api/agents/{original}/acp", headers=auth)).json()
    assert config["tool_enabled"] is False


async def test_acp_tool_allowed_for_scoped_root_dir(env) -> None:
    """Directory sandbox does not block enabling outbound acp_runner."""
    c, _srv, auth, _agent_id = env
    from tests.support.auth import create_agent

    agent_id = await create_agent(
        c,
        auth,
        name="acp-scoped",
        config={
            "backend": {
                "type": "local_shell",
                "root_dir": "/tmp/octop-acp-scoped",
                "virtual_mode": True,
            }
        },
    )
    r = await c.put(
        f"/api/agents/{agent_id}/acp/tool",
        headers=auth,
        json={"tool_enabled": True},
    )
    assert r.status_code == 200
    assert r.json()["tool_enabled"] is True


async def test_acp_batch_enable_all_owned_solo_experts(env) -> None:
    """PUT /api/acp/tool/all enables acp_runner across all solo experts owned by caller and skips managed/team."""
    c, srv, auth, first_agent_id = env
    from tests.support.auth import create_agent

    second_agent_id = await create_agent(c, auth, name="acp-peer-2")
    third_agent_id = await create_agent(c, auth, name="acp-peer-3")

    # Also seed managed and team rows directly to ensure non-solo-expert rows are skipped.
    srv.services.agent_repo.create(
        agent_id="managed-skip-test",
        user_id=1,
        name="Managed Codex",
        kind="managed",
        config_json='{"managed_runner": "codex", "workspace_dir": "/tmp"}',
    )
    srv.services.agent_repo.create(
        agent_id="team-skip-test",
        user_id=1,
        name="Team Host",
        kind="team",
        config_json="{}",
    )

    pre = await c.get("/api/acp", headers=auth)
    assert pre.status_code == 200
    assert set(pre.json()["eligible_agent_ids"]) >= {
        first_agent_id,
        second_agent_id,
        third_agent_id,
    }
    assert "managed-skip-test" not in pre.json()["eligible_agent_ids"]
    assert "team-skip-test" not in pre.json()["eligible_agent_ids"]

    r = await c.put(
        "/api/acp/tool/all",
        headers=auth,
        json={"tool_enabled": True},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["tool_enabled"] is True
    assert set(body["agent_ids"]) >= {first_agent_id, second_agent_id, third_agent_id}
    assert "managed-skip-test" not in body["agent_ids"]
    assert "team-skip-test" not in body["agent_ids"]
    assert body["updated_count"] >= 3

    for aid in (first_agent_id, second_agent_id, third_agent_id):
        check = await c.get(f"/api/agents/{aid}/acp", headers=auth)
        assert check.status_code == 200
        assert check.json()["tool_enabled"] is True

    # Calling again is idempotent (0 newly updated).
    r2 = await c.put(
        "/api/acp/tool/all",
        headers=auth,
        json={"tool_enabled": True},
    )
    assert r2.status_code == 200
    assert r2.json()["updated_count"] == 0


@pytest.mark.parametrize(("old", "new"), [("auto", "agent"), ("full-access", "agent-full-access")])
async def test_codex_legacy_mode_create_and_read(env, tmp_path, old, new):
    import json

    client, srv, auth, original = env
    store = srv.app_runtime.agent_registry.acp_settings
    owner = srv.app_runtime.agent_registry.get_row(original).user_id
    runners = store.load_runners(owner)
    runners["codex"]["enabled"] = True
    store.save_runners(owner, runners)
    work = tmp_path / "managed"
    work.mkdir()
    created = await client.post(
        "/api/managed-agents",
        headers=auth,
        json={"runner": "codex", "name": "Codex", "workspace_dir": str(work), "session_mode": old},
    )
    created.raise_for_status()
    key = created.json()["agent_id"]
    stored = srv.app_runtime.agent_registry.get_config(key)
    before = stored["managed_session_mode"]
    stored["managed_session_mode"] = old
    with srv.services.db.transaction() as conn:
        conn.execute("UPDATE agents SET config_json=? WHERE agent_id=?", (json.dumps(stored), key))
    detail = (await client.get(f"/api/agents/{key}", headers=auth)).json()
    listed = (await client.get("/api/agents", headers=auth)).json()
    row = next(a for a in listed if a["agent_id"] == key)
    assert [
        before,
        detail["config"]["managed_session_mode"],
        row["config"]["managed_session_mode"],
    ] == [new] * 3
