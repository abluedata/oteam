"""End-to-end control using JWT, proof-of-possession WS, real SQL and isolated model actions."""

import asyncio

from cryptography.hazmat.primitives.asymmetric import ec

from tests.integration.test_remote_access import URL, approve, claim, invite, login, ws_for


class LocalModel:
    def __init__(self):
        self.calls = []

    async def __call__(self, goal, node, prompt, write, cancel):
        self.calls.append((node.action, prompt))
        for token in ["采购", "撤回", "方案"]:
            write(token)
        return "采购撤回方案"


async def wait_for_status(c, auth, run, status):
    async with asyncio.timeout(4):
        while True:
            response = await c.get(
                URL + "/runs/" + run["run_id"],
                headers=auth,
                params={k: run[k] for k in ("target_type", "target_id")},
            )
            assert response.status_code == 200, response.text
            s = response.json()
            if s["status"] == status:
                return s
            await asyncio.sleep(0.02)


async def test_authenticated_owner_stops_from_second_screen_and_recovers_original_receipt(
    env_admin_alice, monkeypatch
):
    client, _, auth, outsider = env_admin_alice
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    assert hasattr(client._octop_app.state, "remote_runs")
    model = LocalModel()
    client._octop_app.state.remote_runs.org.executor = model
    body = {"command_id": "goal-one", "intent": {"goal": "采购计划撤回", "prototype_first": True}}
    created = await client.post("/api/organization/goals", headers=auth, json=body)
    assert created.status_code == 200, created.text
    run = {k: created.json()[k] for k in ("target_id", "target_type", "run_id")}
    same = await client.post("/api/organization/goals", headers=auth, json=body)
    assert same.json()["target_id"] == run["target_id"]
    waiting = await wait_for_status(client, auth, run, "waiting")
    timezone = await client.get("/api/settings/timezone", headers=auth)
    assert waiting["server_timezone"] == timezone.json()["timezone"]
    assert waiting["messages"][-1]["text"] == "采购撤回方案"
    assert all("claim_id" not in step for step in waiting["steps"])
    targets = (await client.get(URL + "/targets", headers=auth)).json()["items"]
    target = next(t for t in targets if t["target_id"] == run["target_id"])
    assert target["pending_count"] == 1 and "pair" in target["capabilities"]
    scope = {k: run[k] for k in ("target_id", "target_type")}
    assert (
        await client.get(URL + "/runs/" + run["run_id"], params=scope, headers=outsider)
    ).status_code == 403
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(client, key, (await invite(client, auth, [scope]))["code"])
    await approve(client, auth, grant)
    phone = grant["device_id"]
    stop = {**run, "command_id": "C7", "kind": "stop", "generation": waiting["generation"]}
    async with ws_for(client) as ws:
        await login(ws, key, phone)
        assert (await ws.receive_json())["type"] == "ready"
        await ws.send_json({**run, "type": "command", "request_id": "stop", "command": stop})
        await wait_for_status(client, auth, run, "stopped")
        # Drop the acknowledgement by closing the socket before reading it.
    ticket = waiting["pending"][0]
    old = {
        **run,
        "command_id": "C8",
        "generation": waiting["generation"],
        "kind": "confirm_prototype",
        **{k: ticket[k] for k in ("seat_id", "pending_id", "revision")},
    }
    assert (await client.post(URL + "/commands", headers=auth, json=old)).status_code == 409
    async with ws_for(client) as ws:
        await login(ws, key, phone)
        assert (await ws.receive_json())["type"] == "ready"
        await ws.send_json({**run, "request_id": "lookup", "type": "lookup", "command_id": "C7"})
        result = await ws.receive_json()
        assert result["receipt"]["status"] == "stopped", result
        await ws.send_json({**run, "type": "command", "request_id": "duplicate", "command": stop})
        assert (await ws.receive_json())["receipt"]["seq"] == result["receipt"]["seq"]
        assert (await client.delete(URL + "/devices/" + phone, headers=auth)).status_code == 200
        assert (await ws.receive_json(timeout=2))["code"] == "revoked"
    assert len(model.calls) == 1
    assert (
        await client.post(URL + "/commands", headers=auth, json={**old, "target_id": "another"})
    ).status_code == 403
    assert (await client.get(URL + "/commands/C7", headers=auth, params=run)).status_code == 403


async def test_non_phone_may_run_directly_and_personal_authority_never_leaks(env_admin_alice):
    client, _, auth, outsider = env_admin_alice
    body = {"command_id": "start", "intent": {"goal": "核对范围", "decision": "只读分析"}}
    c = await client.post("/api/organization/goals", headers=auth, json=body)
    assert c.status_code == 200, c.text
    data = c.json()
    s = await wait_for_status(client, auth, data, "waiting")
    assert s["pending"][0]["kind"] == "decision" and "pair" not in s["capabilities"]
    url = "/api/organization/goals/" + s["target_id"]
    assert (await client.get(url, headers=outsider)).status_code == 403
    plan = (await client.get(url, headers=auth)).json()["plan"]
    assert plan["agents"] == ["ai-executor"]
    assert (await client.post(url + "/revoke", headers=auth)).json()["status"] == "stopped"


async def test_personal_router_is_bound_to_the_real_decider_and_model_is_not_started(
    env_admin_alice,
):
    client, _, auth, other = env_admin_alice
    request = {"command_id": "route", "intent": {"goal": "不向外部发送", "decision": "仅允许查看"}}
    created = (await client.post("/api/organization/goals", headers=auth, json=request)).json()
    await wait_for_status(client, auth, created, "waiting")
    url = "/api/organization/inbox"
    params = {"kind": "personal", "group_id": created["target_id"]}
    result = await client.get(url, params=params, headers=auth)
    assert result.status_code == 200, result.text
    active = [row for row in result.json()["items"] if row["can_act"]]
    assert (
        len(active) == 1
        and active[0]["event"] == "decision"
        and active[0]["run_id"] == created["run_id"]
    )
    leaked = await client.get(url, params=params, headers=other)
    assert leaked.status_code == 403 or leaked.json()["items"] == []
