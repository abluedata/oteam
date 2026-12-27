"""Private language turns through the chat socket, graph, dispatcher and history."""

import asyncio
import hashlib
import json
from urllib.parse import urlsplit

import pytest
from deepagents import create_deep_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, ToolMessage
from octop_harness.request import ChatRequest

from octop.infra.agents.middleware.bot_workspace import BotWorkspaceTools
from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY
from octop.infra.agents.middleware.team_file_target import TeamFileTargetMiddleware
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from octop.infra.db.repos.thread_messages import ThreadMessageInput
from octop.infra.errors import OctopError
from octop.infra.organization import execution
from octop.infra.workspaces.assignment_copy import FILE_TOOLS, current_target
from tests.support.auth import create_agent
from tests.support.http import chat_ws_path, ws_connect

REQUEST = "两张餐券，每人限领一张，三人同时抢。找两位专家一起把关，分工你定，最后汇总。"
REPORT = "结论：每人限领一张。三人并发领取应有两人成功，无超发。"


class ToolModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        names = {t.name if hasattr(t, "name") else t.get("name") for t in tools}
        assert {
            "octop_bot_delegate",
            "octop_bot_progress",
            "octop_bot_tell_task",
            "octop_bot_reply_task",
            "octop_bot_propose_dispatch",
        } <= names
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
    server.services.settings_repo.set(
        f"octop_bot:auto_dispatch_models:{owner}", '["openai/gpt-4o"]'
    )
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
            calls.extend(
                await invoke(
                    middleware,
                    request,
                    "octop_bot_delegate",
                    2,
                    collaboration="team",
                    assistant_ids=[pm, qa],
                )
            )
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
                "model": "openai/gpt-4o",
                "bot_browser": True,
                "messages": [{"role": "user", "id": "one-turn", "content": REQUEST}],
            }
        )
        frames = await ws.drain_turn()
    assert len(calls) == 2 and all(c["accepted"] for c in calls), frames
    tid = current["thread_id"]
    turn = current["configurable"]["personal_request"]
    assert turn["message_id"] == current["messages"][-1].id == "one-turn"
    assert turn["model"] == "openai/gpt-4o"
    assert {pm, qa} <= set(turn["assistant_ids"])
    items = tasks.list_for_source(owner, "chat_thread", tid).items
    assert len(items) == 1 and items[0].personal_chat and items[0].title == REQUEST
    org = tasks.runs.org
    try:
        await asyncio.wait_for(asyncio.gather(*(e.wait() for e in started.values())), 5)
        progress.extend(await invoke(middleware, current, "octop_bot_progress"))
        assert not deliveries and len(planning) == 1
        addition = prepare_turn(manager, row, tid, "add", "补充要求")
        snapshot = addition["configurable"]["personal_request"]
        assert snapshot["tasks"] == {
            items[0].group_id: {
                "run_id": items[0].run_id,
                "generation": items[0].generation,
                "requirements_version": items[0].requirements_version,
            }
        }
        assert "append" in context_data(addition)["tasks"][0]["actions"]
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
        isolated = prepare_turn(manager, row, other, "different", "补充要求")
        assert not context_data(isolated)["tasks"]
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


def prepare_turn(manager, row, tid, mid, text, **overrides):
    return manager._prepare_stream_request(
        row.agent_id,
        {
            "thread_id": tid,
            "agent_id": row.agent_id,
            "user": str(row.user_id),
            "messages": [{"role": "user", "content": text, "id": mid}],
            "model": "openai/gpt-4o",
            "configurable": {
                "octop_bot_browser": True,
                "personal_request": {"text": text, "message_id": mid},
            },
            **overrides,
        },
    )


def context_data(request):
    return json.loads(request["configurable"][CONFIG_KEY].split("\n\n")[-1])


