"""Drive real Oteam chat and ask_agent routes with local model substitutes."""

from __future__ import annotations

import asyncio
import json
from contextlib import ExitStack
from unittest.mock import patch

from octop_harness.registry import AgentRegistry
from octop_harness.teams.team_manager import TeamManager
from octop_harness.teams.util import derive_peer_thread_id

from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY
from tests.support.fakes import FakeHarnessAgent
from tests.support.http import chat_ws_path, ws_connect


async def browser_chat_note(client, auth, manager, aid, tid, text):
    agent = manager.get_agent(aid)
    assert isinstance(agent, FakeHarnessAgent)
    async with ws_connect(client._octop_app, chat_ws_path(aid, auth)) as ws:
        await ws.send_json({"type": "user_turn", "thread_id": tid, "text": text})
        frames = await ws.drain_turn()
    assert frames[-1]["type"] == "done"
    assert not [frame for frame in frames if frame["type"] == "error"]
    assert agent.last_request["thread_id"] == tid
    return agent.last_request["configurable"][CONFIG_KEY]


async def ask_browser_members(runtime, host, tid, members):
    """Use the installed harness tool, including the inbox for team hosts."""
    manager = runtime.agent_registry
    harness = manager._harness_manager
    processor = runtime.gateway.processor
    parent = runtime.gateway.thread_registry.get_thread(tid)
    registry = AgentRegistry()
    team = TeamManager(registry)
    completed = {aid: asyncio.Event() for aid in members}
    requests = {}

    async def reply(request):
        requests[request.agent_id] = (request.thread_id, request.configurable)
        return {"stream_text": "Checked"}

    async def stream(aid, request, **kwargs):
        requests[aid] = (request["thread_id"], request["configurable"])
        yield {"type": "token", "content": "Checked"}

    async def after(call, thread, result):
        await processor.record_peer_turn(call, thread, result)
        completed[call.to_agent_id].set()

    async def dispatch(aid):
        config = {
            "agent_id": host,
            "user": str(parent.user_id),
            "thread_id": tid,
            "session_key": parent.session_key,
        }
        result = json.loads(
            await tool.ainvoke(
                {
                    "expert": manager.get_row(aid).name,
                    "message": "Check the test page independently",
                },
                config={"configurable": config},
            )
        )
        assert result["agent_id"] == aid
        assert result["mode"] == ("background" if manager.get_row(host).kind == "team" else "sync")
        await asyncio.wait_for(completed[aid].wait(), 20)
        thread, cfg = requests[aid]
        assert thread == derive_peer_thread_id(tid, aid)
        return aid, (thread, cfg[CONFIG_KEY])

    with ExitStack() as stack:
        for aid in (host, *members):
            entry = harness.get_agent(aid)
            assert isinstance(entry.agent, FakeHarnessAgent)
            row = manager.get_row(aid)
            stack.enter_context(patch.dict(entry.metadata, user_id=row.user_id, name=row.name))
            stack.enter_context(patch.object(entry.agent, "call", reply, create=True))
            registry.add(entry)
        stack.enter_context(patch.object(harness, "team", team))
        stack.enter_context(patch.object(harness, "stream", stream))
        team.set_processor(processor)
        try:
            team.bind_peer_session(prepare=processor.prepare_peer_session, after=after)
            processor.teams.install_host_dispatch(team)
            tool = next(t for t in team.team_tools(agent_id=host) if t.name == "ask_agent")
            return dict(await asyncio.gather(*(dispatch(aid) for aid in members)))
        finally:
            await team.aclose()
