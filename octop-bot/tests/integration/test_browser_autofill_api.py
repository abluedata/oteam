"""HTTP permission/input boundaries without a browser or real credential."""

from typing import Any

from tests.support.auth import create_user

BASE = "/api/browser/ego"


async def test_autofill_requires_auth_and_known_owned_session(env_with_provider: Any) -> None:
    client, _, auth = env_with_provider
    path = "/api/browser/ego/bindings/unknown-session/autofill"
    result = await client.post(path, headers=auth, json={"control_epoch": 0})
    assert result.status_code == 404
    assert "dummy-password" not in result.text
    # The API accepts an epoch only, never credentials or arbitrary actions.
    for body in [
        {"control_epoch": "0"},
        {"control_epoch": 0, "submit": True},
        {"control_epoch": 0, "action": "click"},
    ]:
        assert (await client.post(path, headers=auth, json=body)).status_code == 422
    assert (await client.post(path, json={"control_epoch": 0})).status_code in {401, 403}


async def test_resource_credential_lifecycle_and_isolation(env_with_main_agent: Any) -> None:
    client, server, admin, _ = env_with_main_agent
    owner = await create_user(client, admin, username="fill-owner", permissions=["browser"])
    uid = server.user_manager.get("fill-owner").id
    aid = "fill-agent"
    server.services.agent_repo.create(agent_id=aid, user_id=uid, name=aid)
    query = {"agent_id": aid}
    pages = []
    for resource in ("east", "west", ""):
        res = await client.post(
            BASE + "/pages",
            headers=admin,
            json={"name": "Portal", "url": "https://portal.example/login", "resource": resource},
        )
        page = res.json()
        pages.append(page["page_id"])
        grant = {**query, **page, "access": "control"}
        assert (await client.put(BASE + "/grants", headers=admin, json=grant)).status_code == 200

    async def statuses():
        response = await client.get(BASE + "/catalog", headers=owner, params=query)
        assert "dummy-password" not in response.text
        return [p["autofill"] for p in response.json()["pages"]]

    path = BASE + "/credentials/" + pages[0]
    payload = {"version": 1, "password": "dummy-password"}
    empty = {"configured": False, "enabled": False}
    assert await statuses() == [empty, empty, None]
    assert (await client.put(path, params=query, headers=admin, json=payload)).status_code == 403
    for extra in (
        {"version": "1"},
        {"enabled": 1},
        {"submit": True},
        {"password": {"value": "dummy-password"}},
    ):
        invalid = await client.put(path, params=query, headers=owner, json={**payload, **extra})
        assert invalid.status_code == 422 and "dummy-password" not in invalid.text
    denied = await client.put(
        BASE + "/credentials/" + pages[2], params=query, headers=owner, json=payload
    )
    assert denied.status_code == 403
    saved = await client.put(path, params=query, headers=owner, json=payload)
    assert saved.status_code == 204 and not saved.content
    assert (await statuses())[0] == {"configured": True, "enabled": False}
    for enabled in (True, False, True):
        toggle = await client.put(
            path, params=query, headers=owner, json={"version": 1, "enabled": enabled}
        )
        assert toggle.status_code == 204
        assert await statuses() == [{"configured": True, "enabled": enabled}, empty, None]
    assert (
        await client.delete(path, params={**query, "version": 1}, headers=owner)
    ).status_code == 204
    assert (await statuses())[0] == empty
    assert (await client.put(path, params=query, headers=owner, json=payload)).status_code == 204
    for level in ("view", "control"):
        change = await client.put(
            BASE + "/grants", headers=admin, json={**query, "page_id": pages[0], "access": level}
        )
        assert change.status_code == 200
    assert (await statuses())[0] == empty
    assert (await client.put(path, params=query, headers=owner, json=payload)).status_code == 409
