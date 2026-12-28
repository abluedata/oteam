"""Direct expert chats own their jobs. Only the user can name a different recipient."""

import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.manager import AgentCreateSpec
from octop.infra.organization import parallel_chat
from octop.infra.organization.personal_experts import personal_experts
from octop.infra.run_control.contracts import ExecutionBinding
from tests.integration import test_mixed_expert_handoffs as managed
from tests.integration import test_private_matching_handoff as matching

private_match = matching.private_match
mixed = managed.mixed
URL = "/api/organization/chat-coordination/parallel"
JOB = "单独开一项，核对保留期从七天改为三十天，给我一句话结论。"
HANDOFF = "请让测试专家单独核对保留期，给我一句话结论。"
REPORT = "保留期限延长了二十三天。"


@pytest.fixture
async def direct(private_match):
    client, auth, manager, chief, owner, original, expert = private_match
    peer = await manager.create(AgentCreateSpec(user_id=owner, name="测试专家"))
    base = f"/api/agents/{expert}/threads"
    response = await client.post(base, headers=auth)
    response.raise_for_status()
    tid = response.json()["thread_id"]
    links = manager.personal_tasks
    hub = links.runs.org.sessions.gateway.ws_hub

    async def post(text, **kw):
        cmd = {"source_id": tid, "text": text, "command_id": uuid4().hex, **kw}
        response = await client.post(URL, headers=auth, json=cmd)
        response.raise_for_status()
        retry = await client.post(URL, headers=auth, json=cmd)
        assert retry.json() == response.json()
        return response.json()

    async def history(agent=expert, thread=tid):
        res = await client.get(f"/api/agents/{agent}/threads/{thread}/history", headers=auth)
        res.raise_for_status()
        return res.json()["messages"]

    async def finish():
        hub.mark_turn_idle(tid)
        for task in links.personal_progress(owner, tid):
            org = links.runs.org
            await asyncio.wait_for(org.drain(org.principal(owner), task.run_id), 10)
        async with asyncio.timeout(6):
            while (await client.get(URL, headers=auth, params={"source_id": tid})).json():
                await asyncio.sleep(0.02)

    try:
        yield SimpleNamespace(
            client=client,
            auth=auth,
            manager=manager,
            owner=owner,
            chief=chief,
            original=original,
            expert=expert,
            peer=peer.agent_id,
            tid=tid,
            links=links,
            post=post,
            history=history,
            hub=hub,
            finish=finish,
            base=base,
        )
    finally:
        hub.mark_turn_idle(tid)


