"""Real dashboard and socket, deterministic routing and worker barriers. Opt in with OTEAM_CHAT_BROWSER."""

import asyncio
import json
import os
import re

import pytest
from langchain_core.messages import AIMessage

from octop.infra.organization import parallel_chat
from tests.integration import test_expert_parallel as expert
from tests.integration import test_private_matching_handoff as matching
from tests.integration.test_chat_switch_browser import dashboard

private_match = matching.private_match
direct = expert.direct
pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


async def test_direct_conversation_runs_two_jobs_reloads_and_continues_the_named_one(
    direct, monkeypatch
):
    from playwright.async_api import expect

    d = direct
    gateway = d.links.runs.org.sessions.gateway
    original = "正在整理订单验收清单"
    question = "保留期从七天改成三十天，多了多少天？"
    named = "@测试专家 单独核对最多一千行的导出上限"
    follow = "刚才那个边界任务再补一条，恰好一千行呢？"
    answers = {
        expert.JOB: expert.REPORT,
        named: "第一千零一行不能导出。",
        follow: "一千行恰好可以导出。",
    }
    calls = matching.install_text_adapter(monkeypatch, answers)
    decisions = []
    release = asyncio.Event()

    async def stream(request, **kwargs):
        assert request.thread_id == d.tid
        yield {"type": "token", "node": "agent", "content": original}
        await asyncio.wait_for(release.wait(), 50)
        yield {
            "type": "state_snapshot",
            "data": {"messages": [AIMessage(content=original + "，现已完成。")]},
        }

    async def decide(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        query = data["request"]
        decisions.append(query)
        assert data["context"]["self"]["agent_id"] == d.expert
        if query == question:
            return json.dumps({"action": "answer", "text": "多了二十三天。"})
        if query == follow:
            [parent] = [r for r in data["context"]["tasks"] if r["executors"] == ["测试专家"]]
            return json.dumps({"action": "reopen", "task_id": parent["task_id"]})
        assert query in (expert.JOB, named)
        return json.dumps(
            {"action": "delegate", "assistant": d.peer if query == named else d.expert}
        )

    monkeypatch.setattr(d.manager.get_agent(d.expert), "stream", stream)
    monkeypatch.setattr(gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    monkeypatch.setattr(parallel_chat, "run_external", decide)
    async with dashboard(d.client, d.auth) as (page, box, sent):
        page.set_default_timeout(12000)
        await page.goto(f"/chat/{d.expert}/{d.tid}", wait_until="domcontentloaded")
        await expect(box).to_be_enabled()
        await box.fill("整理一份验收清单")
        await box.press("Enter")
        try:
            await expect(page.get_by_text(original, exact=True).last).to_be_visible()
            for text in [question, expert.JOB, named]:
                await box.fill(text)
                await page.get_by_role("button", name="并行发送", exact=True).click()
                await expect(box).to_have_value("")
            await expect(page.get_by_text("多了二十三天。", exact=True).last).to_be_visible()
            await expect(page.get_by_role("list", name="排队中的消息")).to_have_count(0)
            async with asyncio.timeout(12):
                while True:
                    items = d.links.personal_progress(d.owner, d.tid)
                    if len(items) == 2 and all(t.status == "completed" for t in items):
                        break
                    await asyncio.sleep(0.05)
            [parent] = [item for item in items if item.selected_expert_ids == [d.peer]]
            await page.reload(wait_until="domcontentloaded")
            await expect(page.get_by_text("多了二十三天。", exact=True)).to_have_count(1)
            await expect(page.get_by_text("相关任务", exact=True)).to_be_visible()
            assert d.hub.is_turn_active(d.tid) and len(sent) == 1
            await box.fill(follow)
            await expect(page.get_by_role("button", name="并行发送")).to_be_visible()
            await box.press("Enter")
            async with asyncio.timeout(12):
                while len(calls) < 3:
                    await asyncio.sleep(0.05)
            assert d.hub.is_turn_active(d.tid)
        finally:
            release.set()

        await expect(page.get_by_text(answers[follow], exact=True).last).to_be_visible(
            timeout=18000
        )
        await page.reload(wait_until="domcontentloaded")
        await expect(page.get_by_text(re.compile("第 2 轮.*点名转交"))).to_be_visible()
        await expect(page.get_by_text(re.compile("第 1 轮.*自行处理"))).to_be_attached()
        await expect(page.get_by_text(re.compile("小o转交|小o 移交"))).to_have_count(0)
        await expect(page.get_by_text("多了二十三天。", exact=True)).to_have_count(1)
        await expect(
            page.get_by_role("region", name="任务卡片").get_by_role("article")
        ).to_have_count(2)
        assert len(sent) == 1 and len(calls) == 3
        assert sorted(decisions) == sorted([question, *answers])
        [child] = [t for t in d.links.personal_progress(d.owner, d.tid) if t.parent_task_id]
        assert child.parent_task_id == parent.group_id and child.selected_expert_ids == [d.peer]
        assert not await d.history(d.chief, d.original)
