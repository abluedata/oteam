"""Offline integration test. Run with the Oteam fixtures as documented in README."""

import asyncio
import os
import shutil
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
import yaml

from octop.infra.control.browser.engines import for_manager, get_engine

BASE = "/api/browser/ego"
PLUGIN = Path(__file__).resolve().parents[1]
VERSION = yaml.safe_load((PLUGIN / "plugin.yaml").read_text(encoding="utf-8"))["version"]


def node_env(**scenario):
    # Windows needs SystemRoot to initialize Node. Keep user credentials out of the fixture.
    env = {"SystemRoot": os.environ["SYSTEMROOT"]} if os.name == "nt" else {}
    return {**env, "OTEAM_BOT": os.environ.get("OTEAM_BOT", str(Path.cwd())), **scenario}


@pytest.mark.asyncio
async def test_offline_plugin(env_with_provider, monkeypatch, _isolated_user_home):
    assert Path.home() == _isolated_user_home
    client, server, auth = env_with_provider
    archive = PLUGIN / f"dist/plugin-ego-lite-{VERSION}.zip"
    response = await client.post(
        "/api/plugins/upload",
        headers=auth,
        files={"file": (archive.name, archive.read_bytes(), "application/zip")},
    )
    assert response.status_code == 200, response.text
    aid = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    registry = server.app_runtime.agent_registry
    uid = registry.get_row(aid).user_id
    tid = "offline-form"
    server.services.thread_repo.insert(
        thread_id=tid,
        agent_id=aid,
        user_id=uid,
        channel_type="dashboard",
        session_key=f"{aid}:dashboard:{uid}:dm",
    )
    page = (
        await client.post(
            BASE + "/pages",
            headers=auth,
            json={"name": "Portal", "url": "https://portal.example/login", "resource": "east"},
        )
    ).json()
    grant = {**page, "agent_id": aid, "access": "control"}
    response = await client.put(BASE + "/grants", headers=auth, json=grant)
    version = response.json()["version"]
    query = {"agent_id": aid}
    catalog = (await client.get(BASE + "/catalog", headers=auth, params=query)).json()
    assert catalog["autofill_available"] is (os.name == "posix")
    path = BASE + "/credentials/" + page["page_id"]
    saved = await client.put(
        path,
        headers=auth,
        params=query,
        json={
            "username": "fixture-user",
            "password": "fixture-password",
            "version": version,
        },
    )
    assert saved.status_code == 204
    pages = server.services.browser_access.pages(uid, aid)
    [entry] = for_manager(registry).prepare(uid, aid, tid, pages)
    fixture = PLUGIN / "tests/fixtures/panel_offline.mjs"
    node = shutil.which("node")
    spawn = asyncio.create_subprocess_exec
    assert node and fixture.is_file()

    async def offline(*args, **kwargs):
        assert args == ("offline-cli", "nodejs")
        return await spawn(
            node,
            "--import",
            fixture.as_uri(),
            "--input-type=module",
            env=node_env(FORM_CASE="integrated", FORM_SPACE=entry["space"]),
            **kwargs,
        )

    monkeypatch.setattr(get_engine(registry, aid), "running", AsyncMock(return_value=True))
    monkeypatch.setattr(shutil, "which", lambda *a, **kw: "offline-cli")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", offline)
    state = await client.get(
        BASE + "/state", headers=auth, params={**query, "thread_id": tid, "discover": True}
    )
    assert state.status_code == 200, state.text
    session = state.json()["session"]
    assert session["state"] == "paused"
    assert session["can_fill"] is (os.name == "posix")
    binding = BASE + "/bindings/" + session["session_id"]
    assert (await client.get(binding + "/frame", headers=auth)).status_code == 409

    async def fill():
        return await client.post(
            binding + "/autofill", headers=auth, json={"control_epoch": session["control_epoch"]}
        )

    if os.name != "posix":
        assert (await fill()).status_code == 409
        return
    assert (await fill()).status_code == 403
    enabled = await client.put(
        path, headers=auth, params=query, json={"version": version, "enabled": True}
    )
    assert enabled.status_code == 204
    result = await fill()
    assert result.status_code == 200 and result.json() == {"filled": True}, result.text
    assert (await fill()).status_code == 409
    status = await client.get(BASE + "/catalog", headers=auth, params=query)
    assert "fixture-password" not in status.text and "fixture-user" not in status.text
    assert status.json()["events"][0]["action"] == "autofill"


