"""Use the production model adapter, pointed only at an isolated loopback SSE peer."""

import asyncio
import json

from octop.infra.bot_groups.ai_team_domain.llm import save_llm_config
from tests.integration.test_remote_control_sync import URL, wait_for_status


async def test_plan_dispatches_once_and_streams_provider_bytes_without_replay(env, monkeypatch):
    client, server, auth = env
    calls = []
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")

    async def handle(reader, writer):
        try:
            request = await reader.readuntil(b"\r\n\r\n")
            length = next(
                int(line.split(b":")[1])
                for line in request.lower().splitlines()
                if line.startswith(b"content-length:")
            )
            calls.append(json.loads(await reader.readexactly(length)))
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
            )
            for token in ["采购", "撤回", "\nA"]:
                chunk = {"choices": [{"delta": {"content": token}}]}
                writer.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode())
                await writer.drain()
            writer.write(b"data: [DONE]\n\n")
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    async with await asyncio.start_server(handle, "127.0.0.1", 0) as peer:
        port = peer.sockets[0].getsockname()[1]
        save_llm_config(
            server.services.db,
            base_url=f"http://127.0.0.1:{port}/v1",
            model="local-model",
            api_key="test",
        )
        body = {
            "command_id": "model-1",
            "intent": {"goal": "采购计划撤回", "prototype_first": True},
        }
        c = await client.post("/api/organization/goals", headers=auth, json=body)
        assert c.status_code == 200, c.text
        data = c.json()
        service = client._octop_app.state.remote_runs.org
        snap = await service.drain(service.principal(1), data["run_id"])
        assert snap.status == "waiting", snap.steps
        waiting = await wait_for_status(client, auth, data, "waiting")
        assert waiting["messages"][-1]["text"] == "采购撤回\nA"
        path = URL + "/runs/" + data["run_id"] + "/events"
        params = {k: data[k] for k in ("target_type", "target_id")}
        events = (await client.get(path, headers=auth, params=params)).json()["events"]
        deltas = [e for e in events if e["speaker_id"] == "ai-executor" and e["kind"] == "delta"]
        assert [d["offset"] for d in deltas] == [0, 6, 12]
        assert len(calls) == 1 and calls[0]["stream"] and calls[0]["model"] == "local-model"
        assert (await client.post("/api/organization/goals", headers=auth, json=body)).json()[
            "run_id"
        ] == data["run_id"]
        assert len(calls) == 1