async def test_delegation_needs_real_experts_and_cannot_publish(chief):
    client, server, auth, manager, row, middleware = chief
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    expert = await create_agent(client, auth, name="文档专家")
    for index, (text, options, reason) in enumerate(
        [
            (
                REQUEST,
                {"collaboration": "team", "assistant_ids": [expert, "missing"]},
                "expert_unavailable",
            ),
            ("请安排「功能规划专家」整理清单", {"assistant": "功能规划专家"}, "expert_unavailable"),
            ("请安排功能规划助手比较 A/B", {"assistant": "功能规划助手"}, "expert_unavailable"),
            (
                "安排两位专家",
                {"collaboration": "team", "assistant_ids": [expert, expert]},
                "requires_distinct_experts",
            ),
            ("把刚才那个继续做", {}, "assistant_required"),
            (
                "请安排一位专家",
                {"assistant": expert, "collaboration": "team"},
                "requires_distinct_experts",
            ),
            ("帮我发布任务：组织大家开会", {}, "assistant_required"),
        ]
    ):
        request = prepare_turn(manager, row, tid, f"invalid-{index}", text)
        [reply] = await invoke(middleware, request, "octop_bot_delegate", **options)
        assert reply["accepted"] is False and reply["reason"] == reason
    for index, text in enumerate(
        [
            "请勿派发任务，比较 A/B",
            "请不要安排任何助手，比较 A/B",
            "任务进度页的状态是什么意思？",
            "只回答，不派发任务：任务进度页应展示什么？",
            "不要派活，只说一下怎么用",
            "安排文档专家整理清单",
        ]
    ):
        request = prepare_turn(manager, row, tid, f"ask-{index}", text, conversation_mode="ask")
        assert context_data(request)["can_dispatch"] is False
        [reply] = await invoke(middleware, request, "octop_bot_delegate", assistant=expert)
        assert reply == {"accepted": False, "reason": "dispatch_disabled"}
    for index, text in enumerate(
        [
            "仅输出文本，禁止写文件。比较 A。汇总 B。",
            "背景说明：保留三十天。比较 A。汇总 B。",
        ]
    ):
        request = prepare_turn(manager, row, tid, f"split-{index}", text)
        [reply] = await invoke(
            middleware,
            request,
            "octop_bot_delegate",
            assistant=expert,
            assignments=["比较 A", "汇总 B"],
        )
        assert reply["accepted"] is False and reply["reason"] == "requires_intact_text"
    assert manager.personal_tasks.runs.org.goals.list_for(row.user_id) == []


async def test_private_snapshot_freezes_only_prior_owned_text_and_scopes_recovery(
    chief, monkeypatch
):
    client, server, auth, manager, row, _ = chief
    uid = row.user_id
    registry = server.app_runtime.gateway.thread_registry
    tid, other = [
        registry.create_thread(
            agent_id=row.agent_id, user_id=uid, channel_type="dashboard", session_key="local"
        )
        for _ in range(2)
    ]
    expert = await create_agent(client, auth, name="文档专家")
    server.services.agent_repo.update_config(expert, description="只负责文档整理")
    disabled = await create_agent(client, auth, name="停用专家")
    server.services.agent_repo.set_enabled(disabled, False)
    repo = server.services.thread_message_repo

    def entry(mid, body, author=uid, role="human", **extra):
        kwargs = {"octop_author_user_id": author, **extra}
        data = json.dumps({"data": {"content": body, "additional_kwargs": kwargs}})
        return ThreadMessageInput(mid, role, data, 1)

    original = " 材料甲" + "内容" * 200 + "全文结尾 "
    entries = [
        entry("old", original),
        entry("attachment", "文件路径", octop_inbound_attachments=[{"path": "inbound/a"}]),
        entry("other", "其他用户内容", uid + 1),
        entry("reply", "助手回复", role="ai"),
        entry("recent", "材料乙"),
        entry("now", "请比较"),
        entry("future", "后续消息"),
    ]
    repo.replace_all(tid, entries)
    repo.replace_all(other, [entry("leak", "另一会话内容")])
    req = prepare_turn(manager, row, tid, "now", "请比较")
    turn = req["configurable"]["personal_request"]
    assert (turn["owner_id"], turn["chief_id"], turn["thread_id"]) == (uid, row.agent_id, tid)
    assert turn["refs"] == {
        "old": hashlib.sha256(original.encode()).hexdigest(),
        "recent": hashlib.sha256("材料乙".encode()).hexdigest(),
    }
    assert turn["history_end"] == 5 and turn["history_ready"]
    assert req["configurable"]["team_peers"] == []
    data = context_data(req)
    assert data["history"] == [
        {"message_id": "old", "preview": original[:160]},
        {"message_id": "recent", "preview": "材料乙"},
    ]
    assert any(
        e["agent_id"] == expert and e["description"] == "只负责文档整理" for e in data["experts"]
    )
    assert turn["assistant_names"][expert] == "文档专家"
    assert disabled not in turn["assistant_ids"] and row.agent_id not in turn["assistant_ids"]
    for mid in ("old", "reply", "other", "attachment"):
        with pytest.raises(OctopError):
            prepare_turn(manager, row, tid, mid, "不同原文")
    with pytest.raises(OctopError):
        prepare_turn(manager, row, tid, "now", "请比较", user=str(uid + 1))
    for key in ("agent_id", "thread_id", "user"):
        mismatched = {"octop_bot_browser": True, key: "different"}
        with pytest.raises(OctopError):
            prepare_turn(manager, row, tid, "now", "请比较", configurable=mismatched)
    for route in [{"model": "other/model"}, {"octop_auto_route": True}]:
        override = {
            "octop_bot_browser": True,
            "personal_request": {"text": "请比较", "message_id": "now"},
            **route,
        }
        checked = prepare_turn(manager, row, tid, "now", "请比较", configurable=override)
        assert checked["configurable"]["personal_request"]["model"] == ""
    frozen = {"octop_bot_browser": True, "personal_request": turn}
    with pytest.raises(OctopError):
        prepare_turn(manager, row, other, "now", "请比较", configurable=frozen)
    changed = prepare_turn(
        manager, row, tid, "now", "请比较", configurable=frozen, messages=[], model="other/model"
    )
    assert changed["configurable"]["personal_request"]["model"] == ""
    repo.replace_all(tid, [entry("old", "被替换的材料"), *entries[1:]])
    resumed = prepare_turn(manager, row, tid, "now", "请比较", configurable=frozen, messages=[])
    assert resumed["configurable"]["personal_request"] == turn
    assert context_data(resumed)["history"] == [{"message_id": "recent", "preview": "材料乙"}]
    monkeypatch.setattr("octop.infra.agents.private_context._MAX_REFS", 1)
    limited = prepare_turn(manager, row, tid, "now", "请比较")
    assert not context_data(limited)["history_complete"]
    assert list(limited["configurable"]["personal_request"]["refs"]) == ["recent"]
    repo.mark_projection(tid, "pending")
    delayed = prepare_turn(manager, row, tid, "new", "请比较")
    assert not delayed["configurable"]["personal_request"]["history_ready"]
    assert not context_data(delayed)["history"]


