"""Real device admission, withdrawn authority and explicit desktop adoption."""

from cryptography.hazmat.primitives.asymmetric import ec

from tests.integration.test_remote_access import URL, approve, claim, invite, login, ws_for
from tests.integration.test_remote_control_sync import LocalModel, wait_for_status


async def test_revoked_device_needs_exact_desktop_adoption_of_unused_input(env, monkeypatch):
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    client, _, auth = env
    org = client._octop_app.state.remote_runs.org
    org.executor = model = LocalModel()
    body = {"command_id": "initial", "intent": {"goal": "撤回", "decision": "允许未审批计划撤回"}}
    first = (await client.post("/api/organization/goals", json=body, headers=auth)).json()
    scope = {k: first[k] for k in ("target_type", "target_id")}
    run = {**scope, "run_id": first["run_id"]}
    before = await wait_for_status(client, auth, run, "waiting")
    await client.post(
        URL + "/commands",
        headers=auth,
        json={**run, "generation": before["generation"], "kind": "stop", "command_id": "desk-stop"},
    )
    stopped = await wait_for_status(client, auth, run, "stopped")
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(client, key, (await invite(client, auth, [scope]))["code"])
    await approve(client, auth, grant)
    phone = grant["device_id"]
    async with ws_for(client) as ws:
        await login(ws, key, phone)
        ready = await ws.receive_json()
        assert ready["type"] == "ready" and len(ready["targets"]) == 1
        assert ready["targets"][0]["pending_count"] == 0
        cmd = {
            **run,
            "command_id": "phone-1",
            "kind": "append",
            "generation": stopped["generation"],
            "text": "先只做风险说明",
        }
        await ws.send_json({**run, "request_id": "x", "type": "command", "command": cmd})
        assert (await ws.receive_json())["receipt"]["command_id"] == "phone-1"
        assert (await client.delete(URL + "/devices/" + phone, headers=auth)).status_code == 200
    org.control.recover(org.principal(1), first["run_id"])
    snap = await wait_for_status(client, auth, run, "stopped")
    assert snap["review_required"] and snap["review_append_ids"] == ["phone-1"]
    wake = {
        **run,
        "kind": "resume",
        "command_id": "adopt",
        "generation": snap["generation"],
        "requirements_version": snap["requirements_version"],
    }
    assert (await client.post(URL + "/commands", headers=auth, json=wake)).status_code == 409
    accepted = await client.post(
        URL + "/commands", headers=auth, json={**wake, "reviewed_appends": ["phone-1"]}
    )
    assert accepted.status_code == 200, accepted.text
    fresh = await wait_for_status(client, auth, run, "waiting")
    assert not fresh["review_required"] and fresh["pending"][0]["kind"] == "decision"
    assert not model.calls


async def test_phone_reject_persists_after_device_revocation_and_desktop_amends(
    env_admin_alice, monkeypatch
):
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    client, _, auth, outsider = env_admin_alice
    org = client._octop_app.state.remote_runs.org
    org.executor = model = LocalModel()
    body = {"command_id": "start", "intent": {"goal": "采购撤回", "prototype_first": True}}
    created = (await client.post("/api/organization/goals", json=body, headers=auth)).json()
    scope = {k: created[k] for k in ("target_type", "target_id")}
    run = {**scope, "run_id": created["run_id"]}
    snap = await wait_for_status(client, auth, run, "waiting")
    ticket = snap["pending"][0]
    assert ticket["kind"] == "prototype" and "reject" in snap["capabilities"]
    reject = {
        **run,
        "generation": snap["generation"],
        "command_id": "veto",
        "kind": "reject",
        **{k: ticket[k] for k in ("seat_id", "pending_id", "revision", "requirements_version")},
    }
    url = URL + "/commands"
    assert (await client.post(url, json=reject, headers=outsider)).status_code == 403
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(client, key, (await invite(client, auth, [scope]))["code"])
    await approve(client, auth, grant)
    phone = grant["device_id"]
    async with ws_for(client) as ws:
        await login(ws, key, phone)
        assert (await ws.receive_json())["type"] == "ready"
        for request_id in ("first", "retry"):
            await ws.send_json(
                {**run, "request_id": request_id, "type": "command", "command": reject}
            )
            receipt = (await ws.receive_json())["receipt"]
            assert receipt["kind"] == "reject" and receipt["seq"] == snap["through_seq"] + 1
            assert receipt["status"] == "waiting"
        await ws.send_json({**run, "request_id": "snap", "type": "snapshot"})
        device = (await ws.receive_json())["snapshot"]
        assert device == await wait_for_status(client, auth, run, "waiting")
        assert not device["confirmations"] and not device["pending"]
        assert "reject" not in device["capabilities"]
        (refusal,) = device["rejections"]
        assert refusal["assignee_id"] == ticket["assignee_id"] and refusal["rejected_at"]
        assert (await client.delete(URL + "/devices/" + phone, headers=auth)).status_code == 200
    org.control.recover(org.principal(ticket["assignee_id"]), run["run_id"])
    assert device == await wait_for_status(client, auth, run, "waiting")
    assert len(model.calls) == 1
    assert (await client.post(url, json=reject, headers=auth)).status_code == 403
    assert (
        await client.post(
            url, json={**reject, "kind": "confirm_prototype", "command_id": "yes"}, headers=auth
        )
    ).status_code == 409
    change = {
        **run,
        "generation": snap["generation"],
        "command_id": "revise",
        "kind": "append",
        "text": "限制撤回范围",
    }
    assert (await client.post(url, json=change, headers=auth)).status_code == 200
    fresh = await wait_for_status(client, auth, run, "waiting")
    assert (
        fresh["requirements_version"] == 2 and fresh["pending"][0]["revision"] > ticket["revision"]
    )
    assert len(model.calls) == 2 and fresh["rejections"] == [refusal]
    assert "reject" in fresh["capabilities"]
    new = {
        **reject,
        "command_id": "again",
        "revision": fresh["pending"][0]["revision"],
        "requirements_version": 2,
    }
    assert (await client.post(url, json=new, headers=auth)).status_code == 200
    final = await wait_for_status(client, auth, run, "waiting")
    assert len(final["rejections"]) == 2 and not final["pending"] and len(model.calls) == 2
