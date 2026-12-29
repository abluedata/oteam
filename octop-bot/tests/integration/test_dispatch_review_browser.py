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


async def test_expert_chat_confirms_two_task_folders(app_client, tmp_path, monkeypatch):
    from playwright.async_api import expect

    from octop.infra.agents.middleware.bot_workspace import BotWorkspaceTools
    from octop.infra.agents.middleware.team_file_target import run_assignment_tool
    from octop.infra.workspaces.assignment_copy import current_target
    from octop.infra.workspaces.delegation import authorized_workspaces
    from tests.integration import test_chief_handoffs as handoffs
    from tests.support.auth import auth_header, bootstrap_admin, create_agent, seed_openai_provider

    client, server, home = app_client
    await bootstrap_admin(client, home)
    auth = await auth_header(client)
    await seed_openai_provider(client, auth)
    manager = server.app_runtime.agent_registry
    (await client.get("/api/octop-bot/workspace", headers=auth)).raise_for_status()
    expert = await create_agent(client, auth, name="工程专家")
    row = manager.get_row(expert)
    tid = (await client.post(f"/api/agents/{expert}/threads", headers=auth)).json()["thread_id"]
    tasks = manager.personal_tasks
    middleware = next(
        m for m in manager._build_harness_config(row).middleware if isinstance(m, BotWorkspaceTools)
    )
    names = ["ai-team", "plugin-ego-lite"]
    ids = []
    for name in names:
        root = tmp_path / name
        root.mkdir()
        spec = {"name": name, "location": str(root)}
        ids.append((await client.post("/api/workspaces", headers=auth, json=spec)).json()["id"])
    text = "请在 ai-team 和 plugin-ego-lite 两个项目中核对接口，将联调结果写入第一个项目。"
    mid = "files"
    req = handoffs.prepare_turn(manager, row, tid, mid, text)
    tool = "octop_bot_propose_dispatch"
    args = {
        "assistant": expert,
        "title": "两仓接口联调",
        "summary": text,
        "workspaces": [{"path_or_id": name, "mode": "write"} for name in names],
    }
    [card] = await handoffs.invoke(middleware, req, tool, **args)
    assert all(w["task_access"] for w in card["workspaces"])
    messages = await manager.get_agent(expert).aappend_messages(
        tid,
        [
            HumanMessage(content=text, id=mid, additional_kwargs={AUTHOR_USER_ID_KEY: row.user_id}),
            AIMessage(
                content="", id="start", tool_calls=[{"name": tool, "id": "draft", "args": args}]
            ),
            ToolMessage(
                content=json.dumps(card, ensure_ascii=False),
                id="card",
                tool_call_id="draft",
                name=tool,
            ),
            AIMessage(content="请确认工作区。", id="end"),
        ],
    )
    ThreadMessageRepo(tasks.db).append_if_ready(
        tid, message_inputs(messages, dedupe_missing_ids=True)
    )
    calls = []

    async def ping(row, *, model_id):
        return {"ok": True}

    async def stream(self, request):
        target = current_target()
        assert target.agent_id == expert and target.thread_id != tid
        assert [g.mode for g in target.mounts.grants] == ["write", "read"]
        assert all(g.task_only for g in target.mounts.grants)
        calls.append(target.thread_id)
        await run_assignment_tool(
            target, "write_file", {"file_path": "ai-team/report.md", "content": "OK"}
        )
        yield {"type": "token", "node": "agent", "content": "OK"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="OK")]}}

    monkeypatch.setattr("octop.infra.agents.providers.probe.probe_provider_row", ping)
    monkeypatch.setattr(type(manager.get_agent(expert)), "stream", stream)
    async with dashboard(client, auth) as (page, _, sent):
        await page.set_viewport_size({"width": 1440, "height": 960})
        await page.goto(f"/chat/{expert}/{tid}", wait_until="domcontentloaded")
        region = page.get_by_role("region", name="派活确认草案")
        submit = region.get_by_role("button", name="授权并派活", exact=True)
        await expect(submit).to_be_disabled(timeout=18000)
        await expect(region.get_by_text("仅本次任务", exact=True)).to_have_count(2)
        await region.get_by_role("checkbox", name=names[0]).check()
        await expect(submit).to_be_disabled()
        await region.get_by_role("checkbox", name=names[1]).check()
        await expect(submit).to_be_enabled()
        await region.get_by_role("radio", name="可写").first.click()
        assert not calls and not tasks.personal_progress(row.user_id, tid)
        await shot(page, "expert-two-folders")
        await page.set_viewport_size({"width": 960, "height": 780})
        await expect(submit).to_be_in_viewport()
        await shot(page, "expert-two-folders-narrow")
        async with page.expect_response(
            lambda r: r.request.method == "POST" and r.url.endswith("/chat-coordination/confirm")
        ) as pending:
            await submit.click()
        resp = await pending.value
        assert resp.status == 200, await resp.text()
        assert resp.request.post_data_json["task_workspace_ids"] == ids
        org = tasks.runs.org
        snap = await org.drain(org.principal(row.user_id), (await resp.json())["run_id"])
        assert snap.status == "completed" and len(calls) == 1 and not sent
        assert (tmp_path / names[0] / "report.md").read_text() == "OK"
        assert not (tmp_path / names[1] / "report.md").exists()
        assert not authorized_workspaces(tasks.db, row.user_id)
