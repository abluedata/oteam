"""A scripted OpenAI-compatible model server for multi-Bot integration tests.

The real octop-harness talks to it over HTTP, so tools, middleware and the group
scheduler run exactly as in production; only the model's words are scripted.

Each Bot uses its own model id, and each model id has its own queue of replies::

    async with FakeLLM() as llm:
        await seed_fake_provider(client, auth, llm, ["fake-admin", "fake-writer"])
        llm.script("fake-admin", Reply("Assigning it."))
        llm.script("fake-writer", Reply(tool_calls=[ToolCall("write_file", {...})]),
                   Reply("Draft saved."))
        ...
        llm.assert_drained()

A step with ``match`` is only taken when the request's latest user or tool message
contains that text. Requests no step answers (titles, memory, an unexpected extra
turn) get ``fallback`` and are listed in ``unscripted`` so a test can assert on them.
"""

from __future__ import annotations

import json
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from itertools import count
from types import TracebackType
from typing import Any, Self

import httpx
from aiohttp import web
from aiohttp.test_utils import TestServer

PROVIDER = "fake"


@dataclass(frozen=True)
class ToolCall:
    name: str
    args: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Reply:
    """One model response: text, tool calls, or both."""

    text: str = ""
    tool_calls: tuple[ToolCall, ...] | list[ToolCall] = ()
    match: str | None = None


Responder = Reply | Callable[["FakeRequest"], Reply]


@dataclass(frozen=True)
class FakeRequest:
    model: str
    messages: list[dict[str, Any]]
    tools: list[str]
    stream: bool

    @property
    def last_input(self) -> str:
        """Text of the latest user or tool message (what the model is answering)."""
        for message in reversed(self.messages):
            if message.get("role") in {"user", "tool"}:
                return _text(message.get("content"))
        return ""

    @property
    def system(self) -> str:
        return "\n".join(
            _text(m.get("content")) for m in self.messages if m.get("role") == "system"
        )


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
    return ""


class FakeLLM:
    def __init__(self, fallback: str = "ok") -> None:
        self.fallback = fallback
        self.requests: list[FakeRequest] = []
        self.unscripted: list[FakeRequest] = []
        self._queues: dict[str, deque[Responder]] = {}
        self._ids = count(1)
        self._server: TestServer | None = None

    # -- scripting ---------------------------------------------------------------

    def script(self, model: str, *steps: Responder) -> None:
        """Append replies for ``model``, answered in order."""
        self._queues.setdefault(model, deque()).extend(steps)

    def pending(self) -> dict[str, int]:
        return {model: len(queue) for model, queue in self._queues.items() if queue}

    def assert_drained(self) -> None:
        """Every scripted step was used."""
        assert not self.pending(), f"unused fake LLM steps: {self.pending()}"

    def requests_for(self, model: str) -> list[FakeRequest]:
        return [r for r in self.requests if r.model == model]

    # -- server -------------------------------------------------------------------

    @property
    def base_url(self) -> str:
        assert self._server is not None, "use `async with FakeLLM()`"
        return str(self._server.make_url("/v1"))

    async def __aenter__(self) -> Self:
        app = web.Application()
        for prefix in ("", "/v1"):
            app.router.add_get(prefix + "/models", self._models)
            app.router.add_post(prefix + "/chat/completions", self._chat)
        self._server = TestServer(app)
        await self._server.start_server()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        if self._server is not None:
            await self._server.close()
            self._server = None

    async def _models(self, _request: web.Request) -> web.Response:
        return web.json_response(
            {"object": "list", "data": [{"id": m, "object": "model"} for m in self._queues]}
        )

    def _answer(self, request: FakeRequest) -> Reply:
        queue = self._queues.get(request.model)
        if queue:
            head = queue[0]
            reply = head(request) if callable(head) else head
            if reply.match is None or reply.match in request.last_input:
                queue.popleft()
                return reply
        self.unscripted.append(request)
        return Reply(self.fallback)

    async def _chat(self, http: web.Request) -> web.StreamResponse:
        body = await http.json()
        request = FakeRequest(
            model=str(body.get("model") or ""),
            messages=list(body.get("messages") or []),
            tools=[
                str((tool.get("function") or {}).get("name") or "")
                for tool in body.get("tools") or []
                if isinstance(tool, dict)
            ],
            stream=bool(body.get("stream")),
        )
        self.requests.append(request)
        reply = self._answer(request)
        calls = [
            {
                "id": f"call_{next(self._ids)}",
                "type": "function",
                "function": {
                    "name": call.name,
                    "arguments": json.dumps(call.args, ensure_ascii=False),
                },
            }
            for call in reply.tool_calls
        ]
        finish = "tool_calls" if calls else "stop"
        usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        common = {"id": f"chatcmpl-{next(self._ids)}", "created": 1, "model": request.model}
        if not request.stream:
            message: dict[str, Any] = {"role": "assistant", "content": reply.text or None}
            if calls:
                message["tool_calls"] = calls
            return web.json_response(
                {
                    **common,
                    "object": "chat.completion",
                    "choices": [{"index": 0, "message": message, "finish_reason": finish}],
                    "usage": usage,
                }
            )
        deltas: list[dict[str, Any]] = [{"role": "assistant", "content": reply.text}]
        if calls:
            deltas.append({"tool_calls": [{"index": i, **call} for i, call in enumerate(calls)]})
        chunks = [
            {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]} for delta in deltas
        ]
        chunks.append({"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]})
        chunks.append({"choices": [], "usage": usage})
        payload = "".join(
            "data: "
            + json.dumps({**common, "object": "chat.completion.chunk", **chunk}, ensure_ascii=False)
            + "\n\n"
            for chunk in chunks
        )
        return web.Response(text=payload + "data: [DONE]\n\n", content_type="text/event-stream")


async def seed_fake_provider(
    client: httpx.AsyncClient, auth: dict[str, str], llm: FakeLLM, models: list[str]
) -> None:
    """Register ``llm`` as the shared provider ``fake`` with one model per Bot."""
    response = await client.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": PROVIDER,
            "kind": "openai",
            "base_url": llm.base_url,
            "api_key": "fake-key",
            "models": [
                {"id": m, "name": m, "enabled": True, "input": ["text"], "thinking": False}
                for m in models
            ],
        },
    )
    response.raise_for_status()


async def create_fake_bot(
    client: httpx.AsyncClient, auth: dict[str, str], name: str, model: str
) -> str:
    """An expert Bot that answers with ``model`` from the fake provider."""
    response = await client.post(
        "/api/agents",
        headers=auth,
        json={
            "name": name,
            "default_model": f"{PROVIDER}/{model}",
            "config": {"providers": [PROVIDER]},
        },
    )
    response.raise_for_status()
    data = response.json()
    return str(data.get("agent_id") or data["id"])
