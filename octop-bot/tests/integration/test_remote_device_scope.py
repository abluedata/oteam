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
