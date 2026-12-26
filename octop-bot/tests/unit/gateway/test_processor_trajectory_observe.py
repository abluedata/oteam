"""GlobalProcessor side-notifies TrajectoryService without changing stream payloads."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.infra.gateway.process.processor import GlobalProcessor
from octop.infra.gateway.slash.dispatcher import SlashDispatcher
from octop.infra.gateway.ws import WS_CHANNEL_ID

_TOOL_CHUNK = {
    "type": "tool_call_chunk",
    "id": "call_1",
    "name": "read_file",
    "args": {"path": "a.py"},
}


class _RecordingService:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []
        self.finished: list[tuple[str, dict[str, Any] | None]] = []

    def observe_chunk(self, agent_id: str, thread_id: str, chunk: dict[str, Any]) -> None:
        self.calls.append((agent_id, thread_id, chunk))

    def finish_turn(self, thread_id: str, usage: dict[str, Any] | None = None) -> None:
        self.finished.append((thread_id, usage))


class _BoomService:
    def observe_chunk(self, *_args: object, **_kwargs: object) -> None:
        raise RuntimeError("observe down")

    def finish_turn(self, *_args: object, **_kwargs: object) -> None:
        raise RuntimeError("finish down")


def _processor(
    *,
    trajectory_service: object | None,
    enable_trajectory: bool = True,
) -> GlobalProcessor:
    async def _stream(*_args: object, **_kwargs: object):
        yield dict(_TOOL_CHUNK)

    agent_manager = MagicMock()
    agent_manager.stream = _stream
    agent_manager.merge_turn_mcp_servers = MagicMock(return_value=None)
    agent_manager.prepare_chat_mcp = AsyncMock(return_value=[])

    agent_row = MagicMock()
    agent_row.user_id = 1
    agent_row.config_json = json.dumps({} if enable_trajectory else {"enable_trajectory": False})
    agent_row.system_prompt = None
    agent_repo = MagicMock()
    agent_repo.get = MagicMock(return_value=agent_row)

    return GlobalProcessor(
        agent_manager=agent_manager,
        thread_registry=MagicMock(),
        audit_repo=MagicMock(),
        agent_repo=agent_repo,
        user_repo=MagicMock(),
        connector_repo=MagicMock(),
        dispatcher=SlashDispatcher(),
        usage_repo=None,
        gateway=None,
        trajectory_service=trajectory_service,
    )


def _dashboard_msg() -> InboundMessage:
    return InboundMessage(
        channel_id=WS_CHANNEL_ID,
        channel_type="dashboard",
        tenant_id="agent-1",
        channel_subject=ChannelSubject(subject_id="1"),
        content=[TextContent(text="read a.py")],
        metadata={"session_key": "sk", "thread_id": "thread-1"},
    )


@pytest.mark.asyncio
async def test_iter_turn_chunks_observes_tool_chunk() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service)

    chunks = [c async for c in processor.iter_turn_chunks(_dashboard_msg())]

    assert any(c.get("type") == "tool_call_chunk" for c in chunks)
    assert chunks[-1]["type"] == "done"
    tool_calls = [call for call in service.calls if call[2].get("type") == "tool_call_chunk"]
    assert len(tool_calls) == 1
    agent_id, thread_id, chunk = tool_calls[0]
    assert agent_id == "agent-1"
    assert thread_id == "thread-1"
    assert chunk["name"] == "read_file"


@pytest.mark.asyncio
async def test_iter_turn_chunks_observes_user_before_stream() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service)

    chunks = [c async for c in processor.iter_turn_chunks(_dashboard_msg())]

    assert any(c.get("type") == "tool_call_chunk" for c in chunks)
    assert [call[2]["type"] for call in service.calls][0] == "user"
    user_chunk = service.calls[0][2]
    assert "read a.py" in str(user_chunk.get("content") or "")
    assert service.calls[0][0] == "agent-1"
    assert service.calls[0][1] == "thread-1"
    assert service.finished == [("thread-1", None)]


@pytest.mark.asyncio
async def test_iter_turn_chunks_continues_when_observe_raises() -> None:
    processor = _processor(trajectory_service=_BoomService())

    chunks = [c async for c in processor.iter_turn_chunks(_dashboard_msg())]

    tool = next(c for c in chunks if c.get("type") == "tool_call_chunk")
    assert tool["name"] == "read_file"
    assert chunks[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_iter_turn_chunks_noop_when_service_absent() -> None:
    processor = _processor(trajectory_service=None)

    chunks = [c async for c in processor.iter_turn_chunks(_dashboard_msg())]

    assert any(c.get("type") == "tool_call_chunk" for c in chunks)
    assert chunks[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_slow_skill_catalog_does_not_block_reply_or_reorder_trajectory() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service)
    manager = processor._agent_manager  # noqa: SLF001
    agent = manager.get_agent.return_value
    agent.model_system_prompt = None
    release = asyncio.Event()

    async def catalog() -> list[dict[str, Any]]:
        await release.wait()
        return [{"name": "read"}, {"name": "disabled", "enabled": False}]

    async def stream(*_args: object, **_kwargs: object):
        yield {"type": "token", "content": "first"}
        yield dict(_TOOL_CHUNK)

    agent.list_skill_summaries = catalog
    manager.stream = stream
    chunks = processor.iter_turn_chunks(_dashboard_msg())
    try:
        async with asyncio.timeout(3):
            assert (await anext(chunks))["content"] == "first"
            assert (await anext(chunks))["type"] == "tool_call_chunk"
        assert [chunk["type"] for _, _, chunk in service.calls] == ["user"]
    finally:
        release.set()
    assert [item["type"] async for item in chunks] == ["done"]
    records = [chunk for _, _, chunk in service.calls]
    assert [r["type"] for r in records] == ["user", "context", "token", "tool_call_chunk", "turn"]
    assert records[-1]["result"]["status"] == "done"
    assert records[1]["content"] == "- read"
    assert service.finished == [("thread-1", None)]


@pytest.mark.asyncio
async def test_explicit_empty_skill_selection_skips_catalog_and_records_none() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service)
    agent = processor._agent_manager.get_agent.return_value  # noqa: SLF001
    agent.list_skill_summaries = AsyncMock()
    message = _dashboard_msg()
    message.metadata["skills"] = []
    _ = [chunk async for chunk in processor.iter_turn_chunks(message)]
    agent.list_skill_summaries.assert_not_awaited()
    assert any(
        chunk.get("source") == "skills" and chunk.get("content") == "(none)"
        for _, _, chunk in service.calls
    )


@pytest.mark.asyncio
async def test_iter_turn_chunks_finishes_trajectory_when_cancelled() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service)

    async def cancelled_stream(*_args: object, **_kwargs: object):
        yield {"type": "token", "content": "partial"}
        raise asyncio.CancelledError

    processor._agent_manager.stream = cancelled_stream  # noqa: SLF001

    with pytest.raises(asyncio.CancelledError):
        _ = [chunk async for chunk in processor.iter_turn_chunks(_dashboard_msg())]

    assert [c["content"] for _, _, c in service.calls if c["type"] == "token"] == ["partial"]
    assert service.finished == [("thread-1", None)]


@pytest.mark.asyncio
async def test_iter_turn_chunks_skips_observe_when_trajectory_disabled() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service, enable_trajectory=False)

    chunks = [c async for c in processor.iter_turn_chunks(_dashboard_msg())]

    assert any(c.get("type") == "tool_call_chunk" for c in chunks)
    assert chunks[-1]["type"] == "done"
    assert service.calls == []
    assert service.finished == []


@pytest.mark.asyncio
async def test_persisted_observe_waits_off_the_event_loop() -> None:
    """A slow trajectory write must not freeze other tasks on the loop."""
    loop = asyncio.get_running_loop()
    entered = asyncio.Event()
    release = asyncio.Event()
    progressed = asyncio.Event()

    class _BlockingService:
        def observe_chunk(self, *_args: object, **_kwargs: object) -> None:
            loop.call_soon_threadsafe(entered.set)
            deadline = time.monotonic() + 2
            while not release.is_set():
                if time.monotonic() > deadline:
                    raise TimeoutError("event loop did not progress during trajectory write")
                time.sleep(0.01)

        def finish_turn(self, *_args: object, **_kwargs: object) -> None:
            return None

    processor = _processor(trajectory_service=_BlockingService())

    async def _other_work() -> None:
        await entered.wait()
        progressed.set()
        release.set()

    other = asyncio.create_task(_other_work())
    chunks = [c async for c in processor.iter_turn_chunks(_dashboard_msg())]
    await other

    assert progressed.is_set()
    assert chunks[-1]["type"] == "done"


@pytest.mark.parametrize("enabled", [True, False])
async def test_im_trajectory_preserves_one_execution_id(enabled):
    service = _RecordingService()
    processor = _processor(trajectory_service=service, enable_trajectory=enabled)
    processor._thread_registry.get_or_create_by_key = AsyncMock(return_value="thread-1")
    processor._agent_manager.get_thread_model.return_value = None
    msg = _dashboard_msg()
    msg.channel_id = "feishu-test"
    msg.channel_type = "feishu"

    async def stream(*args):
        yield {"type": "token", "content": "hello"}

    processor._agent_manager.stream = stream
    events = [event async for event in processor(msg)]
    assert events[-1].type == "completed"
    if not enabled:
        assert service.calls == []
        return
    chunks = [chunk for _, _, chunk in service.calls]
    assert [chunk["type"] for chunk in chunks] == ["user", "token", "turn"]
    assert chunks[0]["source"] == "feishu"
    assert chunks[0]["turn_id"] == chunks[-1]["result"]["id"] == chunks[-1]["turn_id"]
    assert service.finished == [("thread-1", None)]


@pytest.mark.asyncio
async def test_retry_and_failure_follow_pending_context_and_tokens() -> None:
    service = _RecordingService()
    processor = _processor(trajectory_service=service)
    manager = processor._agent_manager
    agent = manager.get_agent.return_value
    agent.model_system_prompt = None
    release = asyncio.Event()

    async def catalog():
        await release.wait()
        return [{"name": "read"}]

    async def stream(*args):
        yield {"type": "token", "content": "first"}
        yield {"type": "turn.retrying", "phase": "waiting"}
        raise RuntimeError("provider unavailable")

    agent.list_skill_summaries = catalog
    manager.stream = stream
    chunks = processor.iter_turn_chunks(_dashboard_msg())
    try:
        async with asyncio.timeout(3):
            assert (await anext(chunks))["type"] == "token"
            assert (await anext(chunks))["type"] == "turn.retrying"
        pending = [chunk["type"] for _, _, chunk in service.calls]
        asyncio.get_running_loop().call_later(0.1, release.set)
        assert [chunk["type"] async for chunk in chunks] == ["error", "done"]
    finally:
        release.set()
        await chunks.aclose()
    assert pending == ["user"]
    events = [chunk for _, _, chunk in service.calls]
    assert [e["type"] for e in events] == ["user", "context", "token", "turn", "turn"]
    assert [e["result"]["status"] for e in events[-2:]] == ["running", "failed"]
