"""Review real draft revisions from a projected chief tool receipt before dispatch."""

from __future__ import annotations

import json
import os
from urllib.parse import urlsplit

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.manager import AgentCreateSpec
from octop.infra.db.repos.thread_messages import ThreadMessageRepo
from octop.infra.gateway.process.message_keys import AUTHOR_USER_ID_KEY
from octop.infra.history.projection import message_inputs
from tests.integration import test_private_matching_handoff as matching
from tests.integration.test_chat_switch_browser import dashboard
from tests.integration.test_private_receipt_browser import shot

private_match = matching.private_match
pytestmark = pytest.mark.skipif(
    not os.environ.get("OTEAM_CHAT_BROWSER"), reason="build dashboard and set OTEAM_CHAT_BROWSER"
)


@pytest.mark.parametrize("stop", [True, False], ids=["cancel", "revise"])
async def test_pending_card_after_reload(private_match, monkeypatch, stop):
    from playwright.async_api import expect

    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    edit = "核对给定的两条需求，只说明冲突。A 规定仅管理员导出，B 规定全员可导出。"
    calls = matching.install_text_adapter(monkeypatch, {edit: "两条导出要求存在冲突。"})
    replacement = await manager.create(AgentCreateSpec(user_id=owner, name="需求核对专家"))
    mid = "original-source"
    req = await matching.turn(manager, chief, owner, tid, mid, matching.REQUEST)
    tool = "octop_bot_propose_dispatch"
    args = {"assistant": active, "title": "核对导出要求", "summary": matching.REQUEST}
    with bind_chief_turn(chief, tid, req):
        card = await matching.rpc(client, req, tool, **args)
    assert card["type"] == "dispatch_proposal"
    messages = await manager.get_agent(chief).aappend_messages(
        tid,
        [
            HumanMessage(
                content=matching.REQUEST, id=mid, additional_kwargs={AUTHOR_USER_ID_KEY: owner}
            ),
            AIMessage(
                content="",
                id="tool-start",
                tool_calls=[{"name": tool, "id": "proposal-call", "args": args}],
            ),
            ToolMessage(
                content=json.dumps(card, ensure_ascii=False),
                id="proposal",
                tool_call_id="proposal-call",
                name=tool,
            ),
            AIMessage(content="请确认派活草案。", id="proposal-end"),
        ],
    )
    ThreadMessageRepo(tasks.db).append_if_ready(
        tid, message_inputs(messages, dedupe_missing_ids=True)
    )

    def posted(action):
        return lambda r: (
            r.request.method == "POST"
            and urlsplit(r.url).path.endswith("/chat-coordination/" + action)
        )

    async with dashboard(client, auth) as (page, _, sent):
        page.set_default_timeout(11000)
        await page.set_viewport_size({"width": 1440, "height": 960})
        try:
            await page.goto(f"/chat/{chief}/{tid}", wait_until="domcontentloaded")
            region = page.get_by_role("region", name="派活确认草案")
            edit_btn = region.get_by_role("button", name="修改或补充")
            await expect(edit_btn).to_be_enabled(timeout=17500)
            if stop:
                await region.get_by_role("button", name="先不执行").click()
                await expect(page.get_by_text("已取消本次草案")).to_be_visible()
            else:
                await edit_btn.click()
                await region.get_by_label("修改或补充要求").fill(edit)
                await region.get_by_label("改派给").fill("需求核对专家")
                async with page.expect_response(posted("proposal")) as pending:
                    await region.get_by_role("button", name="更新草案").click()
                resp = await pending.value
                assert resp.status == 200
                changed = await resp.json()
                assert changed["version"] == card["version"] + 1
                assert changed["experts"][0]["agent_id"] == replacement.agent_id
                assert changed["proposal_id"] != card["proposal_id"]
                await expect(region).to_contain_text(edit)
            assert not calls and not sent and not tasks.personal_progress(owner, tid)
            await page.reload(wait_until="domcontentloaded")
            if stop:
                await expect(page.get_by_text("已取消本次草案")).to_be_visible(timeout=16000)
                assert not calls and not sent and not tasks.personal_progress(owner, tid)
                return
            await expect(region).to_contain_text(edit, timeout=16000)
            await expect(region).to_contain_text("需求核对专家")
            await shot(page, "dispatch-reloaded")
            async with page.expect_response(posted("confirm")) as pending:
                await region.get_by_role("button", name="确认派活", exact=True).click()
            resp = await pending.value
            assert (
                resp.status == 200
                and resp.request.post_data_json["proposal_id"] == changed["proposal_id"]
            )
            org = tasks.runs.org
            snap = await org.drain(org.principal(owner), (await resp.json())["run_id"])
            assert snap.status == "completed" and len(calls) == 1 and not sent
            [item] = tasks.personal_progress(owner, tid)
            assert item.selected_expert_ids == [replacement.agent_id] and item.request_text == edit
        except Exception:
            await shot(page, f"dispatch-diagnostic-{stop}")
            raise