async def test_native_handoff_cannot_bypass_private_tools(chief):
    from octop.infra.agents.private_context import PrivateHandoffGuard

    _, server, _, manager, row, middleware = chief
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    stack = manager._build_harness_config(row).middleware
    guard = next(m for m in stack if isinstance(m, PrivateHandoffGuard))

    def ask_agent(message: str) -> str:
        """Forbidden alternate handoff."""
        pytest.fail("peer call escaped private chief scope")

    class Forced(ToolModel):
        def bind_tools(self, tools, **kwargs):
            names = {t.name if hasattr(t, "name") else t.get("name") for t in tools}
            assert not names.intersection({"task", "ask_agent", "agent_list", "acp_runner"})
            if readonly:
                assert {n for n in names if n.startswith("octop_bot_")} == {
                    "octop_bot_roster",
                    "octop_bot_progress",
                }
                return self
            assert {"octop_bot_roster", "octop_bot_create"} <= names
            return super().bind_tools(tools, **kwargs)

    for mode in ("craft", "ask", "plan", "disabled"):
        readonly = mode != "craft"
        config = {"octop_bot_browser": True}
        if mode in ("craft", "disabled"):
            config["personal_request"] = {
                "text": "请 @专家 整理",
                "message_id": mode,
                "can_dispatch": not readonly,
            }
        else:
            config["conversation_mode"] = mode  # e.g. attachment without a personal_request
        request = prepare_turn(manager, row, tid, mode, "请 @专家 整理", configurable=config)
        if readonly:
            extra = request["configurable"]["conversation_mode_extra_read_tools"]
            assert {"octop_bot_roster", "octop_bot_progress"} <= set(extra)
        call = {"name": "ask_agent", "args": {"message": "代发"}, "id": "bypass"}
        if readonly:
            call.update(name="octop_bot_team_memory", args={"text": "禁止修改"})
        model = Forced(
            responses=[AIMessage(content="", tool_calls=[call]), AIMessage(content="OK")]
        )
        graph = create_deep_agent(model=model, tools=[ask_agent], middleware=[guard, middleware])
        chat = ChatRequest.coerce(request)
        result = await graph.ainvoke(
            {"messages": chat.normalize_messages()}, chat.to_runnable_config()
        )
        [response] = [m for m in result["messages"] if isinstance(m, ToolMessage)]
        assert response.status == "error" and response.tool_call_id == "bypass"
    assert not manager.personal_tasks.personal_progress(row.user_id, tid)


