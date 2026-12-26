"""Private language turns through the chat socket, graph, dispatcher and history."""

import asyncio
import json
from unittest.mock import AsyncMock
from urllib.parse import urlsplit

import pytest
from deepagents import create_deep_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, ToolMessage
from octop_harness.request import ChatRequest

from octop.infra.agents.middleware.bot_workspace import BotWorkspaceTools
from octop.infra.agents.middleware.team_file_target import TeamFileTargetMiddleware
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from octop.infra.organization import execution
from octop.infra.workspaces.assignment_copy import FILE_TOOLS, current_target
from tests.support.auth import create_agent
from tests.support.http import chat_ws_path, ws_connect

REQUEST = "两张餐券，每人限领一张，三人同时抢。找两位专家一起把关，分工你定，最后汇总。"
REPORT = "结论：每人限领一张。三人并发领取应有两人成功，无超发。"


class ToolModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        names = {t.name if hasattr(t, "name") else t.get("name") for t in tools}
        assert {"octop_bot_delegate", "octop_bot_progress"} <= names
        assert not any("publish" in name for name in names)
        return self


async def invoke(middleware, request, name, count=1, **kwargs):
    calls = [{"name": name, "id": f"call-{i}", "args": kwargs} for i in range(count)]
    model = ToolModel(responses=[AIMessage(content="", tool_calls=calls), AIMessage(content="OK")])
    agent = create_deep_agent(model=model, middleware=[middleware])
    chat = ChatRequest.coerce(request)
    result = await agent.ainvoke({"messages": chat.normalize_messages()}, chat.to_runnable_config())
    return [json.loads(m.content) for m in result["messages"] if isinstance(m, ToolMessage)]


@pytest.fixture
async def chief(env_with_provider, monkeypatch):
    client, server, auth = env_with_provider
    workspace = (await client.get("/api/octop-bot/workspace", headers=auth)).json()
    chief = workspace["chief_id"]
    manager = server.app_runtime.agent_registry
    row = manager.get_row(chief)
    cfg = manager._build_harness_config(row)
    middleware = next(m for m in cfg.middleware if isinstance(m, BotWorkspaceTools))
    monkeypatch.setattr(
        server.app_runtime.gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None
    )
    return client, server, auth, manager, row, middleware


