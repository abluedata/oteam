"""Direct chats with two managed experts and isolated execution histories."""

import asyncio
import json

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.settings.execution_engine import set_external_execution_engine
from octop.infra.organization import execution, expert_sessions
from octop.infra.organization.personal_experts import assigned_expert, personal_experts
from octop.infra.run_control import ControlError
from octop.infra.run_control.contracts import ExecutionBinding
from tests.integration.test_private_matching_handoff import managed_chat, rpc, turn

REQUEST = "虚构餐券两张，每人限领一张，三人同时抢。请开发专家和检查专家分头把关，最后汇总。"
ANSWERS = {"codex": "用事务锁防止超发", "antigravity": "核对两人成功一人失败"}


@pytest.fixture
async def mixed(tmp_path, monkeypatch):
    async with managed_chat(tmp_path, monkeypatch) as env:
        client, server, auth, manager, chief, owner, tid = env
        set_external_execution_engine(server.services.settings_repo, "codex", activated_by=owner)
        await manager.on_execution_engine_changed()
        repo = server.services.agent_repo
        for row in repo.list_by_user(owner):
            if row.agent_id != chief:
                repo.set_enabled(row.agent_id, False)
        runners = manager.acp_settings.load_runners(owner)
        for runner in ANSWERS:
            runners[runner]["enabled"] = True
        manager.acp_settings.save_runners(owner, runners)
        for runner, name in (("codex", "开发专家"), ("antigravity", "检查专家")):
            work = tmp_path / runner
            work.mkdir()
            response = await client.post(
                "/api/managed-agents",
                headers=auth,
                json={"name": name, "runner": runner, "workspace_dir": str(work)},
            )
            response.raise_for_status()
        yield client, server, auth, manager, chief, owner, tid


@pytest.mark.parametrize("failure", [False, True])
@pytest.mark.parametrize("from_expert", [False, True])
async def test_private_mcp_delegates_in_parallel_and_reports_back(
    mixed, failure, from_expert, monkeypatch
):
    client, _, auth, manager, chief, owner, tid = mixed
    tasks = manager.personal_tasks
    entered, calls = set(), []
    both = asyncio.Event()

    async def external(db, runner, prompt, simple, assignment, cancel):
        assert cancel.workspace is None
        sid = cancel.expert_thread_id
        calls.append((runner, sid))
        cancel.record(
            ExecutionBinding(
                runner=runner,
                model="test",
                assignment=assignment,
                session_id=sid or f"acp-{len(calls)}",
            )
        )
        if sid:
            assert sid.startswith("thr_") and REQUEST in prompt
            assert assignment == {"codex": "给防超发方案", "antigravity": "给验证要点"}[runner]
            entered.add(runner)
            if entered == set(ANSWERS):
                both.set()
            await asyncio.wait_for(both.wait(), 5)
            if failure and runner == "antigravity":
                raise ControlError("external_region_unsupported")
            return ANSWERS[runner]
        assert runner == "codex"
        data = json.loads(prompt.splitlines()[-1])
        if "experts" in data:
            slots = {r["name"]: r["expert"] for r in data["experts"]}
            return json.dumps(
                {
                    "tasks": [
                        {"role": "executor", "expert": slots["开发专家"], "task": "给防超发方案"},
                        {"role": "checker", "expert": slots["检查专家"], "task": "给验证要点"},
                    ]
                }
            )
        assert all(answer in prompt for answer in ANSWERS.values())
        return "两份结果都已核对"

    monkeypatch.setattr(execution, "run_external", external)
    monkeypatch.setattr(expert_sessions, "run_external", external)
    roster = {e.name: e.agent_id for e in personal_experts(tasks.db, owner, bound=True)}
    ids = [roster["开发专家"], roster["检查专家"]]
    original = tid
    source = ids[1] if from_expert else chief
    if from_expert:
        opened = await client.post(f"/api/agents/{source}/threads", headers=auth)
        opened.raise_for_status()
        tid = opened.json()["thread_id"]
    req = await turn(manager, source, owner, tid, "mix", REQUEST)
    assert set(req["configurable"]["personal_request"]["assistant_ids"]) == set(ids)
    assert all(aid in req["configurable"]["acp_prompt_note"] for aid in ids)
    with bind_chief_turn(source, tid, req):
        body = await rpc(
            client,
            req,
            "octop_bot_propose_dispatch",
            title="餐券规则",
            summary="两名专家分别分析并汇总",
            collaboration="team",
            assistant_ids=ids,
        )
        assert body["type"] == "dispatch_proposal"
        assert [expert["agent_id"] for expert in body["experts"]] == ids
        assert not tasks.personal_progress(owner, tid) and not calls
    response = await client.post(
        "/api/organization/chat-coordination/confirm",
        headers=auth,
        json={"source_id": tid, "proposal_id": body["proposal_id"], "version": body["version"]},
    )
    assert response.status_code == 200, response.text
    org = tasks.runs.org
    [card] = tasks.personal_progress(owner, tid)
    snap = await asyncio.wait_for(org.drain(org.principal(owner), card.run_id), 15)
    assert snap.status == ("failed" if failure else "completed")
    [card] = tasks.personal_progress(owner, tid)
    assert card.external_runners == ["codex", "antigravity"]
    assert [runner for runner, sid in calls if not sid] == ["codex"] * (1 if failure else 2)
    experts = [s for s in card.execution_steps if s.expert_name]
    assert {s.expert_name: s.runner for s in experts} == {
        "开发专家": "codex",
        "检查专家": "antigravity",
    }
    assert len({tid, *(s.session_id for s in experts)}) == 3

    async def history(agent, thread):
        resp = await client.get(f"/api/agents/{agent}/threads/{thread}/history", headers=auth)
        resp.raise_for_status()
        return resp.json()["messages"]

    for step in experts:
        messages = await history(step.agent, step.session_id)
        assert [m["role"] for m in messages] == ["user", "assistant"]
        if failure and step.runner == "antigravity":
            assert step.error == "external_region_unsupported"
        else:
            assert messages[1]["content"][0]["text"] == ANSWERS[step.runner]
    if from_expert:
        assert not await history(chief, original)
        assert not tasks.personal_progress(owner, original)
    [report] = await history(source, tid)
    text = report["content"][0]["text"]
    if failure:
        assert ANSWERS["codex"] in text and ANSWERS["antigravity"] not in text
        assert "地区" in text or "region" in text.lower()
    else:
        assert text == "两份结果都已核对"


async def test_managed_experts_require_unchanged_account_and_private_text_mode(mixed):
    _, server, _, manager, _, owner, _ = mixed
    db = server.services.db
    assert not personal_experts(db, owner)
    refs = personal_experts(db, owner, bound=True)
    original = next(r for r in refs if r.runner == "antigravity")
    runners = manager.acp_settings.load_runners(owner)
    runners["antigravity"]["enabled"] = False
    manager.acp_settings.save_runners(owner, runners)
    assert [r.runner for r in personal_experts(db, owner, bound=True)] == ["codex"]
    with pytest.raises(ControlError, match="expert_unavailable"):
        assigned_expert(db, owner, original)
