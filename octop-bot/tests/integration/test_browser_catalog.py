"""Browser catalog via the running application, without starting a browser."""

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
    result = (await client.get(catalog, params=query, headers=user)).json()
    assert not result["can_manage"]
    assert "shortcuts" not in result
    assert [p["resource"] for p in result["pages"]] == ["prod-db"]
    for i, level in enumerate(["view", "deny"], start=2):
        assert (
            await client.put(grants, headers=admin, json={**grant, "access": level})
        ).json() == {"version": i}
        visible = (await client.get(catalog, params=query, headers=user)).json()["pages"]
        assert [p["access"] for p in visible] == (["view"] if level == "view" else [])
    assert (await client.put(grants, headers=admin, json=grant)).json() == {"version": 4}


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
