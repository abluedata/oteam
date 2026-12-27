"""Opt-in browser regression against the built client, a real socket and local test adapters."""

import asyncio
import json
import os

import pytest
from langchain_core.messages import AIMessage

from octop.infra.organization import parallel_chat
from tests.integration import test_private_matching_handoff as matching
from tests.integration.test_chat_switch_browser import dashboard

private_match = matching.private_match
pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


async def test_open_chief_can_answer_and_delegate_without_cancelling_or_autoqueuing(
    private_match, monkeypatch
):
    from playwright.async_api import expect

    client, auth, manager, chief, owner, tid, expert = private_match
    gateway = manager.personal_tasks.runs.org.sessions.gateway
    release = asyncio.Event()
    decisions = []
    question = "能解释一下并行的含义吗？"
    answer = "多件事可以同时处理。"
    job = "另开一个任务，请文档专家整理验收清单"
    vague, ask = "那个也加上", "要补充哪条任务？"
    report = "验收清单已整理好。"
    calls = matching.install_text_adapter(monkeypatch, {job: report})
    original = "当前工作还在进行"

    async def stream(request, **kwargs):
        assert request.thread_id == tid
        yield {"type": "token", "node": "agent", "content": original}
        await asyncio.wait_for(release.wait(), 45)
        yield {"type": "token", "node": "agent", "content": "，现已完成。"}
        yield {
            "type": "state_snapshot",
            "data": {"messages": [AIMessage(content=original + "，现已完成。")]},
        }

    async def choose(db, runner, prompt, simple, assignment, cancel):
        query = json.loads(prompt.splitlines()[-1])["request"]
        decisions.append(query)
        if query == question:
            return json.dumps({"action": "answer", "text": answer})
        if query == vague:
            return json.dumps({"action": "clarify", "text": ask})
        assert query == job
        return json.dumps({"action": "delegate", "assistant": expert})

    monkeypatch.setattr(manager.get_agent(chief), "stream", stream)
    monkeypatch.setattr(gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    monkeypatch.setattr(parallel_chat, "run_external", choose)
    async with dashboard(client, auth) as (page, box, sent):
        page.set_default_timeout(12000)
        await page.goto(f"/chat/{chief}/{tid}", wait_until="domcontentloaded")
        await expect(box).to_be_enabled()
        await box.fill("先等我补充")
        await box.press("Enter")
        try:
            await expect(page.get_by_text(original, exact=True).last).to_be_visible()
            await box.fill(question)
            await expect(page.get_by_role("button", name="并行发送")).to_be_visible()
            await box.press("Enter")
            await expect(page.get_by_text(answer, exact=True)).to_be_visible()
            await box.fill(job)
            await page.get_by_role("button", name="并行发送").click()
            await expect(
                page.get_by_text("任务已受理，进度会回到这条对话。", exact=True)
            ).to_be_visible()
            await expect(page.get_by_role("list", name="排队中的消息")).to_have_count(0)
            await box.fill(vague)
            await box.press("Enter")
            await expect(page.get_by_text(ask, exact=True)).to_be_visible()
            for legacy in ("派活：整理验收清单", "/delegate 整理验收清单"):
                await box.fill(legacy)
                await expect(page.get_by_role("button", name="发送", exact=True)).to_be_visible()
                await expect(page.get_by_role("button", name="排队", exact=True)).to_have_count(0)
            assert gateway.ws_hub.is_turn_active(tid)
            await box.fill("手动等上一轮")
            await page.get_by_role("button", name="排队", exact=True).click()
            await expect(page.get_by_role("list", name="排队中的消息")).to_be_visible()
            await page.get_by_role("button", name="取回编辑").click()
            await expect(box).to_have_value("手动等上一轮")
            await page.reload(wait_until="domcontentloaded")
            await expect(page.get_by_text(answer, exact=True)).to_be_visible(timeout=4500)
            await expect(page.get_by_text(ask, exact=True)).to_be_visible()
            await expect(page.get_by_text(job, exact=True)).to_have_count(1)
            assert gateway.ws_hub.is_turn_active(tid)
            assert decisions == [question, job, vague] and len(sent) == 1
        finally:
            release.set()

        await expect(page.get_by_text(report, exact=True).last).to_be_visible(timeout=18000)
        await expect(page.get_by_text(answer, exact=True)).to_have_count(1)
        await expect(page.get_by_text("小o 发来提醒", exact=True)).to_have_count(0)
        assert len(calls) == 1 and len(sent) == 1
        [item] = manager.personal_tasks.personal_progress(owner, tid)
        assert item.source_id == tid and item.status == "completed"
        await page.reload(wait_until="domcontentloaded")
        await expect(page.get_by_text(answer, exact=True)).to_be_visible()
        await expect(page.get_by_text(answer, exact=True)).to_have_count(1)
        await expect(page.get_by_text(report, exact=True).last).to_be_visible()
        await expect(page.get_by_text(ask, exact=True)).to_be_visible()
