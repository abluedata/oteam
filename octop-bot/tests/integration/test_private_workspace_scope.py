"""A private chief chat has no implicit workspace grant, even with smart approval."""

from pathlib import Path
from types import SimpleNamespace

import pytest
from octop_harness.acp.models import ACPConfig, ACPRunnerConfig
from octop_harness.acp.service import ACPService

from octop.infra.agents import bot_workspace
from octop.infra.agents.acp import smart_approval
from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.agents.private_context import private_tool_allowed
from octop.infra.agents.teams.file_target import DIR_KEY, HOST_KEY
from tests.integration import test_chief_handoffs as handoffs

chief = handoffs.chief
QUESTION = "只回答，不派发任务：任务进度页展示什么？"


@pytest.fixture
def managed_chief(chief, monkeypatch, tmp_path):
    _, server, _, manager, row, _ = chief
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    monkeypatch.setattr(manager, "effective_managed_runner", lambda _: "antigravity")
    listed = []

    def shared(*args, **kwargs):
        listed.append(True)
        return [("shared", str(tmp_path / "shared"))]

    monkeypatch.setattr(bot_workspace, "shared_workspaces_for_user", shared)
    return manager, row, tid, listed


@pytest.mark.parametrize("mode", [None, "ask", "plan", "no_browser_flag"])
async def test_no_implicit_private_workspace(managed_chief, mode, tmp_path):
    manager, row, tid, listed = managed_chief
    extra = {"configurable": {}} if mode == "no_browser_flag" else {"conversation_mode": mode}
    req = handoffs.prepare_turn(manager, row, tid, "q", QUESTION, **extra)
    smart_approval.prepare_shared_roots(tid, (str(tmp_path / "stale"),))
    await attach_managed_turn(manager, row.agent_id, req)
    cfg = req["configurable"]
    assert not listed
    assert not {"octop-team-workspace", "octop-files"}.intersection(cfg["acp_mcp_servers"])
    assert not smart_approval.consume_shared_roots(tid)
    assert "共享工作区目录" not in cfg.get("acp_prompt_note", "")
    assert "ls -la" not in cfg.get("acp_prompt_note", "")
    assert cfg["acp_permission_mode"] == "ask"
    assert cfg["acp_session_mode"] == ("plan" if mode == "plan" else "default")
    assert private_tool_allowed(cfg, "octop_bot_progress")
    for name in ("ls", "grep", "glob", "read_file", "write_file", "execute", "send_file_to_user"):
        assert not private_tool_allowed(cfg, name)
    assert not smart_approval.consume(tid)


async def test_explicit_team_directory_remains_scoped(managed_chief, tmp_path):
    manager, row, tid, listed = managed_chief
    cfg = {"octop_bot_browser": True, DIR_KEY: str(tmp_path), HOST_KEY: row.agent_id}
    req = handoffs.prepare_turn(manager, row, tid, "host", "查看此目录", configurable=cfg)
    await attach_managed_turn(manager, row.agent_id, req)
    cfg = req["configurable"]
    assert "octop-team-workspace" in cfg["acp_mcp_servers"]
    assert private_tool_allowed(cfg, "grep")
    assert not listed
    smart_approval.consume(tid)


async def test_switching_private_scope_closes_warm_runner(managed_chief, monkeypatch, tmp_path):
    manager, row, tid, _ = managed_chief
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    runner = ACPRunnerConfig(
        command="agy", enabled=True, args=["acp", "--gemini-dir", str(tmp_path / "antigravity")]
    )
    service = ACPService(config=ACPConfig(runners={"antigravity": runner}))
    seen = []
    closed = []
    previous = SimpleNamespace(
        client=SimpleNamespace(_octop_guarded=True, pending_permission=None),
        prompt_task=None,
    )

    async def previous_session(*args):
        return previous

    async def close(**kwargs):
        closed.append(kwargs)

    def capture(client, command, *args, **kwargs):
        assert command == "agy"
        assert ("--sandbox" in args) == (len(seen) < 2)
        seen.append(Path(kwargs["cwd"]))
        raise RuntimeError("captured before launching a process")

    monkeypatch.setattr(service, "get_session", previous_session)
    monkeypatch.setattr(service, "close_thread_session", close)
    monkeypatch.setattr("acp.spawn_agent_process", capture)
    source = tmp_path / "private"
    for index, cfg in enumerate([{}, {}, {DIR_KEY: str(source), HOST_KEY: row.agent_id}]):
        cfg["octop_bot_browser"] = True
        req = handoffs.prepare_turn(manager, row, tid, str(index), QUESTION, configurable=cfg)
        await attach_managed_turn(manager, row.agent_id, req)
        with bind_chief_turn(row.agent_id, tid, req), pytest.raises(RuntimeError, match="captured"):
            await service.run_turn(
                thread_id=tid,
                runner="antigravity",
                cwd=str(source),
                prompt_blocks=[],
                on_message=None,
            )
        previous.client._octop_text_only = True

    assert seen[0] == seen[1] and seen[0].is_dir()
    assert seen[0].is_relative_to(tmp_path.resolve()) and seen[0] != source
    assert seen[2] == source
    assert len(closed) == 2


