"""The ID shown to subscribers must also anchor the resumed human message."""

from types import SimpleNamespace

import pytest
from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.infra.gateway.steer import SteerCoordinator
from octop.infra.gateway.ws import WS_CHANNEL_ID, WebSocketChannel, WebSocketHub
from octop.infra.gateway.ws.ws_channel import resume_parked_steers


@pytest.mark.parametrize("park", [False, True])
async def test_steer_uses_drained_id_and_preserves_private_chat_scope(park):
    steer = SteerCoordinator()
    hub = WebSocketHub()
    frames, inputs, parked = [], [], []

    async def capture(frame):
        frames.append(frame)

    async def process(message):
        inputs.append(message)
        if len(inputs) <= (1 if park else 2):
            for _ in range(2):
                steer.admit(
                    "t",
                    text=f"revise {len(inputs)}",
                    client_pending_id=f"edit-{len(inputs)}",
                    expected_turn_id=None,
                )
            if park:
                yield {"type": "hitl_required"}
        yield {"type": "done"}

    hub.register("conn", capture)
    channel = WebSocketChannel(SimpleNamespace(iter_turn_chunks=process), hub=hub, steer=steer)
    await channel.handle_inbound(
        InboundMessage(
            channel_id=WS_CHANNEL_ID,
            channel_type="dashboard",
            tenant_id="expert",
            channel_subject=ChannelSubject(subject_id="7"),
            content=[TextContent(text="write")],
            metadata={
                "ws_connection_id": "conn",
                "session_key": "session",
                "thread_id": "t",
                "client_message_id": "first",
                "octop_bot_browser": True,
                "conversation_mode": "ask",
            },
        )
    )
    if park:
        manager = SimpleNamespace(
            _queues={WS_CHANNEL_ID: []}, enqueue=lambda _, msg: parked.append(msg)
        )
        gateway = SimpleNamespace(steer=steer, ws_hub=hub, channel_manager=manager)
        server = SimpleNamespace(app_runtime=SimpleNamespace(gateway=gateway))
        for _ in range(2):
            await resume_parked_steers(
                server,
                agent_id="expert",
                thread_id="t",
                session_key="session",
                channel_type="dashboard",
                user_id=7,
            )
        assert len(parked) == 1
        inputs.extend(parked)
    ids = [f["message_id"] for f in frames if f["type"] == "steer.drained"]
    assert len(set(ids)) == (1 if park else 2) and "first" not in ids
    assert [x.metadata.get("client_message_id") for x in inputs] == ["first", *ids]
    assert [x.text for x in inputs] == (
        ["write", "revise 1"] if park else ["write", "revise 1", "revise 2"]
    )
    for item in inputs:
        assert item.metadata["octop_bot_browser"] is True
        assert item.metadata["conversation_mode"] == "ask"


@pytest.mark.parametrize("using_tool", [False, True])
async def test_explicit_revision_interrupts_only_a_text_step(using_tool):
    steer, hub = SteerCoordinator(), WebSocketHub()
    frames, inputs, cancelled = [], [], []

    async def capture(frame):
        frames.append(frame)

    async def process(message):
        inputs.append(message.text)
        if len(inputs) == 1:
            yield {"type": "token", "content": "draft"}
            if using_tool:
                yield {"type": "tool_call_chunk", "name": "read"}
            steer.admit(
                "t",
                text="revise",
                expected_turn_id=message.metadata["_turn_id"],
                client_pending_id="edit",
                delivery="steer",
                revise=True,
            )
            yield {"type": "token", "content": "old answer"}
        else:
            yield {"type": "token", "content": "new answer"}
        yield {"type": "done"}

    hub.register("conn", capture)
    processor = SimpleNamespace(
        iter_turn_chunks=process,
        cancel_agent_stream=lambda *args: cancelled.append(args),
    )
    channel = WebSocketChannel(processor, hub=hub, steer=steer)
    await channel.handle_inbound(
        InboundMessage(
            channel_id=WS_CHANNEL_ID,
            channel_type="dashboard",
            tenant_id="expert",
            channel_subject=ChannelSubject(subject_id="7"),
            content=[TextContent(text="write")],
            metadata={"ws_connection_id": "conn", "thread_id": "t", "octop_bot_browser": True},
        )
    )
    assert inputs == ["write", "revise"]
    assert cancelled == ([] if using_tool else [("expert", "t")])
    assert any(f.get("content") == "old answer" for f in frames) is using_tool
    assert sum(f.get("content") == "new answer" for f in frames) == 1
