"""Exercise real Oteam turn composition and permissions with a panel-only plugin."""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import replace
from typing import Any

import pytest
from deepagents import create_deep_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from octop_harness.plugins import PluginRegistry
from octop_harness.request import ChatRequest

from octop.infra.agents.acp.plugins_mcp import plugin_tools
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY, TeamDispatchBriefingMiddleware
from octop.infra.control.browser.engines import for_manager
from octop.infra.gateway.threads import ThreadRegistry
from tests.support.auth import create_agent, create_user
from tests.support.ego_browser import ask_browser_members, browser_chat_note

BASE = "/api/browser/ego"
ADAPTER = """
class Panel:
    protocol = 1
    handoff_protocol = 1
    transferable = True
    state = "ready"
    count = 0
    async def observe(self, entries, space_id=None, *, approved="",frame=False):
        self.count += 1
        assert len(entries)==1
        return dict(space=next(iter(entries)),space_id=42,state=self.state,
                    image="AAAA",mime="image/png",secret="not public",transferable=self.transferable)
    async def take(self, name, space_id):
        assert name.startswith("Oteam-") and space_id==42
        self.state="manual"
    async def release(self, name, space_id):
        assert name.startswith("Oteam-") and space_id==42
        self.state="ready"
def setup(ctx):
    ctx.ego_panel=Panel()
"""


@pytest.fixture
async def panel_env(env_with_provider: Any) -> Any:
    client, server, auth = env_with_provider
    zip_data = io.BytesIO()
    with zipfile.ZipFile(zip_data, "w") as z:
        z.writestr(
            "plugin.yaml", "id: plugin-ego-lite\nversion: 0.6.2\nkind: hook\nentry: main.py\n"
        )
        z.writestr("main.py", ADAPTER)
    installed = await client.post(
        "/api/plugins/upload",
        headers=auth,
        files={"file": ("ego.zip", zip_data.getvalue(), "application/zip")},
    )
    assert installed.status_code == 200, installed.text
    return client, server, auth


