"""Real isolated chief, gateway content, MCP dispatch, private task and simulated ACP peer."""

import asyncio
import base64
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from acp.schema import AgentCapabilities, ImageContentBlock, PromptCapabilities, TextContentBlock
from octop_gateway.models import ChannelSubject, ImageContent, InboundMessage, TextContent

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.gateway.media.attachment_hints import inbound_attachments_from_parts
from octop.infra.gateway.media.inbound_store import write_inbound
from octop.infra.gateway.process.agent_resolve import media_backend_for_agent
from octop.infra.gateway.process.harness_request import (
    build_content_from_message,
    build_harness_request,
    stamp_dashboard_tools,
)
from octop.infra.gateway.process.message_keys import INBOUND_ATTACHMENTS_KEY
from octop.infra.organization import expert_sessions, personal_acp
from tests.integration import test_private_matching_handoff as matching
from tests.unit.organization.test_personal_images import PNG

private_match = matching.private_match
REQUEST = "请功能文档梳理专家看图，告诉我图片上的颜色。"
REPORT = "深蓝色。"


async def image_turn(manager, chief, owner, tid, mid="image", question=REQUEST, data=PNG):
    workspace = manager.get_agent(chief).workspace
    upload = await write_inbound(workspace, data, filename="color.png", media_type="image/png")
    msg = InboundMessage(
        tenant_id=chief,
        channel_id="dashboard",
        channel_type="dashboard",
        channel_session_id="private",
        channel_subject=ChannelSubject(subject_id=str(owner)),
        metadata={"octop_bot_browser": True},
        content=[
            TextContent(text=question),
            ImageContent(local_path=upload.path, mime_type=upload.media_type),
        ],
    )
    content = await build_content_from_message(
        msg, media_backend=media_backend_for_agent(manager, chief)
    )
    request = build_harness_request(
        thread_id=tid,
        user_id=owner,
        source="dashboard",
        agent_id=chief,
        content=content,
        message_id=mid,
        message_kwargs={INBOUND_ATTACHMENTS_KEY: inbound_attachments_from_parts(msg.content)},
    )
    request["configurable"] = {"locale": "zh", "octop_bot_browser": True}
    stamp_dashboard_tools(request, msg, has_attachments=True)
    assert request["configurable"]["personal_request"]["attachments"]
    req = manager._prepare_stream_request(chief, request)
    await attach_managed_turn(manager, chief, req)
    return req, upload.path


def simulated_acp(monkeypatch, tmp_path, vision=True):
    cwd = tmp_path / "acp"
    cwd.mkdir()
    capabilities = AgentCapabilities(prompt_capabilities=PromptCapabilities(image=vision))
    conn = SimpleNamespace(
        initialize=AsyncMock(return_value=SimpleNamespace(agent_capabilities=capabilities)),
        new_session=AsyncMock(return_value=SimpleNamespace(session_id="s")),
        prompt=AsyncMock(return_value=SimpleNamespace(stop_reason="end_turn")),
    )

    async def isolated_acp(db, runner, prompt, simple, assignment, cancel):
        peer = personal_acp.TextClient()
        peer.text = REPORT
        assert runner == "antigravity" and cancel.workspace is None
        return await personal_acp.exchange(
            db, runner, cwd, conn, peer, prompt, simple, assignment, cancel
        )

    monkeypatch.setattr(expert_sessions, "run_external", isolated_acp)
    monkeypatch.setattr(personal_acp, "configure", AsyncMock(return_value=("test", "")))
    return conn, cwd


