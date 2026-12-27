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
