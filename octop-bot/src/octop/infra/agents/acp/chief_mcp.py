"""Private chief tools for the active dashboard turn of a managed runner."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any

from octop.i18n import tr
from octop.infra.agents.acp.mcp_tools import dispatch, tool_card
from octop.infra.db.services import SharedServices
from octop.infra.errors import OctopError
from octop.infra.organization.personal_experts import private_chief_thread
from octop.infra.utils.mcp_jsonrpc import mcp_text_result

if TYPE_CHECKING:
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
    return await dispatch(body, server_name="octop-agents", tools=tools, config=ctx)
