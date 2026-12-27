"""Route an inline list with distinct recipients through actual private MCP tools."""

import asyncio

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.manager import AgentCreateSpec
from tests.integration import test_private_matching_handoff as matching

private_match = matching.private_match


@pytest.mark.parametrize("multiline", [False, True])
async def test_parallel_private_deliveries_bind_independent_sessions(
    private_match, monkeypatch, multiline
):
    client, _, manager, chief, owner, tid, doc = private_match
    eng = (await manager.create(AgentCreateSpec(user_id=owner, name="工程专家"))).agent_id
    body = ["请派工程专家计算 37×19", "请派功能文档梳理专家给出验收条件"]
    prefix, suffix = ("", "") if multiline else ("分开派发。", "。限40字。")
    request = prefix + ("\n" if multiline else "；").join(body) + suffix
    jobs = [prefix + x + suffix for x in body]
    calls = matching.install_text_adapter(
        monkeypatch, dict(zip(jobs, ["703", "提交后只读"], strict=True))
    )
    req = await matching.turn(manager, chief, owner, tid, "independent", request)
    with bind_chief_turn(chief, tid, req):
        args = {"assistant_ids": [eng, doc], "assignments": body}
        accepted = await matching.rpc(client, req, "octop_bot_delegate", **args)
        assert accepted["accepted"], accepted
        again = await matching.rpc(client, req, "octop_bot_delegate", **args)
        assert again["task_ids"] == accepted["task_ids"]
    tasks = manager.personal_tasks
    org = tasks.runs.org
    items = tasks.personal_progress(owner, tid)
    assert len(items) == 2
    for item in items:
        snap = await asyncio.wait_for(org.drain(org.principal(owner), item.run_id), 20)
        assert snap.status == "completed"
    assert {i.request_text: i.selected_expert_ids for i in items} == {
        jobs[0]: [eng],
        jobs[1]: [doc],
    }
    assert len(set(calls)) == len(calls) == 2
    assert all(i.delivery_status == "appended" for i in tasks.personal_progress(owner, tid))