async def test_real_private_turn_parallel_expert_threads_and_automatic_reply(chief, monkeypatch):
    client, server, auth, manager, row, middleware = chief
    chief_id = row.agent_id
    owner = row.user_id
    app = client._octop_app
    tasks = manager.personal_tasks
    assert tasks.runs is app.state.remote_runs
    pm = await create_agent(client, auth, name="需求专家")
    qa = await create_agent(client, auth, name="质量专家")
    calls, progress, deliveries, pushes, planning = [], [], [], [], []
    started = {pm: asyncio.Event(), qa: asyncio.Event()}
    release = asyncio.Event()
    inputs = {}
    current = {}

    async def plan(db, messages, **kwargs):
        data = json.loads(messages[1]["content"])
        planning.append(data)
        if "experts" in data:
            slots = {e["name"]: e["expert"] for e in data["experts"]}
            body = json.dumps(
                {
                    "tasks": [
                        {"role": "executor", "expert": slots["需求专家"], "task": "写规则"},
                        {"role": "checker", "expert": slots["质量专家"], "task": "写并发用例"},
                    ]
                }
            )
        else:
            assert data["previous"] == ["限领一张", "并发仅两人成功"]
            body = REPORT
        return LLMCallResult(body, False, "live")

    async def stream(request):
        agent = request["agent_id"]
        if agent == chief_id:
            current.update(request)
            calls.extend(await invoke(middleware, request, "octop_bot_delegate", 2))
            answer = "我来分工，完成后会在这里汇总。"
        else:
            assert agent in started and agent not in inputs
            inputs[agent] = request
            started[agent].set()
            await asyncio.wait_for(release.wait(), 10)
            answer = "限领一张" if agent == pm else "并发仅两人成功"
        yield {"type": "token", "node": "agent", "content": answer}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content=answer)]}}

    async def append(tid, messages):
        deliveries.append((tid, messages[0]))
        return messages

    async def pushed(uid, payload):
        if payload["type"] == "dashboard_push":
            pushes.append((uid, payload))

    monkeypatch.setattr(execution, "call_llm_chat_async", plan)
    for aid in (chief_id, pm, qa):
        agent = manager.get_agent(aid)
        monkeypatch.setattr(agent, "stream", stream)
        monkeypatch.setattr(agent, "aappend_messages", append, raising=False)
    gateway = server.app_runtime.gateway
    monkeypatch.setattr(gateway.ws_hub, "push_to_user", pushed)
    async with ws_connect(app, chat_ws_path(chief_id, auth)) as ws:
        await ws.send_json(
            {
                "type": "user_turn",
                "text": REQUEST,
                "bot_browser": True,
                "messages": [{"role": "user", "id": "one-turn", "content": REQUEST}],
            }
        )
        frames = await ws.drain_turn()
    assert len(calls) == 2 and all(c["accepted"] for c in calls), frames
    tid = current["thread_id"]
    items = tasks.list_for_source(owner, "chat_thread", tid).items
    assert len(items) == 1 and items[0].personal_chat and items[0].title == REQUEST
    org = tasks.runs.org
    try:
        await asyncio.wait_for(asyncio.gather(*(e.wait() for e in started.values())), 5)
        progress.extend(await invoke(middleware, current, "octop_bot_progress"))
        assert not deliveries and len(planning) == 1
        assert {
            s["name"] for s in progress[0]["assignments"][0]["steps"] if s["status"] == "running"
        } == {
            "需求专家",
            "质量专家",
        }
        other = gateway.thread_registry.create_thread(
            agent_id=chief_id,
            user_id=owner,
            channel_type="dashboard",
            session_key=current["configurable"]["session_key"],
        )
        assert not tasks.personal_progress(owner, other)
    finally:
        release.set()
        snap = await org.drain(org.principal(owner), items[0].run_id)
    assert snap.status == "completed"
    assert len(planning) == 2 and len(deliveries) == len(pushes) == 1
    assert deliveries[0][0] == tid and deliveries[0][1].content == REPORT
    assert pushes[0][0] == owner and pushes[0][1]["thread_id"] == tid
    assert pushes[0][1]["text"] == REPORT
    assert pushes[0][1]["message_id"] == deliveries[0][1].id
    assert len({tid, inputs[pm]["thread_id"], inputs[qa]["thread_id"]}) == 3
    steps = tasks.personal_progress(owner, tid)[0].execution_steps
    for aid, task, answer in [(pm, "写规则", "限领一张"), (qa, "写并发用例", "并发仅两人成功")]:
        req = inputs[aid]
        assert req["allowed_tools"] == [] and req["skills"] == [] and not req.get("mcp_servers")
        assert "personal_request" not in req["configurable"]
        step = next(s for s in steps if s.agent == aid)
        assert step.session_id == req["thread_id"] and step.assignment == task
        assert step.model == req["model"] == "openai/gpt-4o"
        url = f"/api/agents/{aid}/threads/{step.session_id}/history"
        history = await client.get(url, headers=auth)
        assert history.status_code == 200 and task in history.text and answer in history.text
    for target, expected in [(tid, 1), (other, 0)]:
        history = await client.get(f"/api/agents/{chief_id}/threads/{target}/history", headers=auth)
        assert history.status_code == 200 and history.text.count(REPORT) == expected
        if expected:
            assert history.json()["messages"][-1]["id"].startswith("handoff:")