async def test_expert_answers_executes_and_returns_only_to_its_own_chat(direct, monkeypatch):
    d = direct
    question = "还剩多少天？"
    decisions = []

    async def choose(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        context = data["context"]
        decisions.append(data["request"])
        assert context["self"]["agent_id"] == d.expert
        assert context["self"]["name"] == "功能文档梳理专家"
        ids = {item["agent_id"] for item in context["experts"]}
        if data["request"] == question:
            assert ids == {d.expert}
            return json.dumps({"action": "answer", "text": "剩余九天"})
        if data["request"] == JOB:
            assert ids == {d.expert}
            return json.dumps({"action": "delegate", "assistant": d.expert})
        assert data["request"] == HANDOFF and d.peer in ids
        return json.dumps({"action": "delegate", "assistant": d.peer})

    calls = matching.install_text_adapter(monkeypatch, {JOB: REPORT, HANDOFF: "测试核对无误"})
    monkeypatch.setattr(parallel_chat, "run_external", choose)
    d.hub.mark_turn_active(d.tid)
    items = await asyncio.gather(d.post(question), d.post(JOB), d.post(HANDOFF))
    assert [r["kind"] for r in items] == ["answer", "accepted", "accepted"]
    assert items[0]["text"] == "剩余九天"
    assert d.hub.is_turn_active(d.tid) and len(decisions) == 3
    previews = await d.client.get(URL, headers=d.auth, params={"source_id": d.tid})
    assert {r["message_id"] for r in previews.json()} == {r["message_id"] for r in items}
    await d.finish()
    tasks = d.links.personal_progress(d.owner, d.tid)
    assert len(tasks) == 2 and len(set(calls)) == 2 and d.tid not in calls
    assert {t.request_text: t.selected_expert_ids for t in tasks} == {
        JOB: [d.expert],
        HANDOFF: [d.peer],
    }
    assert all(t.status == "completed" and t.agent_id == d.expert for t in tasks)
    history = await d.history()
    replies = [m["content"][0]["text"] for m in history if m["id"].startswith("handoff:")]
    assert sorted(replies) == sorted([REPORT, "测试核对无误"])
    assert sum(m["id"] == items[0]["message_id"] + "-reply" for m in history) == 1
    assert not await d.history(d.chief, d.original)


@pytest.mark.parametrize("visibility", ["private", "shared"])
async def test_owner_can_work_in_an_isolated_chat_without_joining_the_general_roster(
    direct, monkeypatch, visibility
):
    d = direct
    repo = d.manager._repos.agent_repo
    if visibility == "private":
        repo.update_config(d.expert, config_json='{"octop_bot":{"private":true}}')
    else:
        repo.set_shared(d.expert, True)
    assert not any(
        r.agent_id == d.expert for r in personal_experts(d.links.db, d.owner, bound=True)
    )

    async def decide(db, runner, prompt, simple, assignment, cancel):
        payload = json.loads(prompt.splitlines()[-1])
        assert [e["agent_id"] for e in payload["context"]["experts"]] == [d.expert]
        target = d.expert if payload["request"] == JOB else d.peer
        return json.dumps({"action": "delegate", "assistant": target})

    calls = matching.install_text_adapter(monkeypatch, {JOB: REPORT})
    monkeypatch.setattr(parallel_chat, "run_external", decide)
    d.hub.mark_turn_active(d.tid)
    assert (await d.post(HANDOFF))["kind"] == "clarify"
    assert (await d.post(JOB))["kind"] == "accepted"
    await d.finish()
    [task] = d.links.personal_progress(d.owner, d.tid)
    assert task.selected_expert_ids == [d.expert] and task.status == "completed"
    assert len(calls) == 1 and calls[0] != d.tid
    assert not d.links.personal_progress(d.owner, d.original)
    assert not any(
        r.agent_id == d.expert for r in personal_experts(d.links.db, d.owner, bound=True)
    )


async def test_peer_followup_keeps_its_parent_without_exposing_peer_for_new_jobs(
    direct, monkeypatch
):
    d = direct
    follow = "请接着上一条边界任务补充恰好一千行的预期。"
    parent = None
    prompts = []

    async def decide(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        if data["request"] == HANDOFF:
            return json.dumps({"action": "delegate", "assistant": d.peer})
        assert d.peer not in {e["agent_id"] for e in data["context"]["experts"]}
        if data["request"] == follow:
            return json.dumps({"action": "reopen", "task_id": parent.group_id})
        return json.dumps({"action": "delegate", "assistant": d.peer})

    calls = matching.install_text_adapter(
        monkeypatch, {HANDOFF: REPORT, follow: "允许"}, prompts=prompts
    )
    monkeypatch.setattr(parallel_chat, "run_external", decide)
    d.hub.mark_turn_active(d.tid)
    assert (await d.post(HANDOFF))["kind"] == "accepted"
    await d.finish()
    [parent] = d.links.personal_progress(d.owner, d.tid)
    d.hub.mark_turn_active(d.tid)
    assert (await d.post(JOB))["kind"] == "clarify"
    assert (await d.post(follow))["kind"] == "accepted"
    await d.finish()
    child, original = d.links.personal_progress(d.owner, d.tid)
    assert child.parent_task_id == original.group_id == parent.group_id
    assert child.status == "completed" and child.selected_expert_ids == [d.peer]
    assert len(calls) == 2 and REPORT in prompts[-1]
    assert not await d.history(d.chief, d.original)


async def test_a_named_job_does_not_authorize_sending_a_sibling_to_the_same_peer(
    direct, monkeypatch
):
    d = direct
    parts = ["你自己整理内部清单", "请让测试专家复核公开的导出上限"]
    calls = matching.install_text_adapter(monkeypatch, dict.fromkeys(parts, "结果"))

    async def decide(db, runner, prompt, simple, assignment, cancel):
        return json.dumps(
            {"action": "batch", "assignments": parts, "assistant_ids": [d.peer, d.peer]}
        )

    monkeypatch.setattr(parallel_chat, "run_external", decide)
    d.hub.mark_turn_active(d.tid)
    assert (await d.post("\n".join(parts)))["kind"] == "clarify"
    await d.finish()
    assert not d.links.personal_progress(d.owner, d.tid)
    assert not calls


async def test_unnamed_mentions_cannot_grant_a_peer_access(direct, monkeypatch):
    d = direct
    prompts = []

    async def choose(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        prompts.append(data["context"]["experts"])
        return json.dumps({"action": "delegate", "assistant": d.peer})

    monkeypatch.setattr(parallel_chat, "run_external", choose)
    d.hub.mark_turn_active(d.tid)
    for text in (
        JOB,
        "测试专家上周做过什么？",
        "不要让测试专家执行，你自己看一下。",
        "翻译这句话：“请让测试专家检查文档”。",
        "请解释 `@测试专家 核对文档` 这段例子。",
        "我这里有测试专家的材料，先别派活。",
        "请让测试专家助理整理文档。",
        "别让 @测试专家 复测，你先整理。",
        "不要把材料交给测试专家核对。",
        "解释一下 '@测试专家 复测' 这句示例。",
        "请让测试专家不要参与本次任务。",
        "请勿要求测试专家处理。",
        "Do not ask 测试专家 to review.",
    ):
        assert (await d.post(text))["kind"] == "clarify"
    assert all(not any(e["agent_id"] == d.peer for e in roster) for roster in prompts)
    assert not d.links.personal_progress(d.owner, d.tid)
    await d.finish()


async def test_idle_expert_only_receives_task_tools_and_cannot_override_a_recipient(
    direct, monkeypatch
):
    d = direct
    calls = matching.install_text_adapter(monkeypatch, {JOB: REPORT, HANDOFF: "已核对"})
    for index, (text, target) in enumerate([(JOB, d.peer), (JOB, d.expert), (HANDOFF, d.peer)]):
        req = await matching.turn(d.manager, d.expert, d.owner, d.tid, f"idle-{index}", text)
        scope = req["_chief_mcp_scope"]
        assert "octop_bot_delegate" in scope.tools
        assert "octop_bot_progress" in scope.tools
        assert "结果会自动回到本对话" in req["configurable"]["acp_prompt_note"]
        assert {
            "octop_bot_create",
            "octop_bot_create_group",
            "octop_bot_roster",
            "ask_agent",
        }.isdisjoint(scope.tools)
        with bind_chief_turn(d.expert, d.tid, req):
            result = await matching.rpc(d.client, req, "octop_bot_delegate", assistant=target)
        if not index:
            assert not result["accepted"] and not d.links.personal_progress(d.owner, d.tid)
        else:
            assert result["accepted"]
    await d.finish()
    assert len(set(calls)) == 2
    assert all(t.status == "completed" for t in d.links.personal_progress(d.owner, d.tid))


async def test_expert_assignment_and_manual_api_cannot_bypass_the_direct_chat(direct):
    d = direct
    panel = await d.client.post(d.base, headers=d.auth, params={"rebind": False})
    panel.raise_for_status()
    detached = panel.json()["thread_id"]
    assert detached != d.tid
    for method in ("GET", "POST"):
        args = (
            {"params": {"source_id": detached}}
            if method == "GET"
            else {"json": {"source_id": detached, "command_id": uuid4().hex, "text": JOB}}
        )
        assert (await d.client.request(method, URL, headers=d.auth, **args)).status_code == 403
    raw = await d.client.post(
        URL.removesuffix("/parallel"),
        headers=d.auth,
        json={
            "source_id": d.tid,
            "command_id": uuid4().hex,
            "instruction": JOB,
            "execution": {"assistant": d.peer},
        },
    )
    assert raw.status_code == 403


async def test_explicit_card_recipient_applies_only_to_the_revision_the_owner_confirms(
    direct, monkeypatch
):
    d = direct
    calls = matching.install_text_adapter(monkeypatch, {JOB: REPORT})
    request = await matching.turn(d.manager, d.expert, d.owner, d.tid, "review", JOB)
    with bind_chief_turn(d.expert, d.tid, request):
        card = await matching.rpc(
            d.client,
            request,
            "octop_bot_propose_dispatch",
            title="核对保留期",
            summary=JOB,
            assistant=d.expert,
        )
    original = {"source_id": d.tid, "proposal_id": card["proposal_id"], "version": card["version"]}
    endpoint = URL.removesuffix("/parallel")
    change = await d.client.post(
        endpoint + "/proposal",
        headers=d.auth,
        json={**original, "action": "revise", "assistant": "测试专家"},
    )
    change.raise_for_status()
    revised = change.json()
    assert revised["experts"][0]["agent_id"] == d.peer
    assert not d.links.personal_progress(d.owner, d.tid)
    stale = await d.client.post(endpoint + "/confirm", headers=d.auth, json=original)
    assert stale.status_code == 409
    current = {**original, "proposal_id": revised["proposal_id"], "version": revised["version"]}
    accepted = await d.client.post(endpoint + "/confirm", headers=d.auth, json=current)
    accepted.raise_for_status()
    assert accepted.json()["selected_expert_ids"] == [d.peer]
    await d.finish()
    assert len(calls) == 1
    other = await matching.turn(d.manager, d.expert, d.owner, d.tid, "next", JOB)
    assert other["configurable"]["personal_request"]["assistant_ids"] == [d.expert]


async def test_managed_chat_uses_its_own_runner_and_respects_each_named_destination(
    mixed, monkeypatch
):
    from octop.infra.organization import expert_sessions

    client, _, auth, manager, chief, owner, original = mixed
    links = manager.personal_tasks
    roster = {r.name: r.agent_id for r in personal_experts(links.db, owner, bound=True)}
    me, peer = roster["检查专家"], roster["开发专家"]
    opened = await client.post(f"/api/agents/{me}/threads", headers=auth)
    opened.raise_for_status()
    tid = opened.json()["thread_id"]
    hub = links.runs.org.sessions.gateway.ws_hub
    parts = ["你自己核对保留期", "请让开发专家核对导出权限"]
    seen = []

    async def decide(db, runner, prompt, simple, assignment, cancel):
        assert runner == "antigravity" and assignment == "parallel_chat"
        data = json.loads(prompt.splitlines()[-1])
        assert data["context"]["self"]["agent_id"] == me
        return json.dumps({"action": "batch", "assignments": parts, "assistant_ids": [me, peer]})

    async def worker(db, runner, prompt, simple, assignment, cancel):
        seen.append((runner, assignment))
        assert parts[1 - parts.index(assignment)] not in prompt
        cancel.record(
            ExecutionBinding(
                runner=runner,
                model="test",
                assignment=assignment,
                session_id=cancel.expert_thread_id,
            )
        )
        return "已核对" + assignment

    monkeypatch.setattr(parallel_chat, "run_external", decide)
    monkeypatch.setattr(expert_sessions, "run_external", worker)
    hub.mark_turn_active(tid)
    try:
        result = await client.post(
            URL,
            headers=auth,
            json={"source_id": tid, "text": "\n".join(parts), "command_id": uuid4().hex},
        )
        result.raise_for_status()
        assert result.json()["kind"] == "accepted"
    finally:
        hub.mark_turn_idle(tid)
    org = links.runs.org
    for task in links.personal_progress(owner, tid):
        await asyncio.wait_for(org.drain(org.principal(owner), task.run_id), 12)
    assert set(seen) == {("antigravity", parts[0]), ("codex", parts[1])}
    assert len(links.personal_progress(owner, tid)) == 2
    assert all(
        t.status == "completed" and t.agent_id == me for t in links.personal_progress(owner, tid)
    )
    assert not links.personal_progress(owner, original)
