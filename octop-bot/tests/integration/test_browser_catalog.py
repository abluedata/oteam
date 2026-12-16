"""Browser catalog via the running application, without starting a browser."""

import asyncio

from tests.support.auth import create_user

BASE = "/api/browser/ego"


async def test_browser_catalog_permissions_and_versions(env_with_main_agent):
    client, server, admin, admin_agent = env_with_main_agent
    user = await create_user(client, admin, username="operator", permissions=["browser"])
    other = await create_user(client, admin, username="other", permissions=["browser"])
    restricted = await create_user(client, admin, username="restricted", permissions=[])
    owner = server.user_manager.get("operator")
    agent = "catalog-agent"
    server.services.agent_repo.create(agent_id=agent, user_id=owner.id, name=agent)
    query = {"agent_id": agent}
    catalog = BASE + "/catalog"
    assert (await client.get(catalog, params=query)).status_code == 401
    for headers in [other, restricted]:
        assert (await client.get(catalog, params=query, headers=headers)).status_code == 403
    assert (
        await client.get(catalog, params={"agent_id": admin_agent}, headers=user)
    ).status_code == 403
    result = await client.get(catalog, params=query, headers=user)
    assert result.json()["pages"] == []
    page = (
        await client.post(
            BASE + "/pages",
            headers=admin,
            json={"name": "portal", "url": "https://portal.example/app", "resource": "prod-db"},
        )
    ).json()
    grant = {**query, "page_id": page["page_id"], "access": "control"}
    grants = BASE + "/grants"
    assert (await client.put(grants, headers=user, json=grant)).status_code == 403
    assert (await client.put(grants, headers=admin, json=grant)).json() == {"version": 1}
    template = {
        "name": "Open portal",
        "page_id": page["page_id"],
        "steps": [
            {"kind": kind, "value": ""}
            for kind in ("open", "login", "locate", "confirm", "activate", "bind")
        ],
    }
    assert (
        await client.post(BASE + "/shortcuts", params=query, headers=user, json=template)
    ).status_code == 200
    result = (await client.get(catalog, params=query, headers=user)).json()
    assert not result["can_manage"]
    template = result["shortcuts"][0]
    path = BASE + "/shortcuts/" + template.pop("shortcut_id")
    assert (await client.get(path + "/versions", params=query, headers=other)).status_code == 404
    assert (
        await client.put(
            path, params=query, headers=user, json={**template, "steps": template["steps"][:1]}
        )
    ).status_code == 422
    changes = await asyncio.gather(
        *(
            client.put(path, params=query, headers=user, json={**template, "name": name})
            for name in ["prod1", "prod2"]
        )
    )
    assert sorted(res.status_code for res in changes) == [200, 409]
    versions = (await client.get(path + "/versions", params=query, headers=user)).json()
    assert [v["version"] for v in versions] == [2, 1]
    assert (
        await client.delete(path, params={**query, "version": 1}, headers=user)
    ).status_code == 409
    for i, level in enumerate(["view", "deny"], start=2):
        assert (
            await client.put(grants, headers=admin, json={**grant, "access": level})
        ).json() == {"version": i}
        assert (await client.get(path + "/versions", params=query, headers=user)).status_code == 403
        assert (
            await client.delete(path, params={**query, "version": 2}, headers=user)
        ).status_code == 403
    result = (await client.get(catalog, params=query, headers=user)).json()
    assert result["pages"] == result["shortcuts"] == []
    assert (await client.put(grants, headers=admin, json=grant)).json() == {"version": 4}
    assert (await client.delete(path, params={**query, "version": 2}, headers=user)).json() == {
        "version": 3
    }
    assert not (await client.get(catalog, params=query, headers=user)).json()["shortcuts"]


async def test_browser_catalog_rejects_untrusted_address(env_with_main_agent):
    client, _, admin, agent = env_with_main_agent
    user = await create_user(client, admin, username="member", permissions=["browser"])
    pages = BASE + "/pages"
    payload = {"name": "sandbox", "url": "http://127.0.0.1:8080/#/home"}
    assert (await client.post(pages, headers=user, json=payload)).status_code == 403
    for url in [
        "file:///tmp/test",
        "javascript:alert(1)",
        "data:text/html,hello",
        "https://example.com./",
        "https://example.com@other.example/",
        "https://example.com%2e/",
        "https://host.example/../path",
        "https://host.example/#/route?token=secret",
        "https://host.example/\\evil",
    ]:
        response = await client.post(pages, headers=admin, json={**payload, "url": url})
        assert response.status_code == 422, response.text
    page = (await client.post(pages, headers=admin, json=payload)).json()
    assert (await client.post(pages, headers=admin, json=payload)).status_code == 409
    grant = {**page, "agent_id": agent, "access": "control"}
    assert (await client.put(BASE + "/grants", headers=admin, json=grant)).status_code == 200
    shortcut = {**page, "name": "test", "steps": [{"kind": "open", "value": ""}]}
    path = BASE + "/shortcuts"
    params = {"agent_id": agent}
    for override in [
        {"url": "https://other.example/"},
        {"steps": [{"kind": "open", "value": "evil"}]},
        {"steps": [{"kind": "script", "value": "alert(1)"}]},
    ]:
        assert (
            await client.post(path, params=params, headers=admin, json={**shortcut, **override})
        ).status_code == 422
    assert (await client.post(path, params=params, headers=admin, json=shortcut)).json()[
        "version"
    ] == 1