@pytest.mark.asyncio
async def test_offline_tab_inheritance(env_with_provider, monkeypatch, _isolated_user_home):
    """Real Oteam API, installed test archive and Node script, no browser or real secrets."""
    assert Path.home() == _isolated_user_home
    client, server, auth = env_with_provider
    archive = PLUGIN / f"dist/plugin-ego-lite-{VERSION}.zip"
    response = await client.post(
        "/api/plugins/upload",
        headers=auth,
        files={"file": (archive.name, archive.read_bytes(), "application/zip")},
    )
    assert response.status_code == 200, response.text
    aid = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    registry = server.app_runtime.agent_registry
    uid = registry.get_row(aid).user_id
    tid = "offline-tab"
    server.services.thread_repo.insert(
        thread_id=tid,
        agent_id=aid,
        user_id=uid,
        channel_type="dashboard",
        session_key=f"{aid}:dashboard:{uid}:dm",
    )
    page = (
        await client.post(
            BASE + "/pages",
            headers=auth,
            json={"name": "Example", "url": "https://portal.example/app", "resource": "east"},
        )
    ).json()
    grant = {**page, "agent_id": aid, "access": "control"}
    query = {"agent_id": aid, "thread_id": tid, "discover": True}
    fixture = PLUGIN / "tests/fixtures/child_offline.mjs"
    node = shutil.which("node")
    spawn = asyncio.create_subprocess_exec
    assert node and fixture.is_file()
    space = ""
    scenario = "match"

    async def offline(*args, **kwargs):
        assert args == ("offline-cli", "nodejs")
        return await spawn(
            node,
            "--import",
            fixture.as_uri(),
            "--input-type=module",
            env=node_env(TAB_CASE=scenario, FORM_SPACE=space),
            **kwargs,
        )

    async def state():
        response = await client.get(BASE + "/state", headers=auth, params=query)
        assert response.status_code == 200, response.text
        assert "candidate" not in response.text and "portal.example" not in response.text
        return response.json()["session"]

    async def prepare(**opts):
        nonlocal space
        reply = await client.put(BASE + "/grants", headers=auth, json={**grant, **opts})
        assert reply.status_code == 200, reply.text
        pages = server.services.browser_access.pages(uid, aid)
        [entry] = for_manager(registry).prepare(uid, aid, tid, pages)
        assert entry["continuous"] == opts.get("continuous", False)
        space = entry["space"]

    monkeypatch.setattr(get_engine(registry, aid), "running", AsyncMock(return_value=True))
    monkeypatch.setattr(shutil, "which", lambda *a, **kw: "offline-cli")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", offline)
    await prepare()
    legacy = await state()
    assert legacy["state"] == "popup"
    previous = space
    await prepare(continuous=True)
    assert space != previous
    # A new grant invalidates the existing attachment before rediscovery.
    old = await client.get(BASE + "/bindings/" + legacy["session_id"] + "/frame", headers=auth)
    assert old.status_code in (403, 404)
    active = await state()
    assert active["state"] == "ready" and not active.get("can_fill")
    assert (await state())["control_epoch"] == active["control_epoch"]
    catalog = (await client.get(BASE + "/catalog", headers=auth, params={"agent_id": aid})).json()
    assert len([e for e in catalog["events"] if e["action"] == "show"]) == 1
    assert not catalog["pages"][0]["autofill"]["enabled"]
    for scenario, expected in (
        ("wrong", "popup"),
        ("cross", "paused"),
        ("otp", "paused"),
        ("password", "paused"),
        ("manual", "manual"),
    ):
        current = await state()
        assert current["state"] == expected and not current.get("can_fill"), scenario
    revoked = await client.put(BASE + "/grants", headers=auth, json={**grant, "access": "deny"})
    assert revoked.status_code == 200
    old = await client.get(BASE + "/bindings/" + active["session_id"] + "/frame", headers=auth)
    assert old.status_code in (403, 404)
