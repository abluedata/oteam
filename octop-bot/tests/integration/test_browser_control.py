"""Exercise real Oteam turn composition and permissions with a panel-only plugin."""

from __future__ import annotations

import io
import json
import zipfile
from typing import Any

import pytest
from octop_harness.plugins import PluginRegistry

from octop.infra.agents.acp.plugins_mcp import plugin_tools
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY

BASE = "/api/browser/ego"
ADAPTER = """
class Panel:
    protocol = 1
    state = "ready"
    count = 0
    async def observe(self, entries, space_id=None, *, approved="",frame=False):
        self.count += 1
        assert len(entries)==1
        return dict(space=next(iter(entries)),space_id=42,state=self.state,
                    image="AAAA",mime="image/png",secret="not public")
    async def take(self, name, space_id):
        assert name.startswith("Oteam-") and space_id==42
        self.state="manual"
    async def release(self, name, space_id):
        assert name.startswith("Oteam-") and space_id==42
        self.state="ready"
def setup(ctx):
    ctx.ego_panel=Panel()
"""


async def test_shared_scope(env_with_provider: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, server, auth = env_with_provider
    zip_data = io.BytesIO()
    with zipfile.ZipFile(zip_data, "w") as z:
        z.writestr(
            "plugin.yaml", "id: plugin-ego-lite\nversion: 0.4.0\nkind: hook\nentry: main.py\n"
        )
        z.writestr("main.py", ADAPTER)
    installed = await client.post(
        "/api/plugins/upload",
        headers=auth,
        files={"file": ("ego.zip", zip_data.getvalue(), "application/zip")},
    )
    assert installed.status_code == 200, installed.text
    aid = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    registry = server.app_runtime.agent_registry
    uid = registry.get_row(aid).user_id
    for tid, channel in [("thread", "dashboard"), ("outside", "web")]:
        server.services.thread_repo.insert(
            thread_id=tid, agent_id=aid, user_id=uid, channel_type=channel, session_key=tid
        )
    scope = {"agent_id": aid, "thread_id": "thread"}
    page = (
        await client.post(
            BASE + "/pages",
            headers=auth,
            json={"name": "Portal", "url": "https://portal.example/app", "resource": "test-db"},
        )
    ).json()
    grant = {**page, "agent_id": aid, "access": "control"}
    assert (await client.put(BASE + "/grants", headers=auth, json=grant)).status_code == 200
    plugin = PluginRegistry().get("plugin-ego-lite")
    assert plugin and not plugin.tools
    engine = plugin.context.ego_panel
    assert not {"ego_dispatch", "ego_browser"} & {
        t.name for t in plugin_tools(registry, registry.get_config(aid))
    }

    async def note(managed=True, thread="thread", user=uid, source="dashboard"):
        monkeypatch.setattr(
            registry, "effective_managed_runner", lambda row: "antigravity" if managed else None
        )
        req = {
            "thread_id": thread,
            "user": str(user),
            "source": source,
            "configurable": {CONFIG_KEY: "prior"},
        }
        await attach_managed_turn(registry, aid, req)
        cfg = req["configurable"]
        return cfg.get("acp_prompt_note" if managed else CONFIG_KEY, "")

    first = await note()
    native = await note(False)
    assert native.startswith("prior")
    assert all(
        "ego-browser skill" in n and "ego-browser nodejs" in n and "ego_browser" not in n
        for n in (first, native)
    )
    entries = json.loads(first.splitlines()[-1])
    assert entries == json.loads(native.splitlines()[-1])
    assert len(entries) == 1 and entries[0]["resource"] == "test-db"
    for outside in [
        await note(thread="outside"),
        await note(user=uid + 1),
        await note(source="octop_bot_group/octop-bot"),
    ]:
        assert "test-db" not in outside and "Oteam-" not in outside
    with monkeypatch.context() as m:
        m.setattr(registry, "get_config", lambda aid: {"skills_disabled": ["ego-browser"]})
        assert "test-db" not in await note()
    assert "test-db" in await note()
    assert entries[0]["continuous"] is False
    invalid = await client.put(BASE + "/grants", headers=auth, json={**grant, "continuous": "true"})
    assert invalid.status_code == 422
    upgraded = await client.put(BASE + "/grants", headers=auth, json={**grant, "continuous": True})
    assert upgraded.status_code == 200
    updated = await note()
    entry = json.loads(updated.splitlines()[-1])[0]
    assert entry["continuous"] is True and entry["space"] != entries[0]["space"]
    assert "Never blindly repeat" in updated and "Ask before sensitive actions" in updated
    assert "Stop on takeover" in updated and "Hand off for sign-in" in updated
    assert "continuous=true" in await note(False)
    assert engine.count == 0
    assert (await client.get(BASE + "/state", headers=auth, params=scope)).json()["session"] is None
    assert engine.count == 0
    result = await client.get(BASE + "/state", headers=auth, params={**scope, "discover": True})
    assert result.status_code == 200, result.text
    s = result.json()["session"]
    assert s["state"] == "ready" and "secret" not in s
    path = BASE + "/bindings/" + s["session_id"]
    for removed in [
        BASE + "/bindings",
        BASE + "/shortcuts",
        path + "/actions",
        path + "/login-window",
    ]:
        assert (await client.post(removed, headers=auth, json={})).status_code in {404, 405}
    assert (await client.get(path + "/frame", headers=auth)).json() == {
        "image": "AAAA",
        "mime": "image/png",
    }

    async def control(action, session):
        return await client.post(
            path + "/control",
            headers=auth,
            json={"action": action, "control_epoch": session["control_epoch"]},
        )

    assert (await control("page.click", s)).status_code == 422
    manual = (await control("take", s)).json()
    assert manual["state"] == "manual"
    assert (await client.get(path + "/frame", headers=auth)).status_code == 409
    assert (await control("release", s)).status_code == 409
    assert (await control("release", manual)).json()["state"] == "ready"
    assert (
        await client.put(BASE + "/grants", headers=auth, json={**grant, "access": "deny"})
    ).status_code == 200
    assert (await client.get(path + "/frame", headers=auth)).status_code == 403
    assert "test-db" not in await note()
    assert (
        await client.get(BASE + "/state", headers=auth, params={**scope, "discover": True})
    ).json()["session"] is None