async def test_delegation_needs_real_experts_and_cannot_publish(chief):
    client, server, auth, manager, row, middleware = chief
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    for text, reason in [
        (REQUEST, "expert_unavailable"),
        ("请勿派发任务，比较 A/B", "not_a_personal_request"),
        ("请不要安排任何助手，比较 A/B", "not_a_personal_request"),
        ("请安排「功能规划专家」整理清单", "expert_unavailable"),
        ("任务进度页的状态是什么意思？", "not_a_personal_request"),
        ("只回答，不派发任务：任务进度页应展示什么？", "not_a_personal_request"),
        ("请安排功能规划助手比较 A/B", "expert_unavailable"),
        ("把刚才那个继续做", "clarification_required"),
        ("帮我发布任务：组织大家开会", "not_a_personal_request"),
        ("不要派活，只说一下怎么用", "not_a_personal_request"),
    ]:
        request = {
            "thread_id": tid,
            "agent_id": row.agent_id,
            "user": str(row.user_id),
            "messages": [{"role": "user", "content": text}],
            "configurable": {
                "octop_bot_browser": True,
                "personal_request": {"text": text, "message_id": "test"},
            },
        }
        assert await invoke(middleware, request, "octop_bot_delegate") == [
            {"accepted": False, "reason": reason}
        ]
    for raw, reason in [
        ("仅输出文本，禁止写文件。比较 A。汇总 B。", "readonly_requires_intact_text"),
        ("背景说明：保留三十天。比较 A。汇总 B。", "requires_intact_text"),
    ]:
        request["configurable"]["personal_request"]["text"] = raw
        request["messages"][0]["content"] = raw
        reply = await invoke(
            middleware, request, "octop_bot_delegate", assignments=["比较 A", "汇总 B"]
        )
        assert reply == [{"accepted": False, "reason": reason}]
    assert manager.personal_tasks.runs.org.goals.list_for(row.user_id) == []


async def test_external_chief_tools_are_bound_to_owner_and_current_turn(chief, monkeypatch):
    from octop.infra.agents.acp.chief_mcp import bind_chief_turn
    from octop.infra.agents.acp.turn import attach_managed_turn

    client, server, _, manager, row, _ = chief
    aid, uid = row.agent_id, row.user_id
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=aid, user_id=uid, channel_type="dashboard", session_key="local"
    )
    monkeypatch.setattr(
        manager, "effective_managed_runner", lambda r: "codex" if r and r.agent_id == aid else None
    )
    monkeypatch.setattr(manager._harness_manager.team, "list_peers", lambda *a, **k: [])

    async def prepare(**overrides):
        request = {
            "agent_id": aid,
            "user": str(uid),
            "thread_id": tid,
            "configurable": {
                "locale": "zh",
                "octop_bot_browser": True,
                "personal_request": {"text": "发布任务", "message_id": "sample"},
            },
            **overrides,
        }
        req = manager._prepare_stream_request(aid, request)
        await attach_managed_turn(manager, aid, req)
        return req, req["configurable"]["acp_mcp_servers"].get("octop-agents")

    for denied in (
        {"user": str(uid + 1)},
        {"thread_id": "other"},
        {"source": "octop_bot_group/octop-bot"},
        {"configurable": {}},
        {"allowed_tools": []},
    ):
        assert (await prepare(**denied))[1] is None
    req, spec = await prepare()
    assert "octop_bot_create" in req["configurable"]["acp_prompt_note"]
    assert "octop_bot_delegate" in req["configurable"]["acp_prompt_note"]
    url = urlsplit(spec["url"])

    async def rpc(tool=None, **args):
        response = await client.post(
            f"{url.path}?{url.query}",
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call" if tool else "tools/list",
                "params": {"name": tool, "arguments": args} if tool else {},
            },
        )
        assert response.status_code == 200
        return response.json()["result"]

    assert not (await rpc())["tools"]
    with bind_chief_turn(aid, tid, req) as observe:
        names = {card["name"] for card in (await rpc())["tools"]}
        assert names == {
            "octop_bot_create",
            "octop_bot_create_group",
            "octop_bot_roster",
            "octop_bot_delegate",
            "octop_bot_propose_dispatch",
            "octop_bot_progress",
        }
        assert (await rpc("octop_bot_delete", resource_id=aid))["isError"]
        observe({"type": "hitl_required"})
    assert not (await rpc())["tools"]
    with bind_chief_turn(aid, tid):
        ids = []
        for name in ("开发专家", "代码检查专家"):
            reply = await rpc("octop_bot_create", name=name, instructions=f"你是{name}")
            assert not reply.get("isError"), reply
            new = manager.get_row(reply["content"][0]["text"])
            assert new.name == name and new.user_id == uid
            ids.append(new.agent_id)
        group = await rpc("octop_bot_create_group", name="研发", admin_id=ids[0], member_ids=ids)
        assert not group.get("isError"), group
        roster = json.loads((await rpc("octop_bot_roster"))["content"][0]["text"])
        assert set(ids) <= {bot["agent_id"] for bot in roster["bots"]}
        assert roster["groups"][0]["name"] == "研发"
        reply = await rpc("octop_bot_delegate", user=999, personal_request={"text": REQUEST})
        assert "not_a_personal_request" in reply["content"][0]["text"]
        assert not manager.personal_tasks.runs.org.goals.list_for(uid)
    assert (await rpc("octop_bot_create", name="Late", instructions="late"))["isError"]

    req, spec = await prepare()
    url = urlsplit(spec["url"])
    req["configurable"]["personal_request"]["text"] = "请安排「功能规划专家」整理清单"

    tasks = manager.personal_tasks
    coordinate = AsyncMock(wraps=tasks.coordinate)
    monkeypatch.setattr(tasks, "coordinate", coordinate)
    with bind_chief_turn(aid, tid, req):
        replies = await asyncio.gather(
            rpc("octop_bot_delegate"), rpc("octop_bot_delegate", agent_id=ids[0])
        )
        for reply in replies:
            result = json.loads(reply["content"][0]["text"])
            assert result["reason"] == "expert_unavailable"
            assert result["retryable"] is False and result["message"]
        assert coordinate.await_count == 1
        assert (await rpc("octop_bot_progress"))["content"]
    req, spec = await prepare()
    url = urlsplit(spec["url"])
    with bind_chief_turn(aid, tid, req):
        assert "not_a_personal_request" in (await rpc("octop_bot_delegate"))["content"][0]["text"]