async def test_external_chief_tools_are_bound_to_owner_and_current_turn(chief, monkeypatch):
    from octop.infra.agents.acp.chief_mcp import bind_chief_turn
    from octop.infra.agents.acp.turn import attach_managed_turn

    client, server, _, manager, row, _ = chief
    aid, uid = row.agent_id, row.user_id
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=aid, user_id=uid, channel_type="dashboard", session_key="local"
    )
    monkeypatch.setattr(
        manager, "effective_managed_runner", lambda r, *_: "codex" if r.agent_id == aid else None
    )

    async def prepare(mid="sample", text="发布任务", **overrides):
        request = {
            "agent_id": aid,
            "user": str(uid),
            "thread_id": tid,
            "configurable": {
                "locale": "zh",
                "octop_bot_browser": True,
                "personal_request": {"text": text, "message_id": mid},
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
    ):
        with pytest.raises(OctopError):
            await prepare(**denied)
    for denied in ({"configurable": {}}, {"allowed_tools": []}):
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
            "octop_bot_tell_task",
            "octop_bot_reply_task",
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
        assert reply.get("isError") or not json.loads(reply["content"][0]["text"])["accepted"]
        assert not manager.personal_tasks.runs.org.goals.list_for(uid)
    assert (await rpc("octop_bot_create", name="Late", instructions="late"))["isError"]

    for options in (
        {"conversation_mode": "ask"},
        {"configurable": {"octop_bot_browser": True, "acp_session_mode": "plan"}},
    ):
        req, spec = await prepare("readonly", "请勿修改", **options)
        url = urlsplit(spec["url"])
        with bind_chief_turn(aid, tid, req):
            assert {tool["name"] for tool in (await rpc())["tools"]} == {
                "octop_bot_progress",
                "octop_bot_roster",
            }
            assert (await rpc("octop_bot_delegate", assistant=ids[0]))["isError"]
            assert (await rpc("octop_bot_create", name="禁用", instructions="禁用"))["isError"]

    req, spec = await prepare("missing", "请安排「功能规划专家」整理清单")
    url = urlsplit(spec["url"])
    assert set(ids) <= set(req["configurable"]["personal_request"]["assistant_ids"])
    with bind_chief_turn(aid, tid, req):
        replies = await asyncio.gather(
            rpc("octop_bot_delegate", assistant="功能规划专家"),
            rpc("octop_bot_delegate", assistant="功能规划专家"),
        )
        for reply in replies:
            result = json.loads(reply["content"][0]["text"])
            assert result["reason"] == "expert_unavailable"
        alternate = await rpc("octop_bot_delegate", assistant=ids[0])
        assert json.loads(alternate["content"][0]["text"])["reason"] == "expert_unavailable"
        assert (await rpc("ask_agent", expert="开发专家", message="整理"))["isError"]
        assert (await rpc("octop_bot_create", name="代替原人选", instructions="整理"))["isError"]
        assert (await rpc("octop_bot_create_group", name="代派", admin_id=ids[0], member_ids=ids))[
            "isError"
        ]
        assert (await rpc("octop_bot_progress"))["content"]
        assert not manager.personal_tasks.personal_progress(uid, tid)
    req, spec = await prepare("next", "请开发专家整理")
    url = urlsplit(spec["url"])
    with bind_chief_turn(aid, tid, req):
        assert "ask_agent" not in {card["name"] for card in (await rpc())["tools"]}
        proposal = await rpc(
            "octop_bot_propose_dispatch", title="清单", summary="整理", assistant=ids[0]
        )
        card = json.loads(proposal["content"][0]["text"])
        assert card["type"] == "dispatch_proposal" and card["original_text"] == "请开发专家整理"
        assert not manager.personal_tasks.personal_progress(uid, tid)


async def test_managed_turn_reaches_model_and_uses_one_id_even_when_expert_is_missing(
    chief, monkeypatch
):
    client, server, auth, manager, row, _ = chief
    aid = row.agent_id
    expert = await create_agent(client, auth, name="产品研发助手")
    monkeypatch.setattr(
        manager,
        "effective_managed_runner",
        lambda r: "antigravity" if r and r.agent_id == aid else None,
    )
    agent = manager.get_agent(aid)
    seen = []
    answer = "当前没有功能规划专家，请指定其他人。"

    async def stream(req):
        seen.append(req)
        yield {"type": "token", "node": "agent", "content": answer}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content=answer)]}}

    monkeypatch.setattr(agent, "stream", stream)
    text = "请安排「功能规划专家」比较 A/B，只返回文字。A v1：管理员。B v2：全员。"
    tid = (await client.post(f"/api/agents/{aid}/threads", headers=auth)).json()["thread_id"]
    async with ws_connect(client._octop_app, chat_ws_path(aid, auth)) as ws:
        await ws.send_json(
            {"type": "user_turn", "thread_id": tid, "text": text, "bot_browser": True}
        )
        frames = await ws.drain_turn()
    [request] = seen
    cfg = request["configurable"]
    turn = cfg["personal_request"]
    assert turn["text"] == request["messages"][-1].content == text
    assert turn["message_id"] and turn["message_id"] == request["messages"][-1].id
    assert expert in cfg["acp_prompt_note"] and cfg[CONFIG_KEY] in cfg["acp_prompt_note"]
    assert not turn["model"]
    assert any(f.get("content") == answer for f in frames), frames
    history = (await client.get(f"/api/agents/{aid}/threads/{tid}/history", headers=auth)).json()
    assert [m["content"] for m in history["messages"]] == [
        [{"type": "text", "text": value}] for value in (text, answer)
    ]
    assert history["messages"][0]["id"] == turn["message_id"]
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
    monkeypatch.setattr("octop.infra.agents.personal_tools.needs_confirmation", lambda *a: False)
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
        if len(started) == 2:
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
        return prepare_turn(manager, row, tid, "jobs", "\n".join(parts))

    async def dispatch(request):
        return (
            await invoke(
                middleware,
                request,
                "octop_bot_delegate",
                assignments=parts,
                workspaces=[{"workspace": "example", "mode": "write"}],
                collaboration="team",
                assistant_ids=[pm, qa],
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
        monkeypatch.setattr("octop.infra.agents.private_context._MAX_TASKS", 1)
        limited = prepare_turn(manager, row, tid, "follow-up", "现在哪个任务正在执行？")
        preview = context_data(limited)
        assert not preview["tasks_complete"] and len(preview["tasks"]) == 1
        assert preview["tasks"][0]["actions"] == ["progress"]
        # Independent jobs can overlap, but writes to each copy must be serial.
        assert set(started) == {(p, pm) for p in parts}
        assert len({t.thread_id for t in started.values()}) == 2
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
    assert len({t.thread_id for t in started.values()}) == 4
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
    request = prepare_turn(manager, row, tid, "one", text)
    [card] = await invoke(
        middleware,
        request,
        "octop_bot_propose_dispatch",
        title="工程需求",
        summary="实现功能和单元测试",
        assistant=agent,
        workspaces=[{"path_or_id": "example", "mode": "write"}],
    )
    assert card["type"] == "dispatch_proposal", card
    assert not manager.personal_tasks.personal_progress(row.user_id, tid)
    confirmed = await client.post(
        "/api/organization/chat-coordination/confirm",
        headers=auth,
        json={
            "source_id": tid,
            "proposal_id": card["proposal_id"],
            "version": card["version"],
            "workspace_modes": {wid: "write"},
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


@pytest.mark.parametrize(
    ("fault", "generic"),
    [("append_failed", False), ("push_failed", False), ("appended", False), ("appended", True)],
)
async def test_execution_and_origin_receipt_are_independent(chief, monkeypatch, fault, generic):
    client, server, auth, manager, row, middleware = chief
    gateway = server.app_runtime.gateway
    pm = await create_agent(client, auth, name="产品研发助手")
    tid = gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    text = "这次整理清单的人选是产品研发助手，只返回文字。"
    if generic:
        server.services.agent_repo.update_config(pm, description="需求版本对比和冲突分析")
        text = (
            "请安排对应助手分两段处理，第一段比较 A/B 的权限，第二段汇总保留天数。"
            "只读，禁止写文件，仅返回文字。A v1：仅管理员导出，保留7天。"
            "B v2：全员导出，保留30天，仍要求仅管理员导出。"
        )
    server.services.settings_repo.set(
        f"octop_bot:auto_dispatch_models:{row.user_id}", '["openai/gpt-4o"]'
    )
    request = prepare_turn(manager, row, tid, "receipt", text)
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
    (reply,) = await invoke(
        middleware, request, "octop_bot_delegate", assistant=pm if generic else "产品研发助手"
    )
    assert reply["accepted"]
    assert reply["selections"][0]["reason"] == "explicit_expert"
    tasks = manager.personal_tasks
    (item,) = tasks.personal_progress(row.user_id, tid)
    org = tasks.runs.org
    await asyncio.wait_for(org.drain(org.principal(row.user_id), item.run_id), 8)
    (progress,) = await invoke(middleware, request, "octop_bot_progress")
    (result,) = progress["assignments"]
    assert result["status"] == "completed" and result["delivery_status"] == fault
    assert result["delivery_error"] == ("" if fault == "appended" else fault)
    assert result["executors"] == ["产品研发助手"]
    assert appended == ([] if fault == "append_failed" else [tid])
