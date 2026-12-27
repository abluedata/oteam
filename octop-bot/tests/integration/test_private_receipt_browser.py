"""Compiled interface and isolated local backend, with a deterministic managed expert."""

from __future__ import annotations

import os
import re
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from tests.integration import test_private_matching_handoff as matching
from tests.integration.test_chat_switch_browser import dashboard

private_match = matching.private_match
pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


async def shot(page, tag):
    if target := os.getenv("OTEAM_RECEIPT_EVIDENCE"):
        folder = Path(target)
        folder.mkdir(parents=True, exist_ok=True)
        await page.screenshot(path=folder / (tag + ".png"), animations="disabled")


async def test_identical_receipts_and_archive_across_browsers(private_match, monkeypatch):
    from playwright.async_api import expect

    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    first = matching.REQUEST
    second = first.replace("7天", "9天")
    answer = "已完成指定文档的核对，建议确认保留期限。"
    followup = "只续做我选中的这份，列出期限。"
    result = "已按所选文档核对，保留期限由七天变为三十天。"
    calls = matching.install_text_adapter(
        monkeypatch, {first: answer, second: answer, followup: result}
    )
    for i, text in enumerate([first, second]):
        assert (
            await matching.confirmed_text_handoff(private_match, f"compare-{i}", text, i) == answer
        )
    newer, older = tasks.personal_progress(owner, tid)
    assert older.source_message_id == "compare-0"
    msg = f"handoff:{older.run_id}:1:1"
    route = f"/chat/{chief}/{tid}"
    async with dashboard(client, auth) as (page, box, sent):
        page.set_default_timeout(13000)
        await page.set_viewport_size({"width": 1512, "height": 940})
        try:
            await page.goto(route, wait_until="domcontentloaded")
            bubble = page.locator(f'[data-message-id="{msg}"]:visible').first
            await expect(bubble).to_be_visible(timeout=18000)
            await expect(box).to_be_enabled()
            await box.fill("主对话的草稿保留在这里")
            await bubble.hover()
            quote = bubble.get_by_role("button", name="引用回复")
            await expect(quote).to_be_enabled()
            await quote.click()
            pane = page.get_by_test_id("handoff-pane")
            await expect(pane.get_by_test_id("quoted-receipt")).to_contain_text(answer)
            await shot(page, "receipt-source")
            reply = pane.get_by_role("textbox")
            await reply.fill(followup)
            async with page.expect_response(
                lambda r: (
                    urlsplit(r.url).path.endswith("/chat-coordination/continue")
                    and r.request.method == "POST"
                )
            ) as pending:
                await reply.press("Enter")
            response = await pending.value
            assert response.status == 200
            body = response.request.post_data_json
            assert body["task_id"] == older.group_id and body["expert_id"] == active
            assert body["quote"] == {"link_id": older.link_id, "message_id": msg}
            assert body["text"] == followup and not sent
            await expect(box).to_have_value("主对话的草稿保留在这里")
            child = await response.json()
            org = tasks.runs.org
            snap = await org.drain(org.principal(owner), child["run_id"])
            assert snap.status == "completed" and len(calls) == 3
            latest, other, root = tasks.personal_progress(owner, tid)
            assert (
                latest.parent_task_id == root.group_id == older.group_id
                and other.group_id == newer.group_id
            )
            await page.get_by_role("button", name="任务队列", exact=True).click()
            row = (
                page.get_by_test_id("queue-task")
                .filter(has_text=re.compile(r"2\s*轮"))
                .locator("..")
            )
            archive = row.get_by_role("button", name=re.compile("^归档 "))
            await expect(archive).to_be_enabled(timeout=20000)
            async with page.expect_response(
                lambda r: (
                    urlsplit(r.url).path.endswith("/chat-coordination/archive")
                    and r.request.method == "POST"
                )
            ) as pending:
                await archive.click()
            assert (await pending.value).status == 200
            assert [item.group_id for item in tasks.personal_progress(owner, tid)] == [
                newer.group_id
            ]
            await expect(page.get_by_test_id("queue-task")).to_have_count(1)
            await shot(page, "receipt-archive")
        except Exception:
            await shot(page, "receipt-diagnostic")
            raise
    # Start a new browser context with the same account but no per-device queue state.
    async with dashboard(client, auth) as (page, box, _):
        page.set_default_timeout(14000)
        await page.set_viewport_size({"width": 1440, "height": 900})
        try:
            await page.goto(route, wait_until="domcontentloaded")
            await expect(box).to_be_enabled(timeout=18000)
            await page.get_by_role("button", name="任务队列", exact=True).click()
            await page.get_by_role("button", name=re.compile(r"归档记录\s*1")).click()
            await expect(
                page.get_by_test_id("queue-task").filter(has_text=re.compile(r"2\s*轮"))
            ).to_be_visible()
            await shot(page, "receipt-new-browser")
            async with page.expect_response(
                lambda r: (
                    urlsplit(r.url).path.endswith("/chat-coordination/archive")
                    and r.request.method == "POST"
                )
            ) as pending:
                await page.get_by_role("button", name=re.compile("^恢复 ")).click()
            assert (await pending.value).status == 200
            assert [item.group_id for item in tasks.personal_progress(owner, tid)] == [
                latest.group_id,
                newer.group_id,
                older.group_id,
            ]
        except Exception:
            await shot(page, "receipt-diagnostic-2")
            raise