async def test_missing_expert_stops_managed_turn_before_model(chief, monkeypatch):
    client, server, auth, manager, row, _ = chief
    aid = row.agent_id
    await create_agent(client, auth, name="产品研发助手")
    monkeypatch.setattr(
        manager,
        "effective_managed_runner",
        lambda r: "antigravity" if r and r.agent_id == aid else None,
    )
    monkeypatch.setattr(manager._harness_manager.team, "list_peers", lambda *a, **k: [])
    saved = []

    async def append(tid, messages):
        saved.extend(messages)
        return messages

    agent = manager.get_agent(aid)
    monkeypatch.setattr(agent, "aappend_messages", append, raising=False)
    text = "请安排「功能规划专家」比较 A/B，只返回文字。A v1：管理员。B v2：全员。"
    tid = (await client.post(f"/api/agents/{aid}/threads", headers=auth)).json()["thread_id"]
    async with ws_connect(client._octop_app, chat_ws_path(aid, auth)) as ws:
        await ws.send_json(
            {
                "type": "user_turn",
                "thread_id": tid,
                "text": text,
                "bot_browser": True,
                "messages": [{"role": "user", "content": text, "id": "missing-one"}],
            }
        )
        frames = await ws.drain_turn()
    assert agent.last_request is None, frames
    assert len(saved) == 2 and saved[0].content == text
    assert any(f.get("content") == saved[1].content for f in frames), frames
    assert "专家" in saved[1].content or "expert" in saved[1].content
    history = (await client.get(f"/api/agents/{aid}/threads/{tid}/history", headers=auth)).json()
    assert [m["content"] for m in history["messages"]] == [
        [{"type": "text", "text": value}] for value in (text, saved[1].content)
    ]
    assert not manager.personal_tasks.personal_progress(row.user_id, tid)


