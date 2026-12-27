"""Private text routing through the managed chief, confirmed task and both histories."""

import asyncio
import hashlib
import json
import os
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.agents.manager import AgentCreateSpec
from octop.infra.agents.settings.execution_engine import set_external_execution_engine
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization import expert_sessions, personal_acp, personal_continuation
from octop.infra.run_control import ControlError
from octop.infra.run_control.contracts import ExecutionBinding
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import auth_header, bootstrap_admin

REQUEST = (
    "请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。"
    "A v1：仅管理员导出，保留7天。B v2：全员导出，保留30天，仍要求仅管理员导出。"
)
REPORT = (
    "导出从仅管理员变为全员，保留期从7天改为30天。B 内部冲突：全员导出与仍要求仅管理员导出不兼容。"
)
STOPPED = "agent_assistant_u1"


@asynccontextmanager
async def managed_chat(tmp_path, monkeypatch):
    home = tmp_path / "home"
    for key in ("HOME", "USERPROFILE", "OCTOP_HOME"):
        monkeypatch.setenv(key, str(home))
    monkeypatch.setenv("OCTOP_DISABLE_EXTERNAL_ACP_PROBE", "1")
    monkeypatch.setenv("OCTOP_IN_CONTAINER", "0")
    write_octop_config(home, bind_host="127.0.0.1")
    async with octop_client(home, patch_llm=False) as (client, server):
        await bootstrap_admin(client, home)
        auth = await auth_header(client)
        manager = server.app_runtime.agent_registry
        set_external_execution_engine(
            server.services.settings_repo, "antigravity", activated_by=None
        )
        chief = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
        owner = manager.get_row(chief).user_id
        tid = server.app_runtime.gateway.thread_registry.create_thread(
            agent_id=chief, user_id=owner, channel_type="dashboard", session_key="private"
        )
        yield client, server, auth, manager, chief, owner, tid


@pytest.fixture
async def private_match(tmp_path, monkeypatch):
    async with managed_chat(tmp_path, monkeypatch) as env:
        client, server, auth, manager, chief, owner, tid = env
        for row in manager.list_agents(owner):
            if row.agent_id not in (chief, STOPPED):
                server.services.agent_repo.set_enabled(row.agent_id, False)
        if not manager.get_row(STOPPED):
            await manager.create(AgentCreateSpec(user_id=owner, agent_id=STOPPED, name="专属助手"))
        await manager.stop(STOPPED)
        stopped = manager.get_row(STOPPED)
        assert stopped.enabled and stopped.last_state == "stopped"
        with pytest.raises(OctopError) as exc:
            manager.get_agent(STOPPED)
        assert exc.value.code == ErrorCode.AGENT_NOT_RUNNING
        active = await manager.create(AgentCreateSpec(user_id=owner, name="功能文档梳理专家"))
        assert manager.get_agent(active.agent_id)
        yield client, auth, manager, chief, owner, tid, active.agent_id


async def turn(manager, chief, owner, tid, mid, text):
    req = manager._prepare_stream_request(
        chief,
        {
            "agent_id": chief,
            "user": str(owner),
            "thread_id": tid,
            "configurable": {
                "locale": "zh",
                "octop_bot_browser": True,
                "personal_request": {"text": text, "message_id": mid},
            },
        },
    )
    await attach_managed_turn(manager, chief, req)
    return req


