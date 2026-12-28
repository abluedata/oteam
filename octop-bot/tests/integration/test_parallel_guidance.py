"""Steering an in-flight private answer uses the real turn and never creates a job."""

import asyncio
import json

import pytest
from langchain_core.messages import AIMessage

from octop.infra.db.repos.thread_messages import ThreadMessageInput, ThreadMessageRepo
from octop.infra.errors import OctopError
from octop.infra.organization import parallel_chat
from tests.integration import test_expert_parallel as expert
from tests.integration import test_private_matching_handoff as matching
from tests.support.http import chat_ws_path, ws_connect

private_match = matching.private_match
direct = expert.direct


async def test_private_source_conflict_does_not_suggest_deleting_a_conversation(direct):
    d = direct
    data = {"content": "first", "additional_kwargs": {"octop_author_user_id": d.owner}}
    ThreadMessageRepo(d.links.db).replace_all(
        d.tid, [ThreadMessageInput("m1", "human", json.dumps({"data": data}), 1)]
    )
    with pytest.raises(OctopError) as rejected:
        await matching.turn(d.manager, d.expert, d.owner, d.tid, "m1", "changed")
    assert rejected.value.code.value == "CHAT_MESSAGE_CONFLICT"
    assert rejected.value.status == 409


EDIT = "正在写的这份改成产品需求，最后一行改为修订完成。"


@pytest.mark.parametrize("chief", [False, True])
async def test_guidance_reaches_original_live_turn_once_without_parallel_history(
    direct, monkeypatch, chief
):
    d = direct
    gateway = d.links.runs.org.sessions.gateway
    agent, tid = (d.chief, d.original) if chief else (d.expert, d.tid)
    started, release = asyncio.Event(), asyncio.Event()
    calls = []
    original = "请写验收清单"

    async def stream(request, **kw):
        calls.append(request.messages[-1].content)
        part = "开始" if len(calls) == 1 else "修订完成"
        yield {"type": "token", "node": "agent", "content": part}
        if len(calls) == 1:
            started.set()
            await asyncio.wait_for(release.wait(), 10)
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content=part)]}}

    async def decide(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        assert data["context"]["in_progress"]["question"] == original
        assert data["request"] == EDIT
        return '{"action":"steer"}'

    monkeypatch.setattr(gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    monkeypatch.setattr(d.manager.get_agent(agent), "stream", stream)
    monkeypatch.setattr(parallel_chat, "run_external", decide)
    async with ws_connect(d.client._octop_app, chat_ws_path(agent, d.auth)) as ws:
        await ws.send_json(
            {"type": "user_turn", "thread_id": tid, "text": original, "bot_browser": True}
        )
        try:
            await asyncio.wait_for(started.wait(), 6)
            response = await d.post(EDIT, source_id=tid)
            assert response["kind"] == "steered"
            assert len(gateway.steer.get_state(tid).queue) == 1
            assert d.hub.is_turn_active(tid)
        finally:
            release.set()
        frames = []
        while not frames or frames[-1]["type"] != "turn.ended":
            frames.append(await ws.receive_json())
        types = [f["type"] for f in frames]
        assert types.count("steer.queued") == types.count("steer.drained") == 1
        assert "error" not in types and "turn.resumed" in types
    assert calls == [original, EDIT]
    assert not d.links.personal_progress(d.owner, tid)
    hist = await d.history(agent, tid)
    assert sum(EDIT in str(m["content"]) for m in hist) == 1
    assert not any(m.get("id", "").startswith("parallel-") for m in hist)
    assert sum("修订完成" in str(m["content"]) for m in hist if m["role"] == "assistant") == 1

    # An unfinished preview may settle between two polls, even before the
    # second one arrives. The revision has no separate "-reply" in history.
    async def preview(source, mid):
        query = {"source_id": source, "checking": mid}
        res = await d.client.get(expert.URL, headers=d.auth, params=query)
        res.raise_for_status()
        return res.json()

    mid = response["message_id"]
    assert not await preview(tid, "parallel-" + "0" * 32)
    assert not await preview(d.tid if chief else d.original, mid)
    [settled] = await preview(tid, mid)
    assert settled["reply"] == response
    assert not (await d.client.get(expert.URL, headers=d.auth, params={"source_id": tid})).json()


@pytest.mark.parametrize(
    "change", ["other_turn", "cancelled", "foreign", "read_only", "restricted_session"]
)
async def test_steering_never_crosses_turn_or_permission_boundaries(direct, monkeypatch, change):
    d = direct
    steer = d.links.runs.org.sessions.gateway.steer
    d.hub.mark_turn_active(d.tid)
    owner = d.owner + 1 if change == "foreign" else d.owner
    turn, _, _ = steer.begin_turn(d.tid, user_id=owner)
    steer.remember_context(
        d.tid,
        {
            "octop_bot_browser": True,
            "session_mode": "plan" if change == "restricted_session" else "craft",
        },
    )
    await d.hub.push_to_thread(d.tid, {"type": "turn.started", "turn_id": turn})
    await d.hub.push_to_thread(d.tid, {"type": "user", "content": "原稿"})

    async def decide(*args):
        if change == "other_turn":
            steer.end_turn(d.tid)
            steer.begin_turn(d.tid, user_id=owner)
        if change == "cancelled":
            steer.mark_cancelling(d.tid)
        return '{"action":"steer"}'

    monkeypatch.setattr(parallel_chat, "run_external", decide)
    try:
        result = await d.post(EDIT, read_only=change == "read_only")
        assert result["kind"] == "clarify"
        assert not steer.has_pending(d.tid)
    finally:
        steer.end_turn(d.tid)
        await d.finish()
