"""A missing Antigravity MCP entry point must never silently replay a failed call."""

import asyncio
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

from acp import PROTOCOL_VERSION
from acp.schema import AgentMessageChunk, TextContentBlock, ToolCallProgress, ToolCallStart
from langchain_core.messages import ToolMessage
from octop_harness.acp.session_index import AcpSessionIndex

from octop.infra.organization import public_research
from tests.integration import test_private_matching_handoff as matching

private_match = matching.private_match
REQUEST = "让 git 管理专家去看octop 最近更新了什么内容"
MISSING = 'unknown tool: "call_mcp_tool" — check spelling'
TARGET = "TencentCloud/Octop"


async def test_resumed_chief_recovers_missing_mcp_as_confirmable_card(private_match, monkeypatch):
    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    calls = matching.install_text_adapter(monkeypatch, {REQUEST: "已汇总模拟更新"})
    lookup = AsyncMock(return_value={"kind": "release", "version": "v42", "summary": "更新"})
    monkeypatch.setattr(public_research, "public_research", lookup)
    monkeypatch.setattr(AcpSessionIndex, "get", lambda *_: "existing")
    monkeypatch.setattr("octop_harness.acp.service._kill_process_tree", lambda _: None)
    conn = AsyncMock()
    conn.initialize.return_value = SimpleNamespace(protocol_version=PROTOCOL_VERSION)
    conn.resume_session.return_value = SimpleNamespace()
    args = {"assistant": active, "collaboration": "single", "public_sources": [TARGET]}

    @asynccontextmanager
    async def spawn(host, *argv, **kwargs):
        async def prompt(session_id, prompt):
            assert session_id == "existing"
            await host.session_update(
                session_id,
                ToolCallStart(
                    tool_call_id="failed-1",
                    title="MCP Tool octop_bot_delegate",
                    raw_input={
                        "ServerName": "octop-agents",
                        "ToolName": "octop_bot_delegate",
                        "Arguments": args,
                    },
                    status="in_progress",
                ),
            )
            await host.session_update(
                session_id,
                ToolCallProgress(tool_call_id="failed-1", status="failed", raw_output=MISSING),
            )
            await host.session_update(
                session_id,
                AgentMessageChunk(content=TextContentBlock(type="text", text="请检查服务重启")),
            )
            return SimpleNamespace(stop_reason="end_turn")

        conn.prompt.side_effect = prompt
        yield conn, SimpleNamespace(pid=1234567, returncode=None)

    monkeypatch.setattr("acp.spawn_agent_process", spawn)
    request = {
        "agent_id": chief,
        "user": str(owner),
        "thread_id": tid,
        "source": "dashboard",
        "messages": [{"role": "user", "content": REQUEST, "id": "git-request"}],
        "configurable": {
            "locale": "zh",
            "octop_bot_browser": True,
            "personal_request": {"text": REQUEST, "message_id": "git-request"},
        },
    }
    chunks = [chunk async for chunk in manager.stream(chief, request)]
    conn.resume_session.assert_awaited_once()
    assert "octop-agents" in [s.name for s in conn.resume_session.await_args.kwargs["mcp_servers"]]
    messages = await manager.get_agent(chief).aget_history(tid)
    tools = [m for m in messages if isinstance(m, ToolMessage)]
    assert tools and tools[0].status == "error" and tools[0].content == MISSING, chunks
    assert len(tools) == 2, [m.content for m in messages]
    assert tools[1].name == "octop_bot_propose_dispatch" and tools[1].status == "success"
    card = json.loads(tools[1].content)
    assert card["original_text"] == REQUEST and card["experts"][0]["agent_id"] == active
    assert card["public_sources"] == [TARGET] and not card["workspaces"]
    assert card["proposal_id"] in str(chunks)
    assert "请检查服务重启" not in str(chunks) and "确认" in messages[-1].content
    assert "任务尚未创建" not in messages[-1].content
    assert not tasks.personal_progress(owner, tid) and not calls and not lookup.called
    confirm = {"source_id": tid, "proposal_id": card["proposal_id"], "version": card["version"]}
    for _ in range(2):
        result = await client.post(
            "/api/organization/chat-coordination/confirm", headers=auth, json=confirm
        )
        assert result.status_code == 200, result.text
        org = tasks.runs.org
        snap = await asyncio.wait_for(org.drain(org.principal(owner), result.json()["run_id"]), 10)
        assert snap.status == "completed"
    [item] = tasks.personal_progress(owner, tid)
    assert item.delivery_status == "appended" and item.selected_expert_ids == [active]
    assert item.request_text == REQUEST and len(calls) == 1
    lookup.assert_awaited_once_with(repository=TARGET)