async def test_native_private_chief_filters_and_rejects_forced_grep(chief):
    from deepagents import create_deep_agent
    from langchain_core.messages import AIMessage, ToolMessage
    from octop_harness.request import ChatRequest

    from octop.infra.agents.private_context import PrivateHandoffGuard

    _, server, _, manager, row, middleware = chief
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    guard = next(
        m
        for m in manager._build_harness_config(row).middleware
        if isinstance(m, PrivateHandoffGuard)
    )

    class Forced(handoffs.ToolModel):
        def bind_tools(self, tools, **kwargs):
            names = {t.name if hasattr(t, "name") else t.get("name") for t in tools}
            assert not names.intersection({"ls", "read_file", "glob", "grep", "execute"})
            return super().bind_tools(tools, **kwargs)

    call = {"name": "grep", "id": "forced", "args": {"pattern": "progress"}}
    model = Forced(responses=[AIMessage(content="", tool_calls=[call]), AIMessage(content="OK")])
    graph = create_deep_agent(model=model, middleware=[guard, middleware])
    req = handoffs.prepare_turn(manager, row, tid, "question", QUESTION)
    chat = ChatRequest.coerce(req)
    result = await graph.ainvoke({"messages": chat.normalize_messages()}, chat.to_runnable_config())
    [response] = [m for m in result["messages"] if isinstance(m, ToolMessage)]
    assert response.status == "error" and response.tool_call_id == "forced"
    assert not manager.personal_tasks.personal_progress(row.user_id, tid)


async def test_upload_does_not_grant_shared_roots(managed_chief):
    from octop.infra.gateway.process.harness_request import stamp_dashboard_tools

    manager, row, tid, listed = managed_chief
    request = {"thread_id": tid, "configurable": {"octop_bot_browser": True}}
    msg = SimpleNamespace(allowed_tools=None, metadata={"octop_bot_browser": True})
    stamp_dashboard_tools(request, msg, has_attachments=True)
    req = handoffs.prepare_turn(
        manager, row, tid, "file", "看附件", configurable=request["configurable"]
    )
    await attach_managed_turn(manager, row.agent_id, req)
    cfg = req["configurable"]
    assert not listed
    assert "octop-team-workspace" not in cfg["acp_mcp_servers"]
    assert private_tool_allowed(cfg, "read_file")
    data = handoffs.context_data(req)
    assert data["can_dispatch"] is False
    assert data["dispatch_block_reason"] == "attachment"
    assert "personal_request" not in cfg
    for name in ("delegate", "propose_dispatch", "tell_task", "reply_task"):
        assert not private_tool_allowed(cfg, "octop_bot_" + name)
    smart_approval.consume(tid)


@pytest.mark.parametrize("runner", ["antigravity", "codex"])
async def test_scoped_chief_yolo(managed_chief, tmp_path, runner, monkeypatch):
    import asyncio

    from acp.schema import PermissionOption, ToolCallStart, ToolCallUpdate
    from octop_harness.acp.client import ACPHostedClient

    manager, row, tid, _ = managed_chief
    monkeypatch.setattr(manager, "effective_managed_runner", lambda _: runner)
    client = ACPHostedClient(runner_name=runner, runner_config=ACPRunnerConfig(), cwd=str(tmp_path))
    service = ACPService(config=ACPConfig())
    session = SimpleNamespace(
        thread_id=tid,
        acp_session_id="s",
        client=client,
        runner=runner,
        available_modes=(),
        current_mode_id=None,
        default_mode_id=None,
    )
    client._octop_text_only = True
    tool = "octop_bot_progress"
    raw = (
        {"ServerName": "octop-agents", "ToolName": tool, "Arguments": {}}
        if runner == "antigravity"
        else {"server": "octop-agents", "tool": tool, "arguments": {}}
    )
    opts = [PermissionOption(option_id="once", kind="allow_once", name="once")]

    async def approval(cid, sid="s", update=None):
        return await asyncio.wait_for(
            client.request_permission(
                opts,
                sid,
                ToolCallUpdate(tool_call_id=cid, raw_input=update),
                is_mcp_tool_approval=True if runner == "codex" else None,
            ),
            0.5,
        )

    for mode in ["yolo", "ask", "plan"]:
        req = handoffs.prepare_turn(manager, row, tid, mode, QUESTION)
        req["configurable"]["acp_permission_mode"] = "ask" if mode == "ask" else "yolo"
        if mode == "plan":
            req["conversation_mode"] = "plan"
        await attach_managed_turn(manager, row.agent_id, req)
        assert req["configurable"]["acp_permission_mode"] == "ask"
        with bind_chief_turn(row.agent_id, tid, req, manager=manager):
            await service._apply_permission_mode(session, "ask")

            async def needs_confirmation(message, last):
                if message["type"] != "permission_request":
                    return
                raise RuntimeError("asked")

            client.start_prompt(needs_confirmation)

            async def start(cid, data):
                await client.session_update(
                    "s",
                    ToolCallStart(
                        session_update="tool_call",
                        tool_call_id=cid,
                        title="MCP Tool " + tool,
                        kind="execute",
                        raw_input=data,
                    ),
                )

            await start("ok", raw)
            if mode == "yolo":
                assert (await approval("ok")).outcome.option_id == "once"
            assert client.permission_mode == "ask"
            for cid, data, sid, update in [
                ("ok", None, "s", None),
                ("shell", {"CommandLine": "ls"}, "s", None),
                (
                    "disabled",
                    {**raw, ("ToolName" if runner == "antigravity" else "tool"): "execute"},
                    "s",
                    None,
                ),
                ("wrong", raw, "another", None),
                ("changed", raw, "s", {"CommandLine": "ls"}),
                (
                    "foreign",
                    {**raw, ("ServerName" if runner == "antigravity" else "server"): "other"},
                    "s",
                    None,
                ),
            ]:
                if data:
                    await start(cid, data)
                with pytest.raises(RuntimeError, match="asked"):
                    await approval(cid, sid, update)
            await start("expired", raw)
        with pytest.raises(RuntimeError, match="asked"):
            await approval("expired")
