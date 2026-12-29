"""Assignments and explicit photos stay consistent across workspace refreshes."""

import json
from types import SimpleNamespace

from octop.infra.agents.bot_appearance import _default_character


def test_default_character_matches_ds_bot_public_id_vectors():
    for agent, shape, color in [
        ("example-bot", "kitty", "violet"),
        ("AGT001", "star", "yellow"),
        ("scribe", "acorn", "yellow"),
    ]:
        look = _default_character(SimpleNamespace(agent_id=agent, name="Assistant"), "chief")
        assert (look.shape, look.color) == (shape, color)


async def test_legacy_chief_default_updates_and_respects_explicit_choices(env_admin_alice):
    client, server, auth, _ = env_admin_alice
    base = "/api/octop-bot"

    async def chief_card():
        response = await client.get(base + "/workspace", headers=auth)
        response.raise_for_status()
        workspace = response.json()
        return next(bot for bot in workspace["bots"] if bot["agent_id"] == workspace["chief_id"])

    chief = (await chief_card())["agent_id"]
    owner = server.services.agent_repo.get(chief).user_id
    key = f"octop_bot:appearance:{owner}:{chief}"
    whale = {"shape": "whale", "color": "deepseek"}
    mascot = {"shape": "octop", "color": "rose"}
    settings = server.services.settings_repo
    settings.set(key, json.dumps({"original": whale}))
    assert (await chief_card())["avatar"] == {**mascot, "source": "character"}

    settings.set(key, json.dumps({"original": whale, "selected": whale, "source": "character"}))
    assert (await chief_card())["avatar"] == {**whale, "source": "character"}

    photo = "/experts/avatars/scene-design.svg"
    server.app_runtime.agent_registry.set_icon_url(chief, photo)
    settings.set(key, json.dumps({"original": whale, "source": "photo"}))
    card = await chief_card()
    assert card["icon_url"] == photo
    assert card["avatar"] == {**mascot, "source": "photo"}
    reset = await client.delete(f"{base}/bots/{chief}/appearance", headers=auth)
    assert reset.json() == {**mascot, "source": "character"}
    assert (await chief_card())["avatar"] == reset.json()


async def test_existing_team_gets_distinct_roles_and_owner_can_switch_appearance(env_admin_alice):
    client, server, auth, alice = env_admin_alice
    base = "/api/octop-bot"
    workspace = (await client.get(base + "/workspace", headers=auth)).json()
    chief = workspace["chief_id"]
    chief_card = next(b for b in workspace["bots"] if b["agent_id"] == chief)
    assert chief_card["avatar"] == {"shape": "octop", "color": "rose", "source": "character"}
    repo = server.services.agent_repo
    owner = repo.get(chief).user_id
    roles = [
        ("plan", "选题策划", "star", "yellow"),
        ("write", "文案写作", "moon", "violet"),
        ("art", "视觉设计", "gem", "magenta"),
        ("data", "数据运营", "hex", "cyan"),
    ]
    for agent, name, _, _ in roles:
        repo.create(agent_id=agent, name=name, user_id=owner)
    server.app_runtime.agent_registry.set_icon_url("art", "/experts/avatars/scene-design.svg")
    resource = f"{base}/bots/art/appearance"

    async def cards():
        response = await client.get(base + "/workspace", headers=auth)
        response.raise_for_status()
        return {row["agent_id"]: row for row in response.json()["bots"]}

    existing = await cards()
    expected_role_portraits = {
        "plan": "/experts/avatars/scene-marketing.svg",
        "write": "/experts/avatars/scene-content-creation.svg",
        "art": "/experts/avatars/scene-design.svg",
        "data": "/experts/avatars/scene-data.svg",
    }
    for agent, _, shape, color in roles:
        assert (existing[agent]["avatar"]["shape"], existing[agent]["avatar"]["color"]) == (
            shape,
            color,
        )
        assert existing[agent]["icon_url"] == expected_role_portraits[agent]
    assert existing["art"]["avatar"]["source"] == "photo"
    assert existing["art"]["icon_url"] == "/experts/avatars/scene-design.svg"
    change = {"shape": "kitty", "color": "#a12bc4"}
    saved = await client.put(resource, json=change, headers=auth)
    assert saved.json() == {**change, "source": "character"}
    repo.update_config("art", name="Renamed")
    assert (await cards())["art"]["icon_url"] == "/experts/avatars/scene-tech.svg"
    assert (await client.put(resource, json=change, headers=alice)).status_code == 404
    assert (
        await client.put(resource, json={"shape": "kitty", "color": "bad"}, headers=auth)
    ).status_code == 422
    reset = await client.delete(resource, headers=auth)
    assert reset.json() == {"shape": "gem", "color": "magenta", "source": "character"}
    assert repo.get("art").icon_url == "/experts/avatars/scene-design.svg"
    assert (await cards())["art"]["icon_url"] == "/experts/avatars/scene-design.svg"


