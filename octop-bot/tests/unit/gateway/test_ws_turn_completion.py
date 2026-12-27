"""Ready-to-send after a host completion, including multi-step turns."""

from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.infra.gateway.steer import SteerCoordinator
from octop.infra.gateway.ws import WS_CHANNEL_ID, WebSocketChannel, WebSocketHub


async def test_member_and_step_keep_their_done_frames_before_final_idle():
    hub = WebSocketHub()
    steer = SteerCoordinator()
    done = []
    frames = []

    async def capture(frame):
        frames.append(frame)
        if frame["type"] == "done":
            done.append((frame.get("agent_id"), frame["duration_ms"], steer.is_active("dm")))

    class Processor:
        async def iter_turn_chunks(self, msg):
            if msg.text == "start":
                yield {"type": "done", "agent_id": "member", "duration_ms": 20}
                steer.admit(
                    "dm",
                    text="continue",
                    client_pending_id="n",
                    expected_turn_id=None,
                    delivery="auto",
                )
                yield {"type": "done", "agent_id": "host", "duration_ms": 50}
            else:
                yield {"type": "token", "agent_id": "host", "content": "result"}
                yield {"type": "done", "agent_id": "host", "duration_ms": 90}

    hub.register("conn", capture)
    channel = WebSocketChannel(Processor(), hub=hub, steer=steer)
    inbound = InboundMessage(
        channel_id=WS_CHANNEL_ID,
        channel_type="dashboard",
        tenant_id="host",
        channel_subject=ChannelSubject(subject_id="7"),
        content=[TextContent(text="start")],
        metadata={"ws_connection_id": "conn", "session_key": "sk", "thread_id": "dm"},
    )
    await channel.handle_inbound(inbound)
    assert done == [("member", 20, True), ("host", 50, True), ("host", 90, False)]
    types = [frame["type"] for frame in frames]
    assert types.index("done", types.index("done") + 1) < types.index("turn.resumed")
    assert [frame["type"] for frame in frames[-3:]] == ["token", "done", "turn.ended"]
    assert frames[-1]["turn_id"] == frames[-2]["turn_id"]
