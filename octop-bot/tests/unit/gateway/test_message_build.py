"""tests/unit/test_message_build.py"""

from __future__ import annotations

import base64
from pathlib import Path

import pytest
from octop_gateway.models import ImageContent, TextContent

from octop.infra.gateway.media.tool_media import iter_media_blocks
from octop.infra.gateway.process import (
    build_content,
    build_harness_request,
    content_from_parts,
)


def test_build_content_text_only():
    assert build_content(text="hello") == "hello"


def test_build_content_with_image_url():
    blocks = build_content(text="see", images=[{"type": "image", "url": "http://x"}])
    assert isinstance(blocks, list)
    assert blocks[0]["type"] == "text"
    assert blocks[1]["url"] == "http://x"


def test_build_content_with_image_data():
    payload = base64.b64encode(b"png-bytes").decode()
    blocks = build_content(
        text="see",
        images=[ImageContent(data=payload, mime_type="image/png")],
    )
    assert isinstance(blocks, list)
    img_block = blocks[1]
    assert img_block["type"] == "image_url"
    assert img_block["image_url"]["url"] == f"data:image/png;base64,{payload}"


def test_build_content_reads_media_backend_key(tmp_path: Path) -> None:
    from octop_gateway.media import FileSystemMediaBackend

    media_root = tmp_path / "media"
    media_root.mkdir()
    key = "inbound/photo.png"
    (media_root / "inbound").mkdir()
    (media_root / key).write_bytes(b"img")
    backend = FileSystemMediaBackend(str(media_root))

    blocks = build_content(
        text="see",
        images=[ImageContent(local_path=key, mime_type="image/png")],
        media_backend=backend,
    )
    assert isinstance(blocks, list)
    expected_b64 = base64.b64encode(b"img").decode()
    assert blocks[1]["type"] == "image_url"
    assert blocks[1]["image_url"]["url"] == f"data:image/png;base64,{expected_b64}"


def test_iter_media_blocks_from_json_string():
    blocks = iter_media_blocks(
        '{"type": "image", "source": {"type": "url", "url": "https://x/a.png"}}'
    )
    assert len(blocks) == 1
    assert blocks[0]["type"] == "image"


def test_content_from_parts_text_and_image():
    payload = content_from_parts(
        [TextContent(text="see"), ImageContent(url="http://x")],
    )
    assert isinstance(payload, list)
    assert payload[0]["text"] == "see"
    assert payload[1]["type"] == "image_url"
    assert payload[1]["image_url"]["url"] == "http://x"


def test_build_harness_request_with_messages_override():
    req = build_harness_request(
        thread_id="t1",
        user_id=1,
        source="cron",
        messages=[{"role": "user", "content": "ping"}],
    )
    assert req["messages"] == [{"role": "user", "content": "ping"}]
    assert req["thread_id"] == "t1"


def test_build_harness_request_stores_dashboard_message_id() -> None:
    from langchain_core.messages import HumanMessage

    req = build_harness_request(
        thread_id="t1",
        user_id=1,
        source="dashboard/ws",
        text="画一张图",
        message_id="1710000000000-ab12cd",
    )
    message = req["messages"][0]
    assert isinstance(message, HumanMessage)
    assert message.id == "1710000000000-ab12cd"
    assert message.content == "画一张图"
    assert message.additional_kwargs["octop_author_user_id"] == 1


@pytest.mark.parametrize("client_id", [None, "existing-id"])
def test_private_turn_uses_the_history_message_identity(client_id):
    from types import SimpleNamespace

    from octop.infra.gateway.process.harness_request import stamp_dashboard_tools

    metadata = {
        "client_message_id": client_id,
        "octop_bot_browser": True,
        "conversation_mode": "ask",
    }
    msg = SimpleNamespace(allowed_tools=None, text="同一条消息", metadata=metadata)
    req = build_harness_request(
        thread_id="t1",
        user_id=1,
        source="dashboard/ws",
        text=msg.text,
        message_id=client_id,
    )
    stamp_dashboard_tools(req, msg, has_attachments=False)
    saved_id = req["messages"][0].id
    assert saved_id and (client_id is None or saved_id == client_id)
    assert req["configurable"]["personal_request"] == {
        "text": msg.text,
        "message_id": saved_id,
        "can_dispatch": False,
    }
    stamp_dashboard_tools(req, msg, has_attachments=False)
    assert req["configurable"]["personal_request"]["message_id"] == saved_id