async def test_new_assistants_keep_their_robot_portrait_across_chat_and_roster(env_admin_alice):
    client, server, auth, _ = env_admin_alice

    async def cards():
        workspace = await client.get("/api/octop-bot/workspace", headers=auth)
        workspace.raise_for_status()
        return {bot["agent_id"]: bot for bot in workspace.json()["bots"]}

    await cards()
    expected = {}
    for name, preset, supplied in [
        ("测试助理", "default", {}),
        ("视觉设计", "scene-design", {}),
        ("会议记录员", "expert-docs", {}),
        ("资料研究员", "karpathy-knowledge-base", {}),
        ("内容编辑", "scene-content-creation", {}),
        ("数据分析", "expert-git", {"icon_url": "/experts/avatars/expert-git.svg"}),
    ]:
        response = await client.post("/api/agents", headers=auth, json={"name": name, **supplied})
        response.raise_for_status()
        aid = response.json()["agent_id"]
        expected[aid] = f"/experts/avatars/{preset}.svg"
    roster = await cards()
    agents = {a["agent_id"]: a for a in (await client.get("/api/agents", headers=auth)).json()}
    for aid, path in expected.items():
        assert agents[aid]["icon_url"] == path
        assert roster[aid]["icon_url"] == path
        assert roster[aid]["avatar"]["source"] == "photo"

    first = next(iter(expected))
    server.services.agent_repo.update_config(first, name="改名后的设计师")
    assert (await cards())[first]["icon_url"] == expected[first]
    manual = {"shape": "kitty", "color": "green"}
    response = await client.put(
        f"/api/octop-bot/bots/{first}/appearance", json=manual, headers=auth
    )
    response.raise_for_status()
    changed = (await cards())[first]
    assert changed["avatar"] == {**manual, "source": "character"}
    assert changed["icon_url"] == "/experts/avatars/scene-tech.svg"


async def test_new_unnamed_roles_are_visually_distinct_in_the_same_sidebar(env_admin_alice):
    client, _, auth, alice = env_admin_alice

    async def create(name, headers):
        result = await client.post("/api/agents", headers=headers, json={"name": name})
        result.raise_for_status()
        aid = result.json()["agent_id"]
        bots = (await client.get("/api/octop-bot/workspace", headers=headers)).json()["bots"]
        return next(bot["icon_url"] for bot in bots if bot["agent_id"] == aid)

    portraits = [await create(name, auth) for name in ["星海", "远山", "溪谷"]]
    assert len(set(portraits)) == 3
    assert await create("星海", alice) == portraits[0]


async def test_default_template_does_not_cover_a_chosen_icon(env):
    client, server, auth = env
    created = await client.post(
        "/api/agents",
        headers=auth,
        json={"name": "自定义图标", "template_name": "default", "icon_name": "zap"},
    )
    created.raise_for_status()
    row = server.services.agent_repo.get(created.json()["agent_id"])
    assert row.icon_name == "zap"
    assert not row.icon_url


async def test_blank_expert_drawer_uses_distinct_portraits_and_keeps_an_explicit_preset(env):
    client, _, auth = env

    async def create(name):
        result = await client.post(
            "/api/agents/from-expert/default", headers=auth, json={"name": name}
        )
        result.raise_for_status()
        return result.json()

    first = await create("星海")
    second = await create("远山")
    assert first["icon_url"] == "/experts/avatars/default.svg"
    assert second["icon_url"].startswith("/experts/avatars/")
    assert second["icon_url"] != first["icon_url"]
    # The drawer applies a preset explicitly after creation, even for "default".
    chosen = await client.patch(
        f"/api/agents/{second['agent_id']}", headers=auth, json={"icon_url": first["icon_url"]}
    )
    chosen.raise_for_status()
    cards = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["bots"]
    bot = next(b for b in cards if b["agent_id"] == second["agent_id"])
    assert bot["avatar"]["source"] == "photo"
    assert bot["icon_url"] == first["icon_url"]


async def test_historical_expert_without_icon_url_gets_modern_portrait_fallback(env_admin_alice):
    client, server, auth, _ = env_admin_alice
    workspace = (await client.get("/api/octop-bot/workspace", headers=auth)).json()
    chief = workspace["chief_id"]
    owner = server.services.agent_repo.get(chief).user_id
    server.services.agent_repo.create(agent_id="AGT001", name="oteam 项目专家", user_id=owner)
    server.services.settings_repo.set(
        f"octop_bot:appearance:{owner}:AGT001",
        json.dumps({"original": {"shape": "star", "color": "green"}, "source": "character"}),
    )
    bots = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["bots"]
    card = next(b for b in bots if b["agent_id"] == "AGT001")
    assert card["avatar"] == {"shape": "star", "color": "green", "source": "character"}
    assert card["icon_url"] == "/experts/avatars/scene-marketing.svg"
