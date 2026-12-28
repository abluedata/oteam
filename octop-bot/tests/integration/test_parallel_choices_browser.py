"""A busy user can pick a task after a reload without replaying the message."""

import asyncio
import json
import os

import pytest
from langchain_core.messages import AIMessage

from octop.infra.organization import parallel_chat
from tests.integration import test_parallel_choices as choices
from tests.integration.test_chat_switch_browser import dashboard

private_match = choices.private_match
direct = choices.direct
pair = choices.pair

pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


async def test_refresh_during_revision_does_not_claim_the_change_failed(direct, monkeypatch):
    from playwright.async_api import expect

    d = direct
    gateway = d.links.runs.org.sessions.gateway
    start, change = "起草验收清单", "这份清单改成需求稿"
    calls = []
    deciding, decide, release = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def stream(request, **kwargs):
        calls.append(request.messages[-1].content)
        draft = "正在起草" if len(calls) == 1 else "已改成需求稿"
        yield {"type": "token", "node": "agent", "content": draft}
        if len(calls) == 1:
            await asyncio.wait_for(release.wait(), 45)
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content=draft)]}}

    async def route(db, runner, prompt, simple, assignment, cancel):
        assert json.loads(prompt.splitlines()[-1])["request"] == change
        deciding.set()
        await asyncio.wait_for(decide.wait(), 35)
        return '{"action":"steer"}'

    monkeypatch.setattr(d.manager.get_agent(d.expert), "stream", stream)
    monkeypatch.setattr(gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    monkeypatch.setattr(parallel_chat, "run_external", route)
    async with dashboard(d.client, d.auth) as (page, box, sent):
        await page.goto(f"/chat/{d.expert}/{d.tid}", wait_until="domcontentloaded")
        await expect(box).to_be_enabled()
        await box.fill(start)
        await box.press("Enter")
        pending = page.get_by_text("正在处理这条消息…", exact=True)
        failure = page.get_by_text("未收到回执", exact=False)
        try:
            await expect(page.get_by_text("正在起草", exact=True).last).to_be_visible()
            await box.fill(change)
            await box.press("Enter")
            await asyncio.wait_for(deciding.wait(), 8)
            await page.reload(wait_until="domcontentloaded")
            await expect(pending).to_be_visible()
            decide.set()
            await expect(pending).to_have_count(0)
            await expect(failure).to_have_count(0)
            assert calls == [start] and gateway.steer.has_pending(d.tid)
        finally:
            decide.set()
            release.set()
        await expect(page.get_by_text("已改成需求稿", exact=True).last).to_be_visible(timeout=15000)
        await page.reload(wait_until="domcontentloaded")
        await expect(page.get_by_text(change, exact=True)).to_have_count(1)
        await expect(failure).to_have_count(0)
        assert calls == [start, change] and len(sent) == 1
        assert not d.links.personal_progress(d.owner, d.tid)


async def test_card_keeps_source_and_edits_only_the_picked_task(pair, monkeypatch):
    from playwright.async_api import expect

    d = pair
    release = asyncio.Event()
    start = "后台正在编写验收计划"
    gateway = d.links.runs.org.sessions.gateway

    async def stream(request, **kwargs):
        yield {"type": "token", "node": "agent", "content": start}
        await asyncio.wait_for(release.wait(), 45)
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="完成计划")]}}

    monkeypatch.setattr(d.manager.get_agent(d.expert), "stream", stream)
    monkeypatch.setattr(gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    async with dashboard(d.client, d.auth) as (page, box, sent):
        page.set_default_timeout(10000)
        await page.goto(f"/chat/{d.expert}/{d.tid}", wait_until="domcontentloaded")
        await expect(box).to_be_enabled()
        await box.fill("做一份验收计划")
        await box.press("Enter")
        card = page.locator("[data-task-choice]")
        try:
            await expect(page.get_by_text(start, exact=True).last).to_be_visible()
            await box.fill(choices.VAGUE)
            await box.press("Enter")
            await expect(card).to_be_visible(timeout=10000)
            await expect(card.get_by_role("radio")).to_have_count(2)
            await expect(card.get_by_role("button", name="发给选中任务")).to_be_disabled()
            await expect(card.get_by_role("textbox")).to_have_value(choices.VAGUE)
            await page.reload(wait_until="domcontentloaded")
            await expect(card).to_have_count(1)
            assert len(d.links.personal_progress(d.owner, d.tid)) == 2
        finally:
            release.set()
        await d.finish()
        await page.reload(wait_until="domcontentloaded")
        await expect(card).to_be_visible()
        target = next(i for i in d.items if i.request_text == choices.B)
        await card.get_by_text(target.title, exact=True).click()
        await card.get_by_role("textbox").fill(choices.CHANGE)
        await card.get_by_role("button", name="发给选中任务").click()
        await expect(page.get_by_text("已发给选中任务", exact=False).last).to_be_visible()
        await d.finish()
        await page.reload(wait_until="domcontentloaded")
        await expect(page.get_by_text("已发给选中任务", exact=False).last).to_be_visible()
        await expect(card).to_have_count(0)
        tasks = d.links.personal_progress(d.owner, d.tid)
        assert len(tasks) == 3
        child = next(t for t in tasks if t.parent_task_id)
        assert child.parent_task_id == target.group_id and child.request_text == choices.CHANGE
        assert len(sent) == 1


@pytest.mark.parametrize("chief", [True, False])
async def test_busy_input_keeps_4001_chars_and_the_uploaded_txt(direct, monkeypatch, chief):
    from playwright.async_api import expect

    d = direct
    agent, tid = (d.chief, d.original) if chief else (d.expert, d.tid)
    processor = d.links.runs.org.sessions.gateway.processor
    release = asyncio.Event()
    original = "正在生成订单清单"
    body = "订" * 3997 + "最终标记"
    calls = []

    async def stream(request, **kwargs):
        yield {"type": "token", "node": "agent", "content": original}
        await asyncio.wait_for(release.wait(), 45)
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="清单已完成")]}}

    async def route(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        calls.append(data["request"])
        if "txt_material" in data:
            assert data["txt_material"] == "订单文件保留 37 天"
            return "附件规定 37 天"
        if data["request"] == body:
            return json.dumps({"action": "answer", "text": "收到最终标记"})
        assert data["context"]["text_filename"] == "policy.txt"
        return '{"action":"answer","text":"see file"}'

    monkeypatch.setattr(d.manager.get_agent(agent), "stream", stream)
    monkeypatch.setattr(processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    monkeypatch.setattr(parallel_chat, "run_external", route)
    async with dashboard(d.client, d.auth) as (page, box, sent):
        await page.goto(f"/chat/{agent}/{tid}", wait_until="domcontentloaded")
        await expect(box).to_be_enabled()
        await box.fill("请写清单")
        await box.press("Enter")
        try:
            await expect(page.get_by_text(original, exact=True).last).to_be_visible()
            await box.fill(body)
            await box.press("Enter")
            await expect(page.get_by_text("收到最终标记", exact=True).last).to_be_visible()
            question = "附件中保留多少天？"
            await box.fill(question)
            files = page.locator("input[type=file][multiple]:not([webkitdirectory])")
            await files.first.set_input_files(
                {
                    "name": "policy.txt",
                    "mimeType": "text/plain",
                    "buffer": "订单文件保留 37 天".encode(),
                }
            )
            await expect(page.get_by_text("policy.txt", exact=True).last).to_be_visible()
            await page.get_by_role("button", name="并行发送", exact=True).click()
            await expect(page.get_by_text("附件规定 37 天", exact=True).last).to_be_visible()
            await expect(page.get_by_role("list", name="排队中的消息")).to_have_count(0)
            await page.reload(wait_until="domcontentloaded")
            await expect(page.get_by_text("附件规定 37 天", exact=True)).to_have_count(1)
            await expect(page.get_by_text("policy.txt", exact=True).last).to_be_visible()
            assert calls == [body, question, question] and d.hub.is_turn_active(tid)
            assert len(sent) == 1
        finally:
            release.set()
        async with asyncio.timeout(10):
            while d.hub.is_turn_active(tid):
                await asyncio.sleep(0.05)
