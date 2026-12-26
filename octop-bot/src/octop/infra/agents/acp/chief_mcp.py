"""Private chief tools for the active dashboard turn of a managed runner."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any

from octop.i18n import tr
from octop.infra.agents.acp.mcp_tools import dispatch, tool_card
from octop.infra.db.services import SharedServices
from octop.infra.errors import OctopError
from octop.infra.organization.personal_experts import (
    personal_experts,
    private_chief_thread,
    requested_experts,
)
from octop.infra.organization.personal_intent import decide
from octop.infra.run_control import ControlError
from octop.infra.utils.mcp_jsonrpc import mcp_text_result

if TYPE_CHECKING:
    from langchain_core.messages import BaseMessage

    from .delegation import AgentScope

CHIEF_TOOLS = (
    "octop_bot_roster",
    "octop_bot_create",
    "octop_bot_create_group",
    "octop_bot_delegate",
    "octop_bot_propose_dispatch",
    "octop_bot_progress",
)
_PAUSED: dict[tuple[str, str], tuple[AgentScope, dict[str, Any]]] = {}


def owns_thread(manager: Any, owner: int, agent: str, tid: str) -> bool:
    try:
        return private_chief_thread(manager._repos.db, owner, tid).agent_id == agent
    except OctopError:
        return False


async def chief_capabilities(
    manager: Any,
    request: dict[str, Any],
    agent: str,
    owner: int,
    tid: str,
    enabled: tuple[str, ...],
) -> tuple[tuple[str, ...], str]:
    from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY

    cfg = request.get("configurable") or {}
    if not tid or cfg.get("octop_bot_browser") is not True:
        return (), ""
    if not await asyncio.to_thread(owns_thread, manager, owner, agent, tid):
        return (), ""
    allowed = request.get("allowed_tools")
    tools = tuple(t for t in CHIEF_TOOLS if t in enabled and (allowed is None or t in allowed))
    if not tools:
        return (), ""
    prompt = tr("octop_bot.managed_prompt", cfg.get("locale") or "en")
    return tools, "\n".join(filter(None, (prompt, cfg.get(CONFIG_KEY))))


async def chief_reply(manager: Any, request: dict[str, Any]) -> list[BaseMessage] | None:
    """Resolve an unavailable addressee before starting a managed private chat."""
    scope: AgentScope | None = request.get("_chief_mcp_scope")
    if not scope or "octop_bot_delegate" not in scope.tools or not request.get("messages"):
        return None
    cfg = request["configurable"]
    turn = cfg.get("personal_request") or {}
    text = (turn.get("text") or "").strip()
    if not turn.get("message_id") or decide(text) != "execute":
        return None
    roster = await asyncio.to_thread(
        personal_experts, manager.personal_tasks.db, scope.user_id, bound=True
    )
    try:
        requested_experts(text, roster)
    except ControlError as exc:
        if exc.code != "expert_unavailable":
            raise
    else:
        return None

    from langchain_core.messages import AIMessage, HumanMessage
    from octop_harness.request import ChatRequest

    last = ChatRequest(messages=request["messages"]).normalize_messages()[-1]
    if not isinstance(last, HumanMessage):
        return None
    reply = AIMessage(
        content=tr("octop_bot.expert_unavailable", cfg.get("locale") or "en"),
        id=f"unavailable:{turn['message_id']}",
    )
    agent = manager.get_agent(scope.from_agent_id)
    saved: list[BaseMessage] = await agent.aappend_messages(scope.thread_id, [last, reply])
    return saved


def discard_paused_turn(agent: str, tid: str) -> None:
    _PAUSED.pop((agent, tid), None)


@contextmanager
def bind_chief_turn(
    agent: str, tid: str, request: dict[str, Any] | None = None
) -> Iterator[Callable[[Any], None]]:
    # The adapter reuses its MCP URL between turns. Never keep an old message
    # on a retained scope or accept an identity or a task from MCP arguments.
    key = (agent, tid)
    paused = _PAUSED.pop(key, None)
    scope: AgentScope | None = None
    if request is not None:
        scope = request.pop("_chief_mcp_scope", None)
        if scope:
            scope.chief_context = {
                "octop_bot_browser": True,
                "user": scope.user_id,
                "agent_id": scope.from_agent_id,
                "thread_id": scope.thread_id,
                "locale": request["configurable"].get("locale") or "en",
                "personal_request": request["configurable"].get("personal_request"),
            }
    elif paused:
        scope, ctx = paused
        scope.chief_context = ctx

    def observe(chunk: Any) -> None:
        if (
            scope
            and scope.chief_context
            and isinstance(chunk, dict)
            and chunk.get("type") == "hitl_required"
        ):
            _PAUSED[key] = (scope, scope.chief_context)

    try:
        yield observe
    finally:
        if scope:
            scope.chief_context = None


async def chief_rpc(
    body: dict[str, Any], scope: AgentScope, manager: Any, services: SharedServices
) -> dict[str, Any]:
    from octop.infra.agents.bot_tools import chief_tools

    ctx = scope.chief_context
    if ctx is None or not await asyncio.to_thread(
        owns_thread, manager, scope.user_id, scope.from_agent_id, scope.thread_id
    ):
        return mcp_text_result(body.get("id"), "Private turn unavailable", failed=True)
    tools = [
        tool
        for tool in chief_tools(manager, services, scope.from_agent_id, scope.user_id)
        if tool.name in scope.tools and tool.name in CHIEF_TOOLS
    ]
    if body.get("method") == "tools/list":
        return {"tools": [tool_card(t) for t in tools]}
    if (body.get("params") or {}).get("name") != "octop_bot_delegate":
        return await dispatch(body, server_name="octop-agents", tools=tools, config=ctx)

    # Concurrent retries share the rejection only within this bound turn.
    async with ctx.setdefault("delegate_lock", asyncio.Lock()):
        if "delegate_rejection" in ctx:
            return mcp_text_result(body.get("id"), ctx["delegate_rejection"])
        response = await dispatch(body, server_name="octop-agents", tools=tools, config=ctx)
        result = response["result"]
        if not result.get("isError"):
            payload = json.loads(result["content"][0]["text"])
            if payload.get("reason") == "expert_unavailable" and not payload.get("started"):
                payload.update(
                    retryable=False, message=tr("octop_bot.expert_unavailable", ctx["locale"])
                )
                ctx["delegate_rejection"] = json.dumps(payload, ensure_ascii=False)
                return mcp_text_result(body.get("id"), ctx["delegate_rejection"])
        return response