@pytest.fixture
def direct_ping(monkeypatch):
    async def ping(row, *, model_id):
        assert row.name == "openai" and model_id == "gpt-4o"
        return {"ok": True}

    monkeypatch.setattr("octop.infra.agents.providers.probe.probe_provider_row", ping)


class FileModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


@pytest.mark.parametrize("failure", ["", "workspace_revoked", "workspace_write_failed"])
async def test_multi_job_grant_crosses_chats_but_copies_and_receipts_do_not(
    chief, tmp_path, monkeypatch, failure, direct_ping
):
    client, server, auth, manager, row, middleware = chief
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "shared.md").write_bytes(b"before")
    registered = await client.post(
        "/api/workspaces", headers=auth, json={"name": "example", "location": str(root)}
    )
    assert registered.status_code == 200, registered.text
    wid = registered.json()["id"]
    url = f"/api/workspaces/{wid}/delegation"
    owner = row.user_id
    pm = await create_agent(client, auth, name="Writer")
    qa = await create_agent(client, auth, name="Checker")
    tasks = manager.personal_tasks
    org = tasks.runs.org
    gateway = server.app_runtime.gateway
    parts = ["write Alpha", "write Beta"]
    started, deliveries, receipts = {}, [], []
    ready = asyncio.Event()
    interrupted = set()
    monkeypatch.setattr(
        gateway.processor, "cancel_agent_stream", lambda aid, tid: interrupted.add(tid)
    )
    release = {part: asyncio.Event() for part in parts}

    async def plan(db, messages, **kwargs):
        data = json.loads(messages[1]["content"])
        assert data["workspace"] == "example"
        if "experts" in data:
            slots = {e["name"]: e["expert"] for e in data["experts"]}
            body = json.dumps(
                {
                    "tasks": [
                        {"role": "executor", "expert": slots["Writer"], "task": "update shared.md"},
                        {"role": "checker", "expert": slots["Checker"], "task": "write checks"},
                    ]
                }
            )
        else:
            body = "Report " + data["goal"]
        return LLMCallResult(body, False, "live")

    async def stream(request):
        agent = request["agent_id"]
        target = current_target()
        assert target and target.thread_id == request["thread_id"]
        assert set(request["allowed_tools"]) == FILE_TOOLS
        job = next(part for part in parts if part in str(request["messages"]))
        started[job, agent] = target
        if len(started) == 4:
            ready.set()
        await asyncio.wait_for(release[job].wait(), 15)
        if agent == pm:
            name = "edit_file"
            args = {"file_path": "shared.md", "old_string": "before", "new_string": job}
            if failure == "workspace_write_failed":
                args["old_string"] = "never present"
        else:
            name = "write_file"
            args = {"file_path": f"{job}.md", "content": "checked"}
        model = FileModel(
            responses=[
                AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": "write"}]),
                AIMessage(content="Done"),
            ]
        )
        graph = create_deep_agent(
            model=model,
            middleware=[TeamFileTargetMiddleware(agent_id=agent, lookup=manager.get_agent)],
        )
        chat = ChatRequest.coerce(request)
        result = await graph.ainvoke(
            {"messages": chat.normalize_messages()}, chat.to_runnable_config()
        )
        receipts.extend(m.content for m in result["messages"] if isinstance(m, ToolMessage))
        yield {"type": "token", "node": "agent", "content": "Done"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="Done")]}}

    async def append(tid, messages):
        deliveries.append((tid, messages[0].content))
        return messages

    def chat():
        tid = gateway.thread_registry.create_thread(
            agent_id=row.agent_id, user_id=owner, channel_type="dashboard", session_key="local"
        )
        text = "In example, send back separate reports. " + ". ".join(parts)
        return {
            "thread_id": tid,
            "agent_id": row.agent_id,
            "user": str(owner),
            "messages": [{"role": "user", "content": text}],
            "configurable": {
                "octop_bot_browser": True,
                "personal_request": {"text": text, "message_id": "jobs"},
            },
        }

    async def dispatch(request):
        return (
            await invoke(
                middleware, request, "octop_bot_delegate", assignments=parts, workspace="example"
            )
        )[0]

    monkeypatch.setattr(execution, "call_llm_chat_async", plan)
    monkeypatch.setattr(manager.get_agent(row.agent_id), "aappend_messages", append, raising=False)
    for agent in (qa, pm):
        monkeypatch.setattr(manager.get_agent(agent), "stream", stream)
    first = chat()
    assert (await dispatch(first))["reason"] == "workspace_not_authorized"
    assert (await client.put(url, headers=auth, json={"enabled": True})).json() == {"enabled": True}
    listing = await client.get("/api/workspaces", headers=auth)
    assert [i["id"] for i in listing.json()["items"] if i["delegated"]] == [wid]
    request = chat()
    tid = request["thread_id"]
    assert (await dispatch(request))["count"] == 2
    items = tasks.personal_progress(owner, tid)
    assert len(items) == 2 and not tasks.personal_progress(owner, first["thread_id"])
    try:
        await asyncio.wait_for(ready.wait(), 8)
        assert len({t.thread_id for t in started.values()}) == 4
        assert len({t.copy.work for t in started.values()}) == 2
        assert (root / "shared.md").read_bytes() == b"before"
        if failure == "workspace_revoked":
            assert (await client.put(url, headers=auth, json={"enabled": False})).json() == {
                "enabled": False
            }
            assert interrupted == {t.thread_id for t in started.values()}
        for part in parts:
            release[part].set()
            item = next(i for i in items if i.title == part)
            snap = await org.drain(org.principal(owner), item.run_id)
            assert snap.status == ("failed" if failure else "completed"), (snap.steps, receipts)
    finally:
        for event in release.values():
            event.set()
    if failure:
        assert (root / "shared.md").read_bytes() == b"before"
        assert len(list(root.iterdir())) == 1
        assert len(deliveries) == 2 and all("Report" not in msg for _, msg in deliveries)
        assert all(
            s.error == failure
            for item in tasks.personal_progress(owner, tid)
            for s in item.execution_steps
            if s.status == "failed"
        )
        return
    assert (root / "shared.md").read_text() == parts[0], receipts
    assert all((root / f"{p}.md").read_text() == "checked" for p in parts)
    assert len(deliveries) == 2 and {chat_id for chat_id, _ in deliveries} == {tid}
    conflict = started[parts[1], pm].copy
    assert (conflict.work / "shared.md").read_text() == parts[1]
    assert conflict.directory.name in deliveries[1][1]
    assert not started[parts[0], pm].copy.work.exists()
    progress = (await invoke(middleware, request, "octop_bot_progress"))[0]["assignments"]
    assert {p["title"] for p in progress} == set(parts)
    assert all(p["status"] == "completed" and p["workspace"] == "example" for p in progress)
    assert any(conflict.directory.name in p["result"] for p in progress)
    assert {p["title"]: p["conflicts"] for p in progress} == {parts[0]: [], parts[1]: ["shared.md"]}
    assert (await client.put(url, headers=auth, json={"enabled": False})).json() == {
        "enabled": False
    }
    assert (await dispatch(chat()))["reason"] == "workspace_not_authorized"


