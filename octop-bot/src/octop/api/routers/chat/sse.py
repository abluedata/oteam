"""SSE / WebSocket frame formatting helpers."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from fastapi.responses import StreamingResponse
from starlette.types import Message, Receive, Scope, Send

# A frame at least this large is serialized off the event loop. The dashboard
# document is served by the same loop, and dumping a multi-megabyte tool
# result inline leaves a refresh unserved until dumps returns.
_OFFLOOP_FRAME_CHARS = 32_768
_OFFLOOP_FRAME_TYPES = frozenset({"tool_result", "attachment", "frame"})


class ProgressResumeResponse(StreamingResponse):
    """Finish an approved progress read when a page reload drops the SSE client.

    Starlette normally cancels the iterator on disconnect, before the tool
    result reaches history. The request still owns this work. Explicit Stop
    and server cancellation remain effective and no detached task is created.
    """

    def __init__(
        self,
        frames: Callable[[Callable[[], Awaitable[bool]]], AsyncIterator[str]],
        refresh: Callable[[], Awaitable[None]],
    ) -> None:
        self._gone = False
        self._refresh = refresh
        super().__init__(frames(self._disconnected), media_type="text/event-stream")

    async def _disconnected(self) -> bool:
        return self._gone

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def watch() -> None:
            await self.listen_for_disconnect(receive)
            self._gone = True

        async def deliver(message: Message) -> None:
            if not self._gone:
                try:
                    await send(message)
                except OSError:
                    # ASGI 2.4 can report a closed client on send first.
                    self._gone = True

        async with asyncio.TaskGroup() as group:
            listener = group.create_task(watch())
            try:
                await self.stream_response(deliver)
            finally:
                listener.cancel()
        if self._gone:
            await self._refresh()


def json_chunk_default(obj: Any) -> Any:
    """Fallback serializer for types json.dumps can't handle natively."""
    if hasattr(obj, "model_dump"):
        try:
            return obj.model_dump()
        except Exception:
            pass
    if hasattr(obj, "dict"):
        try:
            return obj.dict()
        except Exception:
            pass
    return repr(obj)


def _value_is_heavy(value: Any, limit: int) -> bool:
    if isinstance(value, str):
        return len(value) >= limit
    if isinstance(value, dict):
        return any(_value_is_heavy(item, limit) for item in value.values())
    if isinstance(value, list):
        if len(value) > 32:
            return True
        return any(_value_is_heavy(item, limit) for item in value)
    return False


def frame_is_heavy(frame: dict[str, Any]) -> bool:
    """True when serializing *frame* on the event loop would stall page loads."""
    kind = frame.get("type")
    if isinstance(kind, str) and kind in _OFFLOOP_FRAME_TYPES:
        return True
    return _value_is_heavy(frame, _OFFLOOP_FRAME_CHARS)


def dumps_frame(frame: dict[str, Any]) -> str:
    return json.dumps(frame, ensure_ascii=False, default=json_chunk_default)


async def dumps_ws_frame(frame: dict[str, Any]) -> str:
    """Serialize a dashboard WebSocket frame, off-loop when the payload is large."""
    if frame_is_heavy(frame):
        return await asyncio.to_thread(dumps_frame, frame)
    return dumps_frame(frame)


def format_sse(event: str, data: Any) -> str:
    if isinstance(data, str):
        payload = data
    else:
        try:
            payload = json.dumps(data, ensure_ascii=False, default=json_chunk_default)
        except Exception:
            payload = json.dumps({"type": "error", "message": "chunk not serializable"})
    return f"event: {event}\ndata: {payload}\n\n"