@pytest.mark.parametrize("mode", ["accepted", "no_vision", "changed"])
async def test_private_upload_through_confirmation_to_acp_and_back(
    private_match, monkeypatch, tmp_path, mode
):
    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    req, path = await image_turn(manager, chief, owner, tid)
    assert req["configurable"]["octop_bot_text_only"]
    assert "octop-team-workspace" not in req["configurable"]["acp_mcp_servers"]
    with bind_chief_turn(chief, tid, req):
        card = await matching.rpc(
            client,
            req,
            "octop_bot_propose_dispatch",
            assistant=active,
            title="看图",
            summary=REQUEST,
        )
    assert card.get("image_count") == 1, card
    assert path not in json.dumps(card) and not tasks.personal_progress(owner, tid)
    if mode == "changed":
        await manager.get_agent(chief).workspace.aupload_bytes(path, PNG + b"changed")
    conn, cwd = simulated_acp(monkeypatch, tmp_path, vision=mode != "no_vision")
    response = await client.post(
        "/api/organization/chat-coordination/confirm",
        headers=auth,
        json={"source_id": tid, "proposal_id": card["proposal_id"], "version": card["version"]},
    )
    assert response.status_code == 200, response.text
    snap = await asyncio.wait_for(org.drain(org.principal(owner), response.json()["run_id"]), 10)
    [item] = tasks.personal_progress(owner, tid)
    assert item.delivery_status == "appended" and item.selected_expert_ids == [active]
    history = await client.get(f"/api/agents/{chief}/threads/{tid}/history", headers=auth)
    [report] = [m for m in history.json()["messages"] if m["id"] == f"handoff:{item.run_id}:1:1"]
    if mode != "accepted":
        reason = "image_unavailable" if mode == "changed" else "image_not_supported"
        assert snap.status == "failed" and any(s.evidence == reason for s in snap.steps), [
            (s.status, s.evidence) for s in snap.steps
        ]
        conn.prompt.assert_not_called()
        assert REPORT not in report["content"][0]["text"]
        return
    assert snap.status == "completed", [(s.status, s.evidence) for s in snap.steps]
    conn.prompt.assert_awaited_once()
    text, image = conn.prompt.call_args.kwargs["prompt"]
    assert isinstance(text, TextContentBlock) and REQUEST in text.text and path not in text.text
    assert isinstance(image, ImageContentBlock) and image.mime_type == "image/png"
    assert (
        base64.b64decode(image.data) == PNG
        and conn.new_session.call_args.kwargs["mcp_servers"] == []
    )
    assert not list(cwd.iterdir()) and report["content"][0]["text"] == REPORT


async def test_explicit_image_delegation_then_reopen_uses_current_upload_only(
    private_match, monkeypatch, tmp_path
):
    client, _, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    conn, _ = simulated_acp(monkeypatch, tmp_path)
    second = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    parent = ""
    for mid, question, expected in [
        ("first", REQUEST, PNG),
        ("next", "再看看这张", second),
        ("more", "上一张分析结果呢", None),
    ]:
        if expected:
            req, _ = await image_turn(manager, chief, owner, tid, mid, question, expected)
        else:
            req = await matching.turn(manager, chief, owner, tid, mid, question)
        with bind_chief_turn(chief, tid, req):
            if not parent:
                receipt = await matching.rpc(client, req, "octop_bot_delegate", assistant=active)
            else:
                receipt = await matching.rpc(
                    client, req, "octop_bot_tell_task", mode="reopen", task_id=parent
                )
        assert receipt.get("accepted") and "proposal_id" not in receipt, receipt
        [link] = [t for t in tasks.personal_progress(owner, tid) if t.source_message_id == mid]
        assert link.selected_expert_ids == [active] and link.parent_task_id == parent
        snap = await asyncio.wait_for(org.drain(org.principal(owner), link.run_id), 10)
        assert snap.status == "completed", [(s.status, s.evidence) for s in snap.steps]
        [done] = [t for t in tasks.personal_progress(owner, tid) if t.source_message_id == mid]
        assert done.delivery_status == "appended" and done.request_text == question
        text, *images = conn.prompt.await_args.kwargs["prompt"]
        assert REQUEST in text.text and question in text.text
        if parent:
            assert REPORT in text.text
        assert [base64.b64decode(image.data) for image in images] == (
            [expected] if expected else []
        )
        parent = done.group_id
    assert conn.prompt.await_count == 3
    assert len({item.run_id for item in tasks.personal_progress(owner, tid)}) == 3
