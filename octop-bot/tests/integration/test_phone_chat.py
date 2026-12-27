"""Personal phone pairing through the real transport and dashboard gateway."""

import asyncio

from cryptography.hazmat.primitives.asymmetric import ec
from langchain_core.messages import AIMessage

from tests.integration import test_chief_handoffs as handoffs
from tests.integration.test_remote_access import approve, claim, invite, login, ws_for

chief = handoffs.chief


async def test_personal_phone_starts_and_resumes_dashboard_thread(chief, monkeypatch):
    client, server, auth, manager, row, _ = chief
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    seen = []

    async def stream(request):
        seen.append(request["thread_id"])
        yield {"type": "token", "node": "agent", "content": "OK"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="OK")]}}

    monkeypatch.setattr(manager.get_agent(row.agent_id), "stream", stream)
    key = ec.generate_private_key(ec.SECP256R1())
    issued = await invite(client, auth, [{"target_type": "account", "target_id": "self"}])
    grant = await claim(client, key, issued["code"])
    await approve(client, auth, grant)
    async with asyncio.timeout(12), ws_for(client) as ws:
        await login(ws, key, grant["device_id"])
        ready = await ws.receive_json()
        assert any(
            a["target_type"] == "assistant" and a["target_id"] == row.agent_id
            for a in ready["targets"]
        ), ready
        scope = {"target_type": "assistant", "target_id": row.agent_id}
        msg = {
            **scope,
            "type": "command",
            "request_id": "one",
            "command": {**scope, "kind": "start", "command_id": "one", "text": "hello"},
        }
        await ws.send_json(msg)
        receipt = await ws.receive_json()
        assert receipt["type"] == "receipt", receipt
        tid = receipt["receipt"]["run_id"]
        await ws.send_json(msg)
        duplicate = await ws.receive_json()
        assert duplicate == receipt
        while True:
            frame = await ws.receive_json()
            thread = next((a for a in frame.get("targets", []) if a["target_id"] == tid), None)
            if thread and "reply" in thread["capabilities"] and seen:
                break
        scope = {"target_type": "thread", "target_id": tid, "run_id": thread["run_id"]}
        await ws.send_json(
            {
                **scope,
                "type": "command",
                "request_id": "two",
                "command": {
                    **scope,
                    "kind": "reply",
                    "generation": 1,
                    "command_id": "two",
                    "text": "again",
                },
            }
        )
        reply = await ws.receive_json()
        assert reply["type"] == "receipt", reply
        while len(seen) < 2:
            await asyncio.sleep(0.05)
        assert seen == [tid, tid]

    limited = await invite(client, auth, [{"target_type": "thread", "target_id": tid}])
    grant = await claim(client, key, limited["code"])
    await approve(client, auth, grant)
    async with ws_for(client) as ws:
        await login(ws, key, grant["device_id"])
        ready = await ws.receive_json()
        assert len(ready["targets"]) == 1
        assert "reply" not in ready["targets"][0]["capabilities"]
        await ws.send_json(
            {
                **scope,
                "type": "command",
                "request_id": "three",
                "command": {
                    **scope,
                    "kind": "reply",
                    "generation": 1,
                    "command_id": "three",
                    "text": "blocked",
                },
            }
        )
        assert (await ws.receive_json())["type"] == "error"
        assert seen == [tid, tid]
