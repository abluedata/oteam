"""Block a real chief web socket and drive a second private request through HTTP."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

from langchain_core.messages import AIMessage

from octop.infra.organization import parallel_chat
from tests.integration import test_private_matching_handoff as managed
from tests.support.auth import auth_header, bootstrap_admin, seed_openai_provider
from tests.support.http import chat_ws_path, ws_connect

private_match = managed.private_match
URL = "/api/organization/chat-coordination/parallel"


async def test_concurrent_questions_reply_out_of_order_but_save_in_input_order(
    app_client, monkeypatch
):
    client, server, home = app_client
    await bootstrap_admin(client, home)
    auth = await auth_header(client)
    await seed_openai_provider(client, auth)
    aid = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    manager = server.app_runtime.agent_registry
    await manager.start(aid)
    row = manager.get_row(aid)
    monkeypatch.setattr(
        server.app_runtime.gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None
    )
    base = f"/api/agents/{aid}/threads"
    tid = (await client.post(base, headers=auth)).json()["thread_id"]
    original, question = "解释第一组条件", "解释另一组条件"
    started, release, delivered = asyncio.Event(), asyncio.Event(), asyncio.Event()
    thinking, finish_slow = asyncio.Event(), asyncio.Event()
    decisions = []
    calls, pushes = [], []

    async def stream(request, **kwargs):
        calls.append(request.thread_id)
        yield {"type": "token", "node": "agent", "content": "第一段"}
        started.set()
        await asyncio.wait_for(release.wait(), 15)
        yield {"type": "token", "node": "agent", "content": "完成"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="第一段完成")]}}

    async def infer(messages):
        text = json.loads(messages[-1].content)["request"]
        decisions.append(text)
        if text == "还有几项？":
            return AIMessage(content='{"action":"answer","text":"三项"}')
        assert text == question
        thinking.set()
        await asyncio.wait_for(finish_slow.wait(), 10)
        return AIMessage(content='{"action":"answer","text":"第二个问题的答案"}')

    hub = server.app_runtime.gateway.ws_hub

    async def pushed(owner, payload):
        if payload["type"] == "dashboard_push":
            pushes.append((owner, payload))
            if len(pushes) == 2:
                delivered.set()

    monkeypatch.setattr(manager.get_agent(aid), "stream", stream)
    monkeypatch.setattr(
        manager.host_models,
        "get",
        lambda model: SimpleNamespace(model_ref=model, chat_model=SimpleNamespace(ainvoke=infer)),
    )
    monkeypatch.setattr(hub, "push_to_user", pushed)
    body = {"source_id": tid, "command_id": "c" * 32, "text": question}
    async with ws_connect(client._octop_app, chat_ws_path(aid, auth)) as ws:
        await ws.send_json(
            {"type": "user_turn", "thread_id": tid, "text": original, "bot_browser": True}
        )
        try:
            await asyncio.wait_for(started.wait(), 6)
            assert hub.is_turn_active(tid)
            slow = asyncio.gather(*(client.post(URL, headers=auth, json=body) for _ in range(2)))
            try:
                await asyncio.wait_for(thinking.wait(), 4)
                other = {"source_id": tid, "command_id": "d" * 32, "text": "还有几项？"}
                quick = await asyncio.wait_for(client.post(URL, headers=auth, json=other), 4)
                assert quick.status_code == 200 and quick.json()["text"] == "三项"
                assert not slow.done() and not pushes and hub.is_turn_active(tid)
                preview = await client.get(URL, headers=auth, params={"source_id": tid})
                pending, finished = preview.json()
                assert pending["text"] == question and pending["reply"] is None
                assert finished["reply"] == quick.json()
            finally:
                finish_slow.set()
                first, second = await asyncio.wait_for(slow, 4)
            assert decisions == [question, other["text"]]
            assert first.status_code == 200, first.text
            assert first.json() == second.json()
            assert first.json()["text"] == "第二个问题的答案"
            assert not pushes and hub.is_turn_active(tid)
            assert not manager.personal_tasks.personal_progress(row.user_id, tid)
        finally:
            release.set()
        frames = await ws.drain_turn()
        assert frames[-1]["type"] == "done", frames
    await asyncio.wait_for(delivered.wait(), 5)
    assert calls == [tid]
    mid = first.json()["message_id"]
    [(owner, payload), (other_owner, other_payload)] = pushes
    assert owner == other_owner
    assert other_payload["message_id"] == quick.json()["message_id"] + "-reply"
    assert (owner, payload["thread_id"], payload["message_id"]) == (
        row.user_id,
        tid,
        mid + "-reply",
    )
    history = (await client.get(f"{base}/{tid}/history", headers=auth)).json()["messages"]
    assert [m["content"] for m in history] == [
        [{"type": "text", "text": v}]
        for v in (original, "第一段完成", question, "第二个问题的答案", other["text"], "三项")
    ], history
    assert [m["id"] for m in history[2:4]] == [mid, mid + "-reply"]


async def test_managed_busy_turn_reuses_authorized_expert_and_original_request(
    private_match, monkeypatch
):
    client, auth, manager, chief_id, owner, tid, expert = private_match
    links = manager.personal_tasks
    org = links.runs.org
    hub = org.sessions.gateway.ws_hub
    seen = []
    inputs = managed.install_text_adapter(monkeypatch, {managed.REQUEST: managed.REPORT})

    async def choose(db, runner, prompt, simple, assignment, cancel):
        assert runner == "antigravity" and not simple and not cancel.workspace
        assert managed.REQUEST in prompt and expert in prompt
        assert cancel.record and not cancel.workspace_mcp_url
        seen.append(assignment)
        return json.dumps({"action": "delegate", "assistant": expert})

    monkeypatch.setattr(parallel_chat, "run_external", choose)
    body = {"source_id": tid, "command_id": "a" * 32, "text": managed.REQUEST}
    hub.mark_turn_active(tid)
    try:
        response = await client.post(URL, headers=auth, json=body)
        assert response.status_code == 200, response.text
        assert response.json()["kind"] == "accepted", response.text
        assert (await client.post(URL, headers=auth, json=body)).json() == response.json()
        [task] = links.personal_progress(owner, tid)
        assert task.source_message_id == response.json()["message_id"]
        async with asyncio.timeout(12):
            while links.personal_progress(owner, tid)[0].status != "completed":
                await asyncio.sleep(0.02)
        assert len(inputs) == len(seen) == 1 and hub.is_turn_active(tid)
    finally:
        hub.mark_turn_idle(tid)
    await asyncio.wait_for(org.drain(org.principal(owner), task.run_id), 8)
    path = f"/api/agents/{chief_id}/threads/{tid}/history"
    async with asyncio.timeout(5):
        while True:
            history = (await client.get(path, headers=auth)).json()["messages"]
            ids = [m.get("id", "") for m in history]
            if task.source_message_id + "-reply" in ids and any(
                i.startswith("handoff:") for i in ids
            ):
                break
            await asyncio.sleep(0.05)
    assert ids[0] == task.source_message_id and ids[-1].startswith("handoff:"), ids