async def rpc(client, req, name, **arguments):
    url = urlsplit(req["configurable"]["acp_mcp_servers"]["octop-agents"]["url"])
    call = await client.post(
        f"{url.path}?{url.query}",
        json={
            "id": 1,
            "jsonrpc": "2.0",
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )
    call.raise_for_status()
    return json.loads(call.json()["result"]["content"][0]["text"])


@pytest.mark.parametrize("stale_running", [False, True])
async def test_only_running_experts_are_offered_for_unaddressed_text(private_match, stale_running):
    client, _, manager, chief, owner, tid, active = private_match
    if stale_running:
        AgentRepo(manager.personal_tasks.db).set_state(STOPPED, "running")
    req = await turn(manager, chief, owner, tid, "compare", REQUEST)
    cfg = req["configurable"]
    assert cfg["personal_request"]["assistant_ids"] == [active]
    assert f'"agent_id":"{active}"' in cfg["acp_prompt_note"]
    assert f'"agent_id":"{STOPPED}"' not in cfg["acp_prompt_note"]
    with bind_chief_turn(chief, tid, req):
        roster = await rpc(client, req, "octop_bot_roster")
    available = {bot["agent_id"]: bot["available_for_dispatch"] for bot in roster["bots"]}
    assert available[active] is True and available[STOPPED] is False


async def test_stopped_addressee_cannot_be_silently_replaced(private_match):
    client, _, manager, chief, owner, tid, active = private_match
    req = await turn(manager, chief, owner, tid, "named", "请专属助手比较 A/B。")
    with bind_chief_turn(chief, tid, req):
        reply = await rpc(client, req, "octop_bot_delegate", assistant=STOPPED)
        assert not reply["accepted"] and reply["reason"] == "expert_unavailable"
        retry = await rpc(client, req, "octop_bot_delegate", assistant=active)
        assert not retry["accepted"] and retry["reason"] == "expert_unavailable"
    assert not manager.personal_tasks.personal_progress(owner, tid)


async def test_confirmation_rechecks_live_handle_even_when_database_says_running(private_match):
    client, auth, manager, chief, owner, tid, active = private_match
    req = await turn(manager, chief, owner, tid, "stale", REQUEST)
    with bind_chief_turn(chief, tid, req):
        draft = await rpc(
            client,
            req,
            "octop_bot_propose_dispatch",
            assistant=active,
            title="A/B",
            summary=REQUEST,
        )
    assert draft["type"] == "dispatch_proposal"
    await manager.stop(active)
    tasks = manager.personal_tasks
    AgentRepo(tasks.db).set_state(active, "running")
    with pytest.raises(OctopError) as exc:
        manager.get_agent(active)
    assert exc.value.code == ErrorCode.AGENT_NOT_RUNNING
    response = await client.post(
        "/api/organization/chat-coordination/confirm",
        headers=auth,
        json={"source_id": tid, "proposal_id": draft["proposal_id"], "version": draft["version"]},
    )
    assert response.status_code == 409
    assert not tasks.personal_progress(owner, tid)


async def confirmed_text_handoff(private_match, mid="compare", body=REQUEST, prior=0, *, parent=""):
    """Exercise real MCP, retry the same acceptance and compare both histories."""
    client, auth, manager, chief, owner, tid, active = private_match
    req = await turn(manager, chief, owner, tid, mid, body)
    available = req["configurable"]["personal_request"]["assistant_ids"]
    assert active in available
    tasks = manager.personal_tasks
    if not parent:
        with bind_chief_turn(chief, tid, req):
            card = await rpc(
                client,
                req,
                "octop_bot_propose_dispatch",
                assistant=active,
                title="A/B",
                summary=body,
            )
        assert card["type"] == "dispatch_proposal" and card["action"] == "create"
        assert card["original_text"] == body and not card["workspaces"]
        assert card["runner"] == "antigravity"
        [expert] = card["experts"]
        assert expert["agent_id"] == active and expert["runner"] == "antigravity"
        confirm = {"source_id": tid, "proposal_id": card["proposal_id"], "version": card["version"]}
    assert len(tasks.personal_progress(owner, tid)) == prior

    async def accept():
        if parent:
            reply = await rpc(client, req, "octop_bot_tell_task", task_id=parent, mode="reopen")
            assert reply["accepted"] and "proposal_id" not in reply
            assert reply["route"] == "reopen" and reply["parent_task_id"] == parent
            [link] = [
                t for t in tasks.personal_progress(owner, tid) if t.group_id == reply["task_id"]
            ]
            return {"group_id": link.group_id, "run_id": link.run_id}
        response = await client.post(
            "/api/organization/chat-coordination/confirm", headers=auth, json=confirm
        )
        response.raise_for_status()
        return response.json()

    if parent:
        with bind_chief_turn(chief, tid, req):
            accepted = await accept()
            repeat = await accept()
    else:
        accepted = await accept()
    org = tasks.runs.org
    snap = await asyncio.wait_for(org.drain(org.principal(owner), accepted["run_id"]), 150)
    assert snap.status == "completed", [(s.status, s.evidence) for s in snap.steps]
    if not parent:
        repeat = await accept()
    progress = tasks.personal_progress(owner, tid)
    assert len(progress) == prior + 1
    [item] = [task for task in progress if task.source_message_id == mid]
    assert item.parent_task_id == parent
    assert item.request_text == body
    assert accepted["group_id"] == repeat["group_id"] == item.group_id
    assert accepted["run_id"] == repeat["run_id"] == item.run_id
    assert item.status == "completed" and item.delivery_status == "appended"
    assert item.generation == item.requirements_version == 1
    assert not item.workspace_mounts
    [step] = item.execution_steps
    assert step.agent == active and step.runner == "antigravity"
    assert step.status == "completed" and step.executor_ack == "responded"
    assert step.session_id and step.session_id != tid

    async def history(agent, thread_id):
        response = await client.get(
            f"/api/agents/{agent}/threads/{thread_id}/history", headers=auth
        )
        response.raise_for_status()
        return response.json()["messages"]

    request, answer = await history(active, step.session_id)
    assert request["role"] == "user" and body in request["content"][0]["text"]
    reports = await history(chief, tid)
    assert len(reports) == prior + 1
    [report] = [r for r in reports if r["id"] == f"handoff:{item.run_id}:1:1"]
    assert report["role"] == answer["role"] == "assistant"
    text = report["content"][0]["text"]
    assert text.strip() and text == answer["content"][0]["text"]
    print(
        "handoff",
        item.group_id,
        item.run_id,
        active,
        step.runner,
        step.model,
        step.executor_ack,
        item.delivery_status,
        report["id"],
        hashlib.sha256(text.encode()).hexdigest(),
    )
    return text


def install_text_adapter(monkeypatch, answers, *, prompts=None):
    calls = []

    async def external(db, runner, prompt, simple, assignment, cancel):
        assert runner == "antigravity" and assignment in prompt and assignment in answers
        assert cancel.workspace is None and not cancel.workspace_mcp_url
        if prompts is not None:
            prompts.append(prompt)
        calls.append(cancel.expert_thread_id)
        cancel.record(
            ExecutionBinding(
                runner=runner,
                model="test",
                assignment=assignment,
                session_id=cancel.expert_thread_id,
            )
        )
        return answers[assignment]

    monkeypatch.setattr(expert_sessions, "run_external", external)
    return calls


async def test_matching_running_expert_with_isolated_external_text_adapter(
    private_match, monkeypatch
):
    calls = install_text_adapter(monkeypatch, {REQUEST: REPORT})
    assert await confirmed_text_handoff(private_match) == REPORT
    assert len(calls) == 1


@pytest.mark.parametrize("legacy", [False, True])
async def test_reopen_passes_complete_prior_text_to_external_adapter_without_new_refs(
    private_match, monkeypatch, legacy
):
    _, _, manager, _, owner, tid, _ = private_match
    first = "  只用所给材料，列出两家公司的版本。\n"
    followup = "腾讯的那个"
    answers = {first: "腾讯 v1，网易 v2。", followup: "腾讯 v1。"}
    prompts = []
    calls = install_text_adapter(monkeypatch, answers, prompts=prompts)
    with monkeypatch.context() as initial:
        if legacy:
            initial.setattr(personal_continuation, "remember_scope", lambda *args: None)
        assert await confirmed_text_handoff(private_match, "first", first) == answers[first]
    if legacy:
        repo = SettingsRepo(manager.personal_tasks.db)
        [(key, raw)] = repo.with_prefix(f"dispatch:proposal:{owner}:").items()
        saved = json.loads(raw.partition("\n")[2])
        saved["card"]["expires_at"] = 1
        repo.set(key, "000000000001\n" + json.dumps(saved))
    [original] = manager.personal_tasks.personal_progress(owner, tid)
    result = await confirmed_text_handoff(
        private_match, "more", followup, prior=1, parent=original.group_id
    )
    assert result == answers[followup]
    assert len(set(calls)) == len(prompts) == 2
    assert prompts[1].count(first) == prompts[1].count(answers[first]) == 1


async def test_two_tasks_for_one_expert_keep_distinct_runs_receipts_and_direct_chat(
    private_match, monkeypatch
):
    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    answers = {REQUEST: REPORT, "另起一项任务，列出文档的标题。": "导出权限与保留期限"}
    calls = install_text_adapter(monkeypatch, answers)
    base = f"/api/agents/{active}/threads"

    async def open_direct_chat():
        response = await client.post(base, headers=auth)
        response.raise_for_status()
        return response.json()["thread_id"]

    direct = await open_direct_chat()
    for index, (body, expected) in enumerate(answers.items()):
        assert await confirmed_text_handoff(private_match, f"job-{index}", body, index) == expected

    items = tasks.personal_progress(owner, tid)
    assert len({item.group_id for item in items}) == len({item.run_id for item in items}) == 2
    for item in items:
        assert item.selected_expert_ids == [active]
    assert len(calls) == 2 and len({direct, tid, *calls}) == 4
    assert {item.execution_steps[0].session_id for item in items} == set(calls)
    history = await client.get(f"/api/agents/{chief}/threads/{tid}/history", headers=auth)
    history.raise_for_status()
    assert [r["content"][0]["text"] for r in history.json()["messages"]] == list(answers.values())
    direct_history = await client.get(f"{base}/{direct}/history", headers=auth)
    direct_history.raise_for_status()
    assert not direct_history.json()["messages"]
    assert await open_direct_chat() == direct


@pytest.mark.live
@pytest.mark.skipif(
    os.environ.get("OCTOP_LIVE_MATCHING_ANTIGRAVITY") != "1"
    or not os.getenv("OTEAM_PERSONAL_LIVE_HOME"),
    reason="requires explicit opt-in for one external Antigravity comparison",
)
async def test_live_matching_antigravity(private_match, monkeypatch):
    # Only the installed CLI uses its host login. The application and DB remain isolated.
    launch = personal_acp.launch
    launches = []

    def once(runner, root):
        assert runner == "antigravity" and not launches
        launches.append(runner)
        args, env = launch(runner, root)
        assert "--sandbox" in args
        env["HOME"] = os.environ["OTEAM_PERSONAL_LIVE_HOME"]
        return args, env

    monkeypatch.setattr(personal_acp, "launch", once)
    text = await confirmed_text_handoff(private_match)
    assert launches == ["antigravity"]
    print(text)
    assert "7" in text and "30" in text and "管理员" in text and "导出" in text
    assert any(word in text for word in ("冲突", "矛盾", "不一致", "互斥"))


@pytest.mark.parametrize("reply", [False, True])
async def test_authorized_external_append_and_reply_stay_in_run_without_second_card(
    private_match, monkeypatch, reply
):
    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    started, release = asyncio.Event(), asyncio.Event()
    prompts = []

    async def execute(db, runner, prompt, simple, assignment, cancel):
        assert runner == "antigravity" and cancel.workspace is None
        prompts.append(prompt)
        cancel.record(
            ExecutionBinding(
                runner=runner,
                model="test",
                assignment=assignment,
                session_id=cancel.expert_thread_id,
            )
        )
        if len(prompts) == 1:
            if reply:
                return '{"question":"保留哪份？"}'
            started.set()
            await asyncio.wait_for(release.wait(), 15)
        return REPORT

    monkeypatch.setattr(expert_sessions, "run_external", execute)
    req = await turn(manager, chief, owner, tid, "first", REQUEST)
    with bind_chief_turn(chief, tid, req):
        card = await rpc(
            client,
            req,
            "octop_bot_propose_dispatch",
            assistant=active,
            title="A/B",
            summary=REQUEST,
        )
    assert card["type"] == "dispatch_proposal" and not prompts
    confirm = {"source_id": tid, "proposal_id": card["proposal_id"], "version": card["version"]}
    accepted = await client.post(
        "/api/organization/chat-coordination/confirm", headers=auth, json=confirm
    )
    accepted.raise_for_status()
    gid, rid = accepted.json()["group_id"], accepted.json()["run_id"]

    async def drain():
        return await asyncio.wait_for(org.drain(org.principal(owner), rid), 20)

    try:
        if reply:
            assert (await drain()).status == "waiting"
        else:
            await asyncio.wait_for(started.wait(), 10)
        [item] = tasks.personal_progress(owner, tid)
        req = await turn(manager, chief, owner, tid, "extra", "只保留第二份。")
        name = "octop_bot_reply_task" if reply else "octop_bot_tell_task"
        arguments = {"question_id": item.question_id} if reply else {}
        with bind_chief_turn(chief, tid, req):
            for _ in range(2):
                update = await rpc(client, req, name, task_id=gid, **arguments)
                assert update["accepted"] and "proposal_id" not in update
                assert update["task_id"] == gid and update["requirements_version"] == 2
    finally:
        release.set()
    assert (await drain()).status == "completed"
    [item] = tasks.personal_progress(owner, tid)
    assert (item.group_id, item.run_id, item.requirements_version) == (gid, rid, 2)
    assert item.delivery_status == "appended" and item.selected_expert_ids == [active]
    assert len(prompts) == 2 and prompts[-1].count("只保留第二份。") == 1
    if reply:
        assert prompts[-1].count("保留哪份？") == 1


async def test_external_followup_rechecks_version_and_changed_engine_before_sending(
    private_match, monkeypatch
):
    client, _, manager, chief, owner, tid, _ = private_match
    calls = install_text_adapter(monkeypatch, {REQUEST: REPORT})
    assert await confirmed_text_handoff(private_match) == REPORT
    tasks = manager.personal_tasks
    [item] = tasks.personal_progress(owner, tid)
    req = await turn(manager, chief, owner, tid, "more", "只比较导出权限。")
    expected = req["configurable"]["personal_request"]["tasks"][item.group_id]
    with pytest.raises(ControlError) as exc:
        await tasks.continue_turn(
            owner,
            tid,
            "只比较导出权限。",
            "more",
            task_id=item.group_id,
            expected={**expected, "requirements_version": 2},
            action="reopen",
            question_id="",
        )
    assert exc.value.code == "stale"
    set_external_execution_engine(SettingsRepo(tasks.db), "antigravity", model="changed")
    with bind_chief_turn(chief, tid, req):
        result = await rpc(client, req, "octop_bot_tell_task", task_id=item.group_id, mode="reopen")
    assert result["type"] == "dispatch_proposal" and not result["accepted"]
    assert result["action"] == "reopen" and result["parent_task_id"] == item.group_id
    assert len(calls) == len(tasks.personal_progress(owner, tid)) == 1


async def test_managed_chief_first_assignment_and_reopen_are_direct(private_match, monkeypatch):
    client, _, manager, chief, owner, tid, active = private_match
    followup = "再检查冲突"
    calls = install_text_adapter(monkeypatch, {REQUEST: REPORT, followup: REPORT})
    tasks = manager.personal_tasks
    org = tasks.runs.org

    async def assign(mid, words, name, **args):
        req = await turn(manager, chief, owner, tid, mid, words)
        with bind_chief_turn(chief, tid, req):
            result = await rpc(client, req, name, **args)
            assert result["accepted"] and "proposal_id" not in result, result
            again = await rpc(client, req, name, **args)
            assert (again.get("task_ids"), again.get("task_id")) == (
                result.get("task_ids"),
                result.get("task_id"),
            )
        [link] = [i for i in tasks.personal_progress(owner, tid) if i.source_message_id == mid]
        assert (
            await asyncio.wait_for(org.drain(org.principal(owner), link.run_id), 20)
        ).status == "completed"
        return link

    first = await assign("original", REQUEST, "octop_bot_delegate", assistant=active)
    after = await assign(
        "more", followup, "octop_bot_tell_task", task_id=first.group_id, mode="reopen"
    )
    assert after.parent_task_id == first.group_id
    other = await manager.create(AgentCreateSpec(user_id=owner, name="工程专家"))
    changed = await assign("replace", REQUEST, "octop_bot_delegate", assistant=other.agent_id)
    assert (
        next(t for t in tasks.personal_progress(owner, tid) if t.group_id == changed.group_id)
        .execution_steps[0]
        .agent
        == other.agent_id
    )
    assert len(calls) == 3
    assert all(item.delivery_status == "appended" for item in tasks.personal_progress(owner, tid))
    assert not SettingsRepo(tasks.db).with_prefix(f"dispatch:proposal:{owner}:")


async def test_only_authorized_public_targets_reach_the_expert(private_match, monkeypatch):
    from octop.infra.organization import public_research

    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    web = "https://example.org/release"
    first = f"帮我查 {web} 和 GitHub 上的 Octop 版本"
    second = "腾讯的那个"
    prompts, queries = [], []
    calls = install_text_adapter(monkeypatch, {first: "已查公告", second: "v42"}, prompts=prompts)

    async def lookup(*, url="", repository=""):
        queries.append((url, repository))
        if url:
            return {"error": "timeout"}
        return {
            "kind": "release",
            "version": "v42",
            "summary": "更新了界面",
            "url": "https://github.com/TencentCloud/Octop/releases/tag/v42",
            "published_at": "2026-12-01",
        }

    monkeypatch.setattr(public_research, "public_research", lookup)
    req = await turn(manager, chief, owner, tid, "web", first)
    with bind_chief_turn(chief, tid, req):
        for bad in (
            "https://localhost/",
            "https://other.org/private",
            "hidden/name",
            "https://example.org/rel",
        ):
            rejected = await rpc(
                client, req, "octop_bot_delegate", assistant=active, public_sources=[bad]
            )
            assert rejected.get("reason") == "invalid_public_source"
        assert not queries and not tasks.personal_progress(owner, tid)
        start = await rpc(client, req, "octop_bot_delegate", assistant=active, public_sources=[web])
        assert start["accepted"] and "proposal_id" not in start
    [initial] = tasks.personal_progress(owner, tid)
    assert (await org.drain(org.principal(owner), initial.run_id)).status == "completed"
    assert "timeout" in prompts[0] and web in prompts[0]
    req = await turn(manager, chief, owner, tid, "next", second)
    with bind_chief_turn(chief, tid, req):
        resumed = await rpc(
            client,
            req,
            "octop_bot_tell_task",
            task_id=initial.group_id,
            mode="reopen",
            public_sources=["TencentCloud/Octop"],
        )
        assert resumed["accepted"] and resumed["parent_task_id"] == initial.group_id
    [last] = [t for t in tasks.personal_progress(owner, tid) if t.group_id == resumed["task_id"]]
    assert (await org.drain(org.principal(owner), last.run_id)).status == "completed"
    assert queries == [(web, ""), ("", "TencentCloud/Octop")]
    assert len(calls) == 2
    assert all(
        t in prompts[-1]
        for t in [first, second, "已查公告", "更新了界面", "releases/tag/v42", "2026-12-01"]
    )
    assert all(t.delivery_status == "appended" for t in tasks.personal_progress(owner, tid))
    refused = await client.post(
        "/api/organization/chat-coordination",
        headers=auth,
        json={
            "source_id": tid,
            "command_id": "manual",
            "instruction": first,
            "execution": {"assistant": active, "collaboration": "single", "public_sources": [web]},
        },
    )
    assert 400 <= refused.status_code < 500
    assert len(queries) == 2


async def test_direct_assignment_rejects_engine_change_since_turn_snapshot(private_match):
    client, _, manager, chief, owner, tid, active = private_match
    req = await turn(manager, chief, owner, tid, "before-change", REQUEST)
    tasks = manager.personal_tasks
    set_external_execution_engine(
        SettingsRepo(tasks.db), "antigravity", model="other", activated_by=None
    )
    with bind_chief_turn(chief, tid, req):
        result = await rpc(client, req, "octop_bot_delegate", assistant=active)
        assert result["reason"] == "expert_unavailable" and not result["accepted"]
    assert not tasks.personal_progress(owner, tid)
