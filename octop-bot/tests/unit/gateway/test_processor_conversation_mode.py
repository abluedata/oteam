"""Conversation-mode stamping on dashboard harness requests."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from langchain_core.messages import HumanMessage
from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.infra.gateway.process.processor import GlobalProcessor, _overwrite_last_user_text
from octop.infra.gateway.slash.dispatcher import SlashDispatcher


def _processor(*, thread: SimpleNamespace | None) -> GlobalProcessor:
    agent_manager = MagicMock()
    agent_manager.merge_turn_mcp_servers = MagicMock(return_value=None)
    agent_manager.get_row = MagicMock(return_value=None)
    agent_manager.default_mcp_servers = MagicMock(return_value=[])
    agent_manager.default_knowledge_base_ids = MagicMock(return_value=[])
    agent_manager.providers = MagicMock()
    agent_manager.providers.is_model_ref_usable = MagicMock(return_value=False)
    agent_manager.providers.resolve_explicit_default_model = MagicMock(return_value=None)
    agent_manager.providers.resolve_model_for_multimodal_turn = MagicMock(
        side_effect=lambda ref, **_k: ref
    )
    agent_manager.get_thread_model = MagicMock(return_value=None)
    thread_registry = MagicMock()
    thread_registry.get_thread = MagicMock(return_value=thread)
    thread_registry.update_composer = MagicMock()
    return GlobalProcessor(
        agent_manager=agent_manager,
        thread_registry=thread_registry,
        audit_repo=MagicMock(),
        agent_repo=MagicMock(get=MagicMock(return_value=MagicMock(default_model=None))),
        user_repo=MagicMock(
            get=MagicMock(return_value=SimpleNamespace(locale="zh", preferences_json=None))
        ),
        connector_repo=MagicMock(),
        dispatcher=SlashDispatcher(),
        usage_repo=None,
        gateway=None,
    )


def test_overwrite_last_user_text_keeps_human_kwargs() -> None:
    request: dict[str, object] = {
        "messages": [HumanMessage(content="执行", additional_kwargs={"composer": True})],
    }
    _overwrite_last_user_text(request, "请按 plans/foo.md 执行")
    last = request["messages"][0]
    assert isinstance(last, HumanMessage)
    assert last.content == "请按 plans/foo.md 执行"
    assert last.additional_kwargs == {"composer": True}


@pytest.mark.asyncio
async def test_dashboard_execute_overwrites_user_text() -> None:
    processor = _processor(
        thread=SimpleNamespace(
            conversation_mode="plan",
            pending_plan_path="plans/foo.md",
            model_ref=None,
        )
    )
    msg = InboundMessage(
        channel_id="ws",
        channel_type="dashboard",
        tenant_id="agent-1",
        channel_subject=ChannelSubject(subject_id="1"),
        content=[TextContent(text="按计划执行")],
        metadata={},
    )
    request = await processor._build_dashboard_request(
        msg,
        agent_id="agent-1",
        user_id=1,
        session_key="sk",
        thread_id="thr",
        meta={},
    )
    assert request["messages"][0].content == "请按 plans/foo.md 执行"
    assert request["conversation_mode"] == "craft"
    processor._thread_registry.update_composer.assert_called_once_with(
        "thr",
        conversation_mode="craft",
        pending_plan_path=None,
    )


@pytest.mark.asyncio
async def test_dashboard_mode_switch_keeps_pending_plan() -> None:
    processor = _processor(
        thread=SimpleNamespace(
            conversation_mode="plan",
            pending_plan_path="plans/foo.md",
            model_ref=None,
        )
    )
    msg = InboundMessage(
        channel_id="ws",
        channel_type="dashboard",
        tenant_id="agent-1",
        channel_subject=ChannelSubject(subject_id="1"),
        content=[TextContent(text="先问一句")],
        metadata={"conversation_mode": "ask"},
    )
    request = await processor._build_dashboard_request(
        msg,
        agent_id="agent-1",
        user_id=1,
        session_key="sk",
        thread_id="thr",
        meta={"conversation_mode": "ask"},
    )
    assert request["messages"][0].content == "先问一句"
    assert request["conversation_mode"] == "ask"
    processor._thread_registry.update_composer.assert_called_once_with(
        "thr",
        conversation_mode="ask",
    )


@pytest.mark.asyncio
async def test_dashboard_turn_applies_hitl_policy() -> None:
    processor = _processor(
        thread=SimpleNamespace(
            conversation_mode="craft",
            pending_plan_path=None,
            model_ref=None,
        )
    )
    msg = InboundMessage(
        channel_id="ws",
        channel_type="dashboard",
        tenant_id="agent-1",
        channel_subject=ChannelSubject(subject_id="1"),
        content=[TextContent(text="hello")],
        metadata={"hitl_policy": {"mode": "allow_all"}},
    )
    await processor._build_dashboard_request(
        msg,
        agent_id="agent-1",
        user_id=1,
        session_key="sk",
        thread_id="thr",
        meta={"hitl_policy": {"mode": "allow_all"}},
    )
    assert processor.hitl_coordinator.session_policies.get("thr").mode == "allow_all"


@pytest.mark.parametrize(("managed", "text"), [(False, "查验截图"), (True, "@图像助手 查验截图")])
async def test_private_image_turn_binds_the_original_dashboard_message(
    managed, text, monkeypatch, tmp_path
):
    from base64 import b64decode

    from octop_gateway.media import FileSystemMediaBackend

    from octop.api.routers.chat.models import ChatTurnBody
    from octop.api.routers.chat.turn import (
        PreparedDashboardTurn,
        build_dashboard_inbound,
        content_parts_from_dashboard_turn,
    )
    from octop.infra.gateway.media.attachment_hints import inbound_attachments_from_parts
    from octop.infra.gateway.process.message_keys import INBOUND_ATTACHMENTS_KEY

    processor = _processor(thread=None)
    monkeypatch.setattr(processor, "_is_managed_agent", lambda agent: managed)
    monkeypatch.setattr(
        "octop.infra.gateway.process.processor.media_backend_for_agent",
        lambda *args: FileSystemMediaBackend(str(tmp_path)),
    )
    (tmp_path / "inbound").mkdir()
    blocks = [{"type": "text", "text": text}]
    for name in ("a.png", "b.png"):
        path = f"inbound/{name}"
        (tmp_path / path).write_bytes(
            b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
            )
        )
        blocks.append(
            {
                "type": "image",
                "workspace_path": path,
                "source": {"type": "url", "url": "preview-only", "media_type": "image/png"},
                "filename": name,
            }
        )
    turn = ChatTurnBody(
        bot_browser=True,
        messages=[{"role": "user", "id": "1710000000000-ab12cd", "content": blocks}],
    )
    parts = content_parts_from_dashboard_turn(turn)
    msg = build_dashboard_inbound(
        agent_id="agent-1",
        user_id=1,
        turn=turn,
        prepared=PreparedDashboardTurn(
            thread_id="thr",
            session_key="sk",
            mcp_servers=None,
            skills=None,
            model_ref=None,
            inbound_content=parts,
            composer_context=None,
            inbound_attachments=inbound_attachments_from_parts(parts),
        ),
        ws_connection_id="test",
    )
    req = await processor._build_dashboard_request(
        msg, agent_id="agent-1", user_id=1, session_key="sk", thread_id="thr", meta=msg.metadata
    )
    message = req["messages"][-1]
    assert message.id == "1710000000000-ab12cd"
    assert message.content[0]["text"] == text
    images = message.additional_kwargs[INBOUND_ATTACHMENTS_KEY]
    assert [i["workspace_path"] for i in images] == ["inbound/a.png", "inbound/b.png"]
    assert req["configurable"]["octop_bot_attachment"] is True
    assert req["configurable"]["personal_request"] == {
        "text": text,
        "message_id": message.id,
        "can_dispatch": True,
        "attachments": images,
    }
    images[0]["workspace_path"] = "inbound/later.png"
    assert (
        req["configurable"]["personal_request"]["attachments"][0]["workspace_path"]
        == "inbound/a.png"
    )