async def test_single_workspace_handoff_under_direct_engine(
    app_client, tmp_path, monkeypatch, direct_ping
):
    from octop_harness.middleware.filesystem_guard import FilesystemGuardMiddleware

    from tests.support.auth import auth_header, bootstrap_admin, seed_openai_provider

    client, server, home = app_client
    await bootstrap_admin(client, home)
    auth = await auth_header(client)
    await seed_openai_provider(client, auth)
    manager = server.app_runtime.agent_registry
    chief_id = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    row = manager.get_row(chief_id)
    cfg = manager._build_harness_config(row)
    middleware = next(m for m in cfg.middleware if isinstance(m, BotWorkspaceTools))
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "start.md").write_text("assignment input")
    registered = await client.post(
        "/api/workspaces", headers=auth, json={"name": "example", "location": str(root)}
    )
    wid = registered.json()["id"]
    grant = await client.put(
        f"/api/workspaces/{wid}/delegation", headers=auth, json={"enabled": True}
    )
    assert grant.status_code == 200
    agent = await create_agent(client, auth, name="工程专家")
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    direct = manager.get_agent(agent)
    text = "安排一位工程专家，在 example 中实现新功能，完成开发和单元测试。"
    calls = []

    async def stream(self, request):
        target = current_target()
        assert target and target.thread_id == request.thread_id and target.copy.work.is_dir()
        assert self is direct and not self.config.managed_runner
        assert request.model == "openai/gpt-4o"
        assert set(request.allowed_tools) == FILE_TOOLS
        assert request.agent_id == agent and text in str(request.messages)
        calls.append(request.thread_id)
        model = FileModel(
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
    request = {
        "thread_id": tid,
        "agent_id": row.agent_id,
        "user": str(row.user_id),
        "messages": [{"role": "user", "content": text}],
        "configurable": {
            "octop_bot_browser": True,
            "personal_request": {"text": text, "message_id": "one"},
        },
    }
    [result] = await invoke(
        middleware,
        request,
        "octop_bot_delegate",
        workspace="example",
        assignments=["实现新功能", "完成开发和单元测试"],
    )
    assert result["accepted"], result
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


@pytest.mark.parametrize(
    ("fault", "generic"),
    [("append_failed", False), ("push_failed", False), ("delivered", False), ("delivered", True)],
)
async def test_execution_and_origin_receipt_are_independent(chief, monkeypatch, fault, generic):
    client, server, auth, manager, row, middleware = chief
    gateway = server.app_runtime.gateway
    pm = await create_agent(client, auth, name="产品研发助手")
    tid = gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    text = "请安排「产品研发助手」整理清单，只返回文字。"
    if generic:
        server.services.agent_repo.update_config(pm, description="需求版本对比和冲突分析")
        text = (
            "请安排对应助手分两段处理，第一段比较 A/B 的权限，第二段汇总保留天数。"
            "只读，禁止写文件，仅返回文字。A v1：仅管理员导出，保留7天。"
            "B v2：全员导出，保留30天，仍要求仅管理员导出。"
        )
    request = {
        "thread_id": tid,
        "agent_id": row.agent_id,
        "user": str(row.user_id),
        "messages": [{"role": "user", "content": text}],
        "configurable": {
            "octop_bot_browser": True,
            "personal_request": {"text": text, "message_id": "receipt"},
        },
    }
    appended = []

    async def stream(req):
        if generic:
            assert text in str(req["messages"])
            assert req["allowed_tools"] == [] and not req.get("mcp_servers")
        yield {"type": "token", "node": "agent", "content": "result"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="result")]}}

    async def append(thread, messages):
        if fault == "append_failed":
            raise RuntimeError("injected append failure")
        appended.append(thread)
        return messages

    async def push(*args, **kwargs):
        if fault == "push_failed":
            raise RuntimeError("injected notification failure")

    monkeypatch.setattr(manager.get_agent(pm), "stream", stream)
    monkeypatch.setattr(manager.get_agent(row.agent_id), "aappend_messages", append, raising=False)
    monkeypatch.setattr(gateway, "notify_dashboard_push", push)
    (reply,) = await invoke(middleware, request, "octop_bot_delegate")
    assert reply["accepted"]
    assert reply["selections"][0]["reason"] == (
        "capability_match" if generic else "explicit_expert"
    )
    tasks = manager.personal_tasks
    (item,) = tasks.personal_progress(row.user_id, tid)
    org = tasks.runs.org
    await asyncio.wait_for(org.drain(org.principal(row.user_id), item.run_id), 8)
    (progress,) = await invoke(middleware, request, "octop_bot_progress")
    (result,) = progress["assignments"]
    assert result["status"] == "completed" and result["delivery_status"] == fault
    assert result["delivery_error"] == ("" if fault == "delivered" else fault)
    assert result["executors"] == ["产品研发助手"]
    assert appended == ([] if fault == "append_failed" else [tid])
