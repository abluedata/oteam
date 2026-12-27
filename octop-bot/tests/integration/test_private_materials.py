"""Uploaded TXT and image previews remain scoped to the authenticated linked turn."""

import asyncio
import json

import pytest
from octop_gateway.models import ChannelSubject, FileContent, InboundMessage, TextContent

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
from tests.integration import test_private_image_handoff as images
from tests.integration import test_private_matching_handoff as matching

private_match = matching.private_match
TEXT = "QA27 合成样本，仅供助手功能验收\n青色纸杯 17 个\n橙色纸杯 25 个\n".encode()
REQUEST = "请转交功能文档梳理专家，只根据清单计算总数。"


async def file_turn(manager, chief, owner, tid, payload=TEXT, *, extra=False):
    workspace = manager.get_agent(chief).workspace
    upload = await write_inbound(workspace, payload, filename="cups.txt", media_type="text/plain")
    part = FileContent(local_path=upload.path, mime_type=upload.media_type, filename="cups.txt")
    msg = InboundMessage(
        tenant_id=chief,
        channel_id="dashboard",
        channel_type="dashboard",
        channel_session_id="private",
        channel_subject=ChannelSubject(subject_id=str(owner)),
        metadata={"octop_bot_browser": True},
        content=[TextContent(text=REQUEST), part, *([part] if extra else [])],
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
        message_id="txt",
        message_kwargs={INBOUND_ATTACHMENTS_KEY: inbound_attachments_from_parts(msg.content)},
    )
    request["configurable"] = {"locale": "zh", "octop_bot_browser": True}
    stamp_dashboard_tools(request, msg, has_attachments=True)
    req = manager._prepare_stream_request(chief, request)
    await attach_managed_turn(manager, chief, req)
    return req, upload.path


@pytest.mark.parametrize("kind", ["image", "txt", "confirm_txt"])
async def test_attachments_reach_the_selected_expert_and_are_previewed_by_task(
    private_match, monkeypatch, tmp_path, kind
):
    client, auth, manager, chief, owner, tid, expert = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    conn, _ = images.simulated_acp(monkeypatch, tmp_path)
    req, path = await (images.image_turn if kind == "image" else file_turn)(
        manager, chief, owner, tid
    )
    turn = req["configurable"].get("personal_request")
    assert turn and req["configurable"]["octop_bot_text_only"]
    with bind_chief_turn(chief, tid, req):
        if kind == "confirm_txt":
            card = await matching.rpc(
                client,
                req,
                "octop_bot_propose_dispatch",
                assistant=expert,
                title="清单",
                summary=REQUEST,
            )
            assert card.get("text_filename") == "cups.txt" and path not in json.dumps(card)
            res = await client.post(
                "/api/organization/chat-coordination/confirm",
                headers=auth,
                json={
                    "proposal_id": card["proposal_id"],
                    "version": card["version"],
                    "source_id": tid,
                },
            )
            assert res.status_code == 200, res.text
        else:
            receipt = await matching.rpc(client, req, "octop_bot_delegate", assistant=expert)
            assert receipt.get("accepted"), receipt
    [item] = tasks.personal_progress(owner, tid)
    snap = await asyncio.wait_for(org.drain(org.principal(owner), item.run_id), 15)
    assert snap.status == "completed", [(s.status, s.evidence) for s in snap.steps]
    [item] = tasks.personal_progress(owner, tid)
    assert path not in item.model_dump_json()
    prompt = conn.prompt.call_args.kwargs["prompt"]
    assert path not in prompt[0].text
    if kind != "image":
        assert item.text_filename == "cups.txt" and not item.image_count
        assert item.request_text == REQUEST and len(prompt) == 1
        assert "青色纸杯 17 个" in prompt[0].text and "橙色纸杯 25 个" in prompt[0].text
    base = f"/api/organization/chat-coordination/{item.group_id}/materials/"
    url = base + "0?source_id=" + tid
    preview = await client.get(url, headers=auth)
    assert preview.status_code == 200, preview.text
    assert preview.content == (images.PNG if kind == "image" else TEXT)
    assert "no-store" in preview.headers["cache-control"]
    assert preview.headers["content-type"].startswith(
        "image/png" if kind == "image" else "text/plain"
    )
    assert (await client.get(base + "0?source_id=other", headers=auth)).status_code in (403, 404)
    assert (await client.get(base + "1?source_id=" + tid, headers=auth)).status_code in (
        403,
        404,
        409,
    )
    assert (await client.get(url)).status_code in (401, 403)
    await manager.get_agent(chief).workspace.aupload_bytes(path, b"changed content")
    stale = await client.get(url, headers=auth)
    assert stale.status_code == 409 and b"changed content" not in stale.content


@pytest.mark.parametrize(
    ("data", "extra"),
    [(b"ordinary", True), (b"\xff\x00", False), (b"abc\x00xyz", False), (b"x" * 16385, False)],
)
async def test_mixed_binary_and_oversized_files_stay_out_of_private_dispatch(
    private_match, data, extra
):
    _, _, manager, chief, owner, tid, _ = private_match
    req, _ = await file_turn(manager, chief, owner, tid, data, extra=extra)
    assert not req["configurable"].get("personal_request")
    assert req["configurable"].get("octop_bot_attachment")
    assert not manager.personal_tasks.personal_progress(owner, tid)