async def test_recovery_ignores_non_dispatch_events_and_uncertain_outcomes(private_match):
    from octop.infra.agents.acp.chief_mcp import bind_chief_turn
    from octop.infra.agents.acp.dispatch_recovery import observe_dispatch

    client, _, manager, chief, owner, tid, active = private_match
    payload = {
        "ServerName": "octop-agents",
        "ToolName": "octop_bot_delegate",
        "Arguments": {"assistant": active},
    }
    start = {
        "type": "tool_start",
        "call_id": "abc",
        "name": "octop_bot_delegate",
        "status": "in_progress",
        "args": json.dumps(payload),
    }
    fail = {
        "type": "tool_update",
        "call_id": "abc",
        "name": "octop_bot_delegate",
        "status": "failed",
        "output": MISSING,
    }
    text = {"type": "text_delta", "text": MISSING}
    cases = [
        [text],
        [fail],
        [start, {**fail, "call_id": "different"}],
        [start, {**fail, "output": "timeout"}],
        [start, {**fail, "output": "permission denied"}],
        [start, {**fail, "status": "completed"}],
        [start, fail, {**start, "call_id": "retry"}],
        [start, fail, {"type": "permission_request"}],
        [{**start, "args": "{"}, fail],
        [{**start, "args": json.dumps({**payload, "ServerName": "another"})}, fail],
        [{**start, "args": json.dumps({**payload, "ToolName": "octop_bot_create"})}, fail],
    ]
    for extra in [
        {"assistant": "absent"},
        {"workspaces": [{"workspace": "private"}]},
        {"collaboration": "team"},
        {"owner": owner},
        {"public_sources": ["unrelated/repo"]},
        {"refs": ["not-this-thread"]},
    ]:
        modified = {**payload, "Arguments": {**payload["Arguments"], **extra}}
        cases.append([{**start, "args": json.dumps(modified)}, fail])

    checks = [(f"guard-{n}", events) for n, events in enumerate(cases)]
    checks.extend((kind, [start, fail]) for kind in ["pending", "read-only", "already-received"])
    for case, events in checks:
        req = await matching.turn(manager, chief, owner, tid, case, REQUEST)
        if case == "read-only":
            req["configurable"]["personal_request"]["can_dispatch"] = False
        with bind_chief_turn(chief, tid, req, manager=manager):
            assert not observe_dispatch("other", "antigravity", {"on_message": AsyncMock()})
            assert not observe_dispatch(tid, "codex", {"on_message": AsyncMock()})
            if case == "already-received":
                rejected = await matching.rpc(
                    client,
                    req,
                    "octop_bot_delegate",
                    assistant=active,
                    public_sources=["other/repo"],
                )
                assert rejected["reason"] == "invalid_public_source"
            send = AsyncMock()
            recovery = observe_dispatch(tid, "antigravity", {"on_message": send})
            assert recovery
            for event in [*events, text]:
                await recovery.observe(event, False)
            status = "permission_required" if case == "pending" else "completed"
            await recovery.finish({"status": status})
            assert [call.args[0] for call in send.await_args_list] == [*events, text], events
    assert not observe_dispatch(tid, "antigravity", {"on_message": AsyncMock()})
    assert not manager.personal_tasks.personal_progress(owner, tid)