async def test_shared_scope(panel_env: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, server, auth = panel_env
    aid = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    registry = server.app_runtime.agent_registry
    uid = registry.get_row(aid).user_id
    for tid, channel in [("thread", "dashboard"), ("outside", "web")]:
        server.services.thread_repo.insert(
            thread_id=tid,
            agent_id=aid,
            user_id=uid,
            channel_type=channel,
            session_key=f"{aid}:{channel}:{uid}:dm",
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


@pytest.fixture
async def coworkers(panel_env):
    client, server, auth = panel_env
    manager = server.app_runtime.agent_registry
    a = await create_agent(client, auth, name="navigator")
    b = await create_agent(client, auth, name="reviewer")
    uid = manager.get_row(a).user_id
    policy = manager._repos.browser_access
    from octop.infra.control.browser.policy import BrowserPageDraft

    pid = policy.add_page(BrowserPageDraft(name="Portal", url="https://portal.example/app"))
    for aid in (a, b):
        policy.grant(uid, aid, pid, "control")
    return uid, a, b, pid


def private_thread(server, uid, aid):
    return server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=aid,
        user_id=uid,
        channel_type="dashboard",
        session_key=ThreadRegistry.dashboard_key(agent_id=aid, user_id=uid),
    )


async def native_note(manager, uid, aid, tid, **extra):
    req = {"thread_id": tid, "user": str(uid), "configurable": {}, **extra}
    await attach_managed_turn(manager, aid, req)
    return req["configurable"].get(CONFIG_KEY, "")


async def test_running_grant_and_managed_start_sync_skill(
    panel_env, _isolated_user_home, monkeypatch
):
    client, server, auth = panel_env
    manager = server.app_runtime.agent_registry
    official = _isolated_user_home / ".agents/skills/ego-browser/SKILL.md"
    aid = await create_agent(client, auth, name="navigator")
    panel = PluginRegistry().get("plugin-ego-lite").context.ego_panel

    async def setup_issue():
        result = await client.get(BASE + "/catalog", headers=auth, params={"agent_id": aid})
        assert result.status_code == 200, result.text
        return result.json()["setup_issue"]

    with monkeypatch.context() as m:
        m.setattr(panel, "cli_available", False, raising=False)
        assert await setup_issue() == "cli_missing"
    assert await setup_issue() == "skill_missing"
    official.parent.mkdir(parents=True)
    official.write_bytes(b"official browser skill")
    assert await setup_issue() is None
    with monkeypatch.context() as m:
        m.setattr(manager, "get_config", lambda _: {"skills_disabled": ["ego-browser"]})
        assert await setup_issue() == "skill_disabled"
    assert panel.count == 0
    agent = manager.get_agent(aid)
    ws = agent.workspace
    page = await client.post(
        BASE + "/pages", headers=auth, json={"name": "Portal", "url": "https://portal.example/app"}
    )
    grant = {"page_id": page.json()["page_id"], "agent_id": aid}
    for access in ("view", "control"):
        response = await client.put(
            BASE + "/grants", headers=auth, json={**grant, "access": access}
        )
        assert response.status_code == 200, response.text
        assert await ws.aexists("skills/ego-browser/SKILL.md") == (access == "control")
    assert await ws.adownload_bytes("skills/ego-browser/SKILL.md") == official.read_bytes()

    row = replace(manager.get_row(aid), kind="managed")
    monkeypatch.setattr(agent.config, "managed_runner", "antigravity", raising=False)
    await manager._post_start_agent(row, agent, agent.config)
    assert await ws.adownload_bytes(".agents/skills/ego-browser/SKILL.md") == official.read_bytes()


async def test_same_page_handoff(panel_env, coworkers, monkeypatch):
    client, server, auth = panel_env
    uid, a, b, pid = coworkers
    manager = server.app_runtime.agent_registry
    policy = manager._repos.browser_access
    tid = private_thread(server, uid, a)
    scope = {"agent_id": a, "thread_id": tid, "discover": True}
    note = await native_note(manager, uid, a, tid)
    space = json.loads(note.splitlines()[-1])[0]["space"]
    s = (await client.get(BASE + "/state", headers=auth, params=scope)).json()["session"]
    assert s["agent_name"] == "navigator" and s["can_handoff"]
    path = BASE + "/bindings/" + s["session_id"]
    hub = for_manager(manager)
    engine = hub.get(uid, s["session_id"]).engine

    async def choices():
        return (await client.get(path + "/targets", headers=auth)).json()

    targets = await choices()
    assert targets == [{"agent_id": b, "name": "reviewer", "grant_version": 1}]
    body = {"control_epoch": s["control_epoch"], "target_agent_id": b, "grant_version": 1}

    async def transfer(**kwargs):
        return await client.post(path + "/handoff", headers=auth, json={**body, **kwargs})

    outsider = await create_user(client, auth, username="other", permissions=["browser"])
    assert (await client.post(path + "/handoff", headers=outsider, json=body)).status_code == 404
    assert (await transfer(control_epoch=0)).status_code == 409
    assert (await transfer(target_agent_id=a)).status_code == 403
    assert (await transfer(grant_version=2)).status_code == 403
    assert (await transfer(space=space)).status_code == 422
    with monkeypatch.context() as m:
        m.setattr(manager, "is_agent_active", lambda aid: aid == a)
        assert (await transfer()).status_code == 409
        m.setattr(manager, "is_agent_active", lambda aid: aid == b)
        assert await choices() == []
        assert (await transfer()).status_code == 403
    with monkeypatch.context() as m:
        store = server.app_runtime.gateway.processor.hitl_coordinator.store
        m.setattr(store, "resolve_pending_for_thread", lambda *args, **kwargs: object())
        assert (await transfer()).status_code == 409
    observe = engine.observe

    async def revoke(*args, **kwargs):
        policy.grant(uid, b, pid, "view")
        return await observe(*args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(engine, "observe", revoke)
        assert (await transfer()).status_code == 403
        assert await choices() == []
    body["grant_version"] = policy.grant(uid, b, pid, "control")
    engine.transferable = False
    assert (await transfer()).status_code == 409
    assert await choices() == []
    engine.transferable = True
    s = (await client.get(BASE + "/state", headers=auth, params=scope)).json()["session"]
    assert s["can_handoff"] and s["control_epoch"] > body["control_epoch"]
    body["control_epoch"] = s["control_epoch"]
    response = await transfer()
    assert response.status_code == 200, response.text
    target = response.json()
    assert target["agent_id"] == b and target["thread_id"] != tid
    assert target["session_id"] != s["session_id"] and space not in response.text
    assert (await transfer()).status_code == 404
    assert (await client.get(path + "/frame", headers=auth)).status_code == 404
    assert (await client.get(BASE + "/state", headers=auth, params=scope)).json()["session"] is None
    assert space not in await native_note(manager, uid, a, tid)
    resumed = await browser_chat_note(
        client, auth, manager, b, target["thread_id"], "Check the open tab"
    )
    (entry,) = json.loads(resumed.splitlines()[-1])
    assert entry["space"] == space and entry["resume"] is True
    assert hub.get(uid, target["session_id"]).space_id == 42
    assert policy.repo.events(uid, a)[0]["action"] == "handoff"
    policy.grant(uid, b, pid, "deny")
    dest = BASE + "/bindings/" + target["session_id"]
    assert (await client.get(dest + "/frame", headers=auth)).status_code == 403


@pytest.mark.parametrize("team", [False, True])
async def test_ask_agent_members_use_scoped_spaces(panel_env, coworkers, team, monkeypatch):
    client, server, auth = panel_env
    uid, a, b, pid = coworkers
    runtime = server.app_runtime
    manager = runtime.agent_registry
    policy = manager._repos.browser_access
    if team:
        response = await client.post(
            "/api/teams", headers=auth, json={"name": "squad", "member_ids": [a, b]}
        )
        assert response.status_code == 200, response.text
        host = response.json()["agent_id"]
        host_catalog = await client.get(BASE + "/catalog", headers=auth, params={"agent_id": host})
        assert host_catalog.json()["coordinator"] is True
        invalid = await client.put(
            BASE + "/grants",
            headers=auth,
            json={"agent_id": host, "page_id": pid, "access": "control"},
        )
        assert invalid.status_code == 403
    else:
        host = a
    tid = private_thread(server, uid, host)
    other = private_thread(server, uid, host)
    note = await native_note(manager, uid, host, tid)
    assert "ask_agent" in note
    assert ("Oteam-" not in note) is team
    spaces = set()
    members = [a, b] if team else [b]
    sent = await ask_browser_members(runtime, host, tid, members)
    for aid in members:
        child_tid, text = sent[aid]
        assert text.count("ego-browser skill") == 1
        (entry,) = json.loads(text.splitlines()[-1])
        assert entry["space"] not in spaces and entry["space"] not in note
        spaces.add(entry["space"])
        assert "Oteam-" not in await native_note(manager, uid, aid, child_tid, allowed_tools=[])
        resumed = await browser_chat_note(
            client, auth, manager, aid, child_tid, "Check the open tab"
        )
        assert entry["space"] in resumed

    async def state(thread_id):
        params = {"agent_id": host, "thread_id": thread_id, "discover": True}
        result = await client.get(BASE + "/state", headers=auth, params=params)
        assert result.status_code == 200, result.text
        return result.json()

    assert not (await state(other))["members"]
    active = await state(tid)
    assert {x["agent_id"] for x in active["members"]} == set(members)
    assert len({x["session_id"] for x in active["members"]}) == len(members)
    assert (active["session"] is None) is team
    failing = active["session"] or active["members"][0]
    binding = for_manager(manager).get(uid, failing["session_id"])
    observe = binding.engine.observe

    async def partial(entries, *args, **kwargs):
        if binding.space in entries:
            raise RuntimeError("preview unavailable")
        return await observe(entries, *args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(binding.engine, "observe", partial)
        available = await state(tid)
        assert available["session"] is None
        assert available["members"] == [x for x in active["members"] if x != failing]
    assert await state(tid) == active
    policy.grant(uid, b, pid, "deny")
    assert all(x["agent_id"] != b for x in (await state(tid))["members"])
    server.services.thread_repo.set_contributed(tid, True)
    assert not (await state(tid))["members"]
    assert "Oteam-" not in await native_note(manager, uid, members[0], tid + "~" + members[0])


async def test_native_prompt_and_access_boundaries(panel_env, coworkers, monkeypatch):
    _, server, _ = panel_env
    uid, a, b, _ = coworkers
    runtime = server.app_runtime
    manager = runtime.agent_registry
    tid = private_thread(server, uid, a)
    req = {"thread_id": tid, "user": str(uid), "messages": "Check the portal."}
    await attach_managed_turn(manager, a, req)
    chat = ChatRequest.coerce(req)
    cfg = manager._build_harness_config(manager.get_row(a))
    briefing = next(m for m in cfg.middleware if isinstance(m, TeamDispatchBriefingMiddleware))
    prompts = []

    class OfflineModel(FakeMessagesListChatModel):
        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, *args, **kwargs):
            prompts.append(messages[0].text)
            return super()._generate(messages, *args, **kwargs)

    agent = create_deep_agent(
        model=OfflineModel(responses=[AIMessage(content="OK")]), middleware=[briefing]
    )
    await agent.ainvoke({"messages": chat.normalize_messages()}, chat.to_runnable_config())
    assert len(prompts) == 1 and "ego-browser skill" in prompts[0]
    assert "Oteam-" in prompts[0] and "ask_agent" in prompts[0]
    for suffix in ("assignment-private", "peer:fake", "team:fake", "dm:other"):
        bad = runtime.gateway.thread_registry.create_thread(
            agent_id=a,
            user_id=uid,
            channel_type="dashboard",
            session_key=f"{a}:dashboard:{uid}:{suffix}",
        )
        assert "Oteam-" not in await native_note(manager, uid, a, bad)
    assert "Oteam-" not in await native_note(manager, uid, b, tid)
    for limited in (
        {"skills": ["other"]},
        {"allowed_tools": ["read_file"]},
        {"configurable": {"allowed_tools": []}},
    ):
        assert "Oteam-" not in await native_note(manager, uid, a, tid, **limited)
    assert "Oteam-" in await native_note(manager, uid, a, tid, skills=["ego-browser"])
    with monkeypatch.context() as m:
        row = manager.get_row(a)
        m.setattr(manager, "get_row", lambda _: replace(row, is_shared=1))
        assert "Oteam-" not in await native_note(manager, uid, a, tid)
        m.setattr(manager, "get_row", lambda _: replace(row, enabled=0))
        assert "Oteam-" not in await native_note(manager, uid, a, tid)
