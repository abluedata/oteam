"""Private chief tools for the active dashboard turn of a managed runner."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

from octop.i18n import tr
from octop.infra.agents.acp.mcp_tools import dispatch, tool_card
from octop.infra.agents.bot_workspace import chief_key
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.goals import module_allowed
from octop.infra.organization.personal_experts import private_task_thread
from octop.infra.utils.mcp_jsonrpc import mcp_text_result

if TYPE_CHECKING:
    from .delegation import AgentScope

_TASK_TOOLS = (
    "octop_bot_delegate",
    "octop_bot_tell_task",
    "octop_bot_reply_task",
    "octop_bot_propose_dispatch",
    "octop_bot_progress",
)
CHIEF_TOOLS = ("octop_bot_roster", "octop_bot_create", "octop_bot_create_group", *_TASK_TOOLS)
_PAUSED: dict[tuple[str, str], tuple[AgentScope, dict[str, Any]]] = {}


_ACTIVE: ContextVar[tuple[Any, AgentScope] | None] = ContextVar("chief_turn", default=None)


def active_chief_turn(tid: str) -> tuple[Any, AgentScope] | None:
    active = _ACTIVE.get()
    if active and active[1].thread_id == tid and active[1].chief_context is not None:
        return active
    return None


_TEXT_CHAT: ContextVar[tuple[str, str, str] | None] = ContextVar("chief_text_chat", default=None)


def text_chat_actor(tid: str) -> tuple[str, str] | None:
    chat = _TEXT_CHAT.get()
    return (chat[0], chat[1]) if chat and chat[2] == tid else None


def owns_thread(manager: Any, owner: int, agent: str, tid: str) -> bool:
    try:
        db = manager._repos.db
        chief = manager.get_row(agent)
        return bool(
            chief
            and chief.enabled
            and chief.user_id == owner
            and private_task_thread(db, owner, tid).agent_id == agent
            and module_allowed(db, owner)
        )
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
    from octop.infra.agents.private_context import private_tool_allowed

    cfg = request.get("configurable") or {}
    if not tid or cfg.get("octop_bot_browser") is not True:
        return (), ""
    if not await asyncio.to_thread(owns_thread, manager, owner, agent, tid):
        return (), ""
    chief = await asyncio.to_thread(manager._repos.settings_repo.get, chief_key(owner))
    if agent != chief and (cfg.get("personal_request") or {}).get("version") != 2:
        return (), ""
    limits = (request.get("allowed_tools"), cfg.get("allowed_tools"))
    tools = tuple(
        t
        for t in (CHIEF_TOOLS if agent == chief else _TASK_TOOLS)
        if t in enabled
        and private_tool_allowed(cfg, t)
        and all(names is None or t in names for names in limits)
    )
    if not tools:
        return (), ""
    prompt = tr("octop_bot.managed_prompt", cfg.get("locale") or "en") if agent == chief else ""
    return tools, "\n".join(filter(None, (prompt, cfg.get(CONFIG_KEY))))


def discard_paused_turn(agent: str, tid: str) -> None:
    _PAUSED.pop((agent, tid), None)


@contextmanager
def bind_chief_turn(
    agent: str, tid: str, request: dict[str, Any] | None = None, *, manager: Any = None
) -> Iterator[Callable[[Any], None]]:
    # The adapter reuses its MCP URL between turns. Never keep an old message
    # on a retained scope or accept an identity or a task from MCP arguments.
    key = (agent, tid)
    paused = _PAUSED.pop(key, None)
    scope: AgentScope | None = None
    cfg: dict[str, Any] = {}
    if request is not None:
        cfg = request.get("configurable") or {}
        scope = request.pop("_chief_mcp_scope", None)
        if scope and (scope.from_agent_id, scope.thread_id) != key:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if scope:
            scope.chief_context = {
                "octop_bot_browser": True,
                "octop_bot_text_only": cfg.get("octop_bot_text_only"),
                "chief_scoped_yolo": cfg.get("chief_scoped_yolo") is True,
                "user": scope.user_id,
                "agent_id": scope.from_agent_id,
                "thread_id": scope.thread_id,
                "locale": request["configurable"].get("locale") or "en",
                "personal_request": request["configurable"].get("personal_request"),
            }
    elif paused:
        scope, ctx = paused
        scope.chief_context = ctx
        cfg = ctx

    def observe(chunk: Any) -> None:
        if (
            scope
            and scope.chief_context
            and isinstance(chunk, dict)
            and chunk.get("type") == "hitl_required"
        ):
            _PAUSED[key] = (scope, scope.chief_context)

    owner = str(request.get("user") if request else cfg.get("user"))
    identity = (owner, agent, tid) if cfg.get("octop_bot_text_only") else None
    active_token = _ACTIVE.set((manager, scope) if manager and scope and identity else None)
    token = _TEXT_CHAT.set(identity)
    try:
        yield observe
    finally:
        _ACTIVE.reset(active_token)
        _TEXT_CHAT.reset(token)
        if scope:
            scope.chief_context = None


async def chief_rpc(
    body: dict[str, Any], scope: AgentScope, manager: Any, services: SharedServices
) -> dict[str, Any]:
    from octop.infra.agents.bot_tools import chief_tools, expert_chat_tools

    ctx = scope.chief_context
    if ctx is not None and body.get("method") == "tools/call":
        ctx["chief_rpc_received"] = True
    if (
        ctx is None
        or not await asyncio.to_thread(
            owns_thread, manager, scope.user_id, scope.from_agent_id, scope.thread_id
        )
        or ctx is not scope.chief_context
    ):
        return mcp_text_result(body.get("id"), "Private turn unavailable", failed=True)
    chief = await asyncio.to_thread(services.settings_repo.get, chief_key(scope.user_id))
    if ctx is not scope.chief_context:
        return mcp_text_result(body.get("id"), "Private turn unavailable", failed=True)
    factory = chief_tools if scope.from_agent_id == chief else expert_chat_tools
    tools = [
        tool
        for tool in factory(manager, services, scope.from_agent_id, scope.user_id)
        if tool.name in scope.tools and tool.name in CHIEF_TOOLS
    ]
    if body.get("method") == "tools/list":
        return {"tools": [tool_card(t) for t in tools]}
    return await dispatch(body, server_name="octop-agents", tools=tools, config=ctx)
