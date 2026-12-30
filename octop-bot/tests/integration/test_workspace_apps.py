"""Check the private and guest routes against the full JWT middleware."""


async def test_only_the_released_external_page_and_its_feedback_form_are_public(env):
    client, _, admin = env
    root = "/api/workspace-apps"
    body = {
        "title": "Feedback",
        "brief": "draft",
        "template": "feedback",
        "audience": "external",
        "html": "<h1>Public</h1>",
    }
    assert (await client.get(root)).status_code == 401
    assert (await client.post(root, json=body)).status_code == 401
    created = await client.post(root, headers=admin, json=body)
    assert created.status_code == 200, created.text
    key = created.json()["id"]
    path = f"{root}/{key}"
    link = f"/api/shares/apps/{key}"
    assert (await client.get(link)).status_code == 404
    assert (await client.get(f"{path}/page?version=0")).status_code == 401
    for action in [
        {"action": "submit", "version": 0, "expected": body["html"]},
        {"action": "approve", "version": 1},
    ]:
        res = await client.post(f"{path}/actions", headers=admin, json=action)
        assert res.status_code == 200, res.text
    assert (await client.get(link)).json()["html"] == body["html"]
    assert (await client.post(link + "/feedback", json={"message": "Visitor"})).is_success
    assert (await client.get(f"{path}/events")).status_code == 401
    assert (await client.get(f"{path}/events", headers=admin)).json()[0]["message"] == "Visitor"
    assert (
        await client.post(f"{path}/actions", headers=admin, json={"action": "pause", "version": 1})
    ).is_success
    assert (await client.get(link)).status_code == 404


async def test_internal_capabilities_with_real_gateway_permissions_and_isolated_expert(
    env_with_agent, monkeypatch
):
    from tests.support.auth import ensure_users

    client, server, admin, agent_id = env_with_agent
    users = await ensure_users(client, admin, "reader", "writer")
    root = "/api/workspace-apps"
    body = {
        "title": "Tracker",
        "brief": "draft",
        "template": "tracker",
        "audience": "internal",
        "html": (
            '<script type="application/json" id="oteam-board">'
            '{"table":"contracts","label":"Title","blocks":[{"type":"Records","text":"Ledger"}]}'
            "</script>"
        ),
    }
    app = (await client.post(root, headers=admin, json=body)).json()
    path = f"{root}/{app['id']}"
    for action in [
        {"action": "submit", "version": 0, "expected": body["html"]},
        {"action": "approve", "version": 1},
    ]:
        (await client.post(path + "/actions", headers=admin, json=action)).raise_for_status()
    (
        await client.put(
            path + "/access",
            headers=admin,
            json={
                "revision": 0,
                "members": "none",
                "readers": ["reader"],
                "writers": ["writer"],
                "agent": True,
                "ingest": True,
            },
        )
    ).raise_for_status()
    event = {"version": 1, "data": {"title": "C1"}}
    assert (await client.post(path + "/ingest", json=event)).status_code == 401
    assert (
        await client.post(path + "/ingest", headers=users["reader"], json=event)
    ).status_code == 403
    (await client.post(path + "/ingest", headers=users["writer"], json=event)).raise_for_status()
    read = {"version": 1, "action": {"op": "list", "table": "events"}}
    assert (await client.post(path + "/runtime", json=read)).status_code == 401
    response = await client.post(path + "/runtime", headers=users["reader"], json=read)
    assert response.json()["rows"][0]["data"] == event["data"]
    question = {"version": 1, "agent_id": agent_id, "prompt": "Assess C1"}
    assert (
        await client.post(path + "/ask", headers=users["reader"], json=question)
    ).status_code == 403
    seen = []

    async def answer(*args, **kwargs):
        seen.append((args, kwargs))
        yield {"type": "token", "node": "agent", "content": "Check the due date."}

    monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(agent_id), "stream", answer)
    experts = (await client.get(path + "/experts?version=1", headers=admin)).json()
    assert agent_id in [x["id"] for x in experts]
    result = await client.post(path + "/ask", headers=admin, json=question)
    assert result.status_code == 200, result.text
    assert result.json() == {"text": "Check the due date."}
    assert len(seen) == 1