@pytest.mark.parametrize(
    ("meta", "attachments"),
    [({"_resume_of": "earlier"}, False), ({"target_agent_ids": ["expert"]}, False), ({}, True)],
)
def test_no_private_text_context_for_resume_targeted_or_attachment_turn(meta, attachments):
    from types import SimpleNamespace

    from octop.infra.gateway.process.harness_request import stamp_dashboard_tools

    req = build_harness_request(thread_id="t1", user_id=1, source="dashboard/ws", text="text")
    msg = SimpleNamespace(
        allowed_tools=None,
        text="text",
        metadata={"octop_bot_browser": True, "conversation_mode": "ask", **meta},
    )
    stamp_dashboard_tools(req, msg, has_attachments=attachments)
    assert "personal_request" not in req.get("configurable", {})
    assert req["configurable"]["octop_bot_read_only"] is True


def test_overwrite_last_user_text_keeps_message_id() -> None:
    from langchain_core.messages import HumanMessage

    from octop.infra.gateway.process.processor import _overwrite_last_user_text

    request = {
        "messages": [HumanMessage(content="原话", id="1710000000000-ab12cd")],
    }
    _overwrite_last_user_text(request, "改写后的计划指令")
    message = request["messages"][0]
    assert isinstance(message, HumanMessage)
    assert message.id == "1710000000000-ab12cd"
    assert message.content == "改写后的计划指令"


def test_build_harness_request_marks_auto_route() -> None:
    req = build_harness_request(
        thread_id="t1",
        user_id=1,
        source="web",
        text="hello",
        model="p/a",
        auto_route=True,
    )

    assert req["configurable"]["octop_auto_route"] is True


@pytest.mark.asyncio
async def test_block_to_content_part_base64_image():
    from tests.support.fakes import FakeHarnessAgent

    from octop.infra.gateway.media.tool_media import block_to_content_part

    part = await block_to_content_part(
        {
            "type": "image",
            "source": {"type": "base64", "data": "aGVsbG8=", "media_type": "image/png"},
        },
        workspace=FakeHarnessAgent().workspace,
    )
    assert isinstance(part, ImageContent)
    assert part.data == "aGVsbG8="
    assert part.mime_type == "image/png"


@pytest.mark.parametrize(
    "case",
    [
        "mixed",
        "degraded",
        "overflow",
        "metadata_mismatch",
        "content_mismatch",
        "outbound",
        "traversal",
        "no_text",
        "inline",
        "ordinary",
        "targeted",
        "resume",
        "ask",
        "plan",
        "managed_plan",
    ],
)
def test_private_image_turn_requires_an_unambiguous_current_upload(case):
    from octop_gateway.models import ChannelSubject, FileContent, InboundMessage

    from octop.infra.gateway.media.attachment_hints import (
        VISION_MAX_COUNT,
        inbound_attachments_from_parts,
        make_workspace_image_ref,
    )
    from octop.infra.gateway.process.harness_request import stamp_dashboard_tools
    from octop.infra.gateway.process.message_keys import INBOUND_ATTACHMENTS_KEY

    text = "" if case == "no_text" else "@专家 校对截图"
    meta = {"octop_bot_browser": case != "ordinary"}
    meta.update(
        {
            "targeted": {"target_agent_ids": ["another"]},
            "resume": {"_resume_of": "old"},
            "ask": {"conversation_mode": "ask"},
            "plan": {"conversation_mode": "plan"},
            "managed_plan": {"session_mode": "plan"},
        }.get(case, {})
    )
    path = {"outbound": "outbound/a.png", "traversal": "inbound/../other.png"}.get(
        case, "inbound/a.png"
    )
    count = VISION_MAX_COUNT + 1 if case == "overflow" else 1
    msg = InboundMessage(
        channel_id="ws",
        channel_type="dashboard",
        tenant_id="agent-1",
        channel_subject=ChannelSubject(subject_id="1"),
        content=[TextContent(text=text)]
        + [ImageContent(local_path=path, mime_type="image/png") for _ in range(count)],
        metadata=meta,
    )
    blocks = [{"type": "text", "text": text}] + [
        make_workspace_image_ref(workspace_path=path, mime_type="image/png") for _ in range(count)
    ]
    if case == "mixed":
        msg.content.append(FileContent(local_path="inbound/notes.txt", filename="notes.txt"))
    if case == "inline":
        msg.content.append(ImageContent(data="YQ==", mime_type="image/png"))
    if case == "content_mismatch":
        blocks[1] = make_workspace_image_ref(workspace_path="inbound/b.png", mime_type="image/png")
    images = inbound_attachments_from_parts(msg.content)
    if case == "metadata_mismatch":
        images[0]["workspace_path"] = "inbound/b.png"
    req = build_harness_request(
        thread_id="t1",
        user_id=1,
        source="dashboard/ws",
        content="path hint" if case == "degraded" else blocks,
        message_kwargs={INBOUND_ATTACHMENTS_KEY: images},
    )
    stamp_dashboard_tools(req, msg, has_attachments=bool(images))
    assert "personal_request" not in req["configurable"]
    if case in {"ask", "plan", "managed_plan"}:
        assert req["configurable"]["octop_bot_read_only"] is True
