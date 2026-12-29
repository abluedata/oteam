"""Workspace confirmation with a direct expert or a coordinating assistant."""

import pytest
from deepagents import create_deep_agent
from langchain_core.messages import AIMessage, ToolMessage
from octop_harness.request import ChatRequest

from octop.infra.agents.middleware.bot_workspace import BotWorkspaceTools
from octop.infra.agents.middleware.team_file_target import TeamFileTargetMiddleware
from octop.infra.workspaces.assignment_copy import FILE_TOOLS, current_target
from octop.infra.workspaces.delegation import authorized_workspaces
from tests.integration import test_chief_handoffs as handoffs
from tests.support.auth import create_agent

direct_ping = handoffs.direct_ping


@pytest.mark.parametrize(("standing", "via_chief"), [(True, True), (False, True), (False, False)])
async def test_single_workspace_handoff_under_direct_engine(
    app_client, tmp_path, monkeypatch, direct_ping, standing, via_chief
):
    from octop_harness.middleware.filesystem_guard import FilesystemGuardMiddleware

    from tests.support.auth import auth_header, bootstrap_admin, seed_openai_provider

    client, server, home = app_client
    await bootstrap_admin(client, home)
    auth = await auth_header(client)
    await seed_openai_provider(client, auth)
    manager = server.app_runtime.agent_registry
    chief_id = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    agent = await create_agent(client, auth, name="工程专家")
    row = manager.get_row(chief_id if via_chief else agent)
    middleware = next(
        m for m in manager._build_harness_config(row).middleware if isinstance(m, BotWorkspaceTools)
    )
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "start.md").write_text("assignment input")
    path = {"name": "example", "location": str(root)}
    wid = (await client.post("/api/workspaces", headers=auth, json=path)).json()["id"]
    url = f"/api/workspaces/{wid}/delegation"
    if standing:
        assert (await client.put(url, headers=auth, json={"enabled": True})).status_code == 200
    response = await client.post(f"/api/agents/{row.agent_id}/threads", headers=auth)
    response.raise_for_status()
    tid = response.json()["thread_id"]
    direct = manager.get_agent(agent)
    text = (
        "请安排工程专家" if via_chief else "请你"
    ) + "在 example 中实现新功能，完成开发和单元测试。"
    calls = []

    async def stream(self, request):
        target = current_target()
        assert target and target.thread_id == request.thread_id and target.copy.work.is_dir()
        assert self is direct and not self.config.managed_runner
        assert request.model == "openai/gpt-4o"
        assert set(request.allowed_tools) == FILE_TOOLS
        assert request.agent_id == agent and text in str(request.messages)
        calls.append(request.thread_id)
        model = handoffs.FileModel(
            responses=[
                AIMessage(
                    content="",
                    tool_calls=[
                        {"name": "read_file", "args": {"file_path": "start.md"}, "id": "read"},
                        {
                            "name": "write_file",
                            "args": {"file_path": "done.md", "content": "done"},
                            "id": "write",
                        },
                    ],
                ),
                AIMessage(content="Done"),
            ]
        )
        graph = create_deep_agent(
            model=model,
            middleware=[
                FilesystemGuardMiddleware(workspace_dir=str(tmp_path / "expert-home")),
                TeamFileTargetMiddleware(agent_id=agent, lookup=manager.get_agent),
            ],
        )
        chat = ChatRequest.coerce(request)
        result = await graph.ainvoke(
            {"messages": chat.normalize_messages()}, chat.to_runnable_config()
        )
        assert any(
            "assignment input" in m.content
            for m in result["messages"]
            if isinstance(m, ToolMessage)
        )
        assert (target.copy.work / "done.md").read_text() == "done"
        assert not (root / "done.md").exists()
        yield {"type": "token", "node": "agent", "content": "Done"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="Done")]}}

    monkeypatch.setattr(type(direct), "stream", stream)
    request = handoffs.prepare_turn(manager, row, tid, "one", text)
    if via_chief:
        [card] = await handoffs.invoke(
            middleware,
            request,
            "octop_bot_propose_dispatch",
            title="工程需求",
            summary="实现功能和单元测试",
            assistant=agent,
            workspaces=[{"path_or_id": "example", "mode": "write"}],
        )
    else:
        [card] = await handoffs.invoke(
            middleware,
            request,
            "octop_bot_delegate",
            assistant=agent,
            workspaces=[{"workspace": "example", "mode": "write"}],
        )
    assert card.get("type") == "dispatch_proposal", card
    assert bool(card["workspaces"][0].get("task_access")) is not standing
    assert not manager.personal_tasks.personal_progress(row.user_id, tid)
    confirmed = await client.post(
        "/api/organization/chat-coordination/confirm",
        headers=auth,
        json={
            "source_id": tid,
            "proposal_id": card["proposal_id"],
            "version": card["version"],
            "workspace_modes": {wid: "write"},
            "task_workspace_ids": [] if standing else [wid],
        },
    )
    assert confirmed.status_code == 200, confirmed.text
    tasks = manager.personal_tasks
    [item] = tasks.personal_progress(row.user_id, tid)
    org = tasks.runs.org
    snap = await org.drain(org.principal(row.user_id), item.run_id)
    assert snap.status == "completed", snap.steps
    [item] = tasks.personal_progress(row.user_id, tid)
    [step] = item.execution_steps
    assert step.agent == agent and step.runner == "direct" and calls == [step.session_id]
    assert (root / "done.md").read_text() == "done"
    assert manager.get_agent(agent) is direct
    assert bool(authorized_workspaces(server.services.db, row.user_id)) is standing
