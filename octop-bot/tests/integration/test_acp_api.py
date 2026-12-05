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
