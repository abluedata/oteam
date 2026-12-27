"""Offer a native draft for an unhandled Antigravity dispatch. Never replay a tool."""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any

from octop.i18n import tr
from octop.infra.agents.acp.chief_mcp import active_chief_turn, chief_rpc
from octop.infra.db.services import SharedServices
from octop.infra.utils.ulid import new_ulid

_DELEGATE = "octop_bot_delegate"
_PROPOSE = "octop_bot_propose_dispatch"
_MISSING = 'unknown tool: "call_mcp_tool" — check spelling'
_Send = Callable[[dict[str, Any], bool], Awaitable[None]]


def _arguments(raw: str) -> dict[str, Any] | None:
    try:
        data = json.loads(raw)
    except (ValueError, TypeError, RecursionError):
        return None
    if (
        not isinstance(data, dict)
        or data.get("ServerName") != "octop-agents"
        or data.get("ToolName") != _DELEGATE
        or set(data) != {"ServerName", "ToolName", "Arguments"}
    ):
        return None
    args = data["Arguments"]
    # Never silently drop options (especially workspaces, splits or team members).
    if (
        not isinstance(args, dict)
        or not args.keys() <= {"assistant", "collaboration", "refs", "public_sources"}
        or args.get("collaboration", "single") != "single"
        or not isinstance(args.get("assistant"), str)
    ):
        return None
    for key in ("refs", "public_sources"):
        values = args.get(key, [])
        if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
            return None
    return args


class DispatchRecovery:
    """Correlate a single live ACP call. Only hold prose following the exact failure."""

    def __init__(self, tid: str, send: _Send) -> None:
        self.tid = tid
        self.send = send
        self.call_id = ""
        self.args: dict[str, Any] | None = None
        self.missing = False
        self.blocked = False
        self.tail: list[tuple[dict[str, Any], bool]] = []

    async def observe(self, event: dict[str, Any], last: bool) -> None:
        kind = event.get("type")
        if kind == "permission_request" or (self.missing and kind in {"tool_start", "tool_update"}):
            self.blocked = True
            await self.flush()
        if self.missing and kind == "text_delta" and not self.blocked:
            if len(self.tail) < 1024:
                self.tail.append((event, last))
                return
            self.blocked = True
            await self.flush()
        if not self.blocked and kind in {"tool_start", "tool_update"}:
            cid = event.get("call_id")
            if isinstance(cid, str) and cid and event.get("name") == _DELEGATE:
                if self.call_id and self.call_id != cid:
                    self.blocked = True
                self.call_id = cid
                if event.get("args"):
                    args = _arguments(event["args"])
                    if not args or (self.args and self.args != args):
                        self.blocked = True
                    self.args = args
                if event.get("status") == "failed" and event.get("output") == _MISSING:
                    self.missing = self.args is not None
                elif event.get("status") in {"completed", "failed"}:
                    self.blocked = True
        await self.send(event, last)

    async def flush(self) -> None:
        for event, last in self.tail:
            await self.send(event, last)
        self.tail.clear()

    async def finish(self, result: dict[str, Any]) -> None:
        if not self.missing or self.blocked or result.get("status") != "completed":
            await self.flush()
            return
        active = active_chief_turn(self.tid)
        if not active or not self.args:
            await self.flush()
            return
        manager, scope = active
        ctx = scope.chief_context or {}
        turn = ctx.get("personal_request") or {}
        if (
            ctx.get("chief_rpc_received")
            or turn.get("can_dispatch") is not True
            or self.args["assistant"] not in turn.get("assistant_ids", [])
        ):
            await self.flush()
            return
        text = turn["text"].strip()
        call_id = new_ulid()
        args = {**self.args, "title": text[:120], "summary": text}
        body = {
            "id": call_id,
            "method": "tools/call",
            "params": {"name": _PROPOSE, "arguments": args},
        }
        services = SharedServices(manager._paths, manager._config, manager._repos)
        response = await chief_rpc(body, scope, manager, services)
        reply = response["result"]
        output = reply["content"][0]["text"]
        if reply["isError"] or json.loads(output).get("type") != "dispatch_proposal":
            await self.flush()
            return
        self.tail.clear()
        await self.send(
            {
                "type": "tool_start",
                "name": _PROPOSE,
                "call_id": call_id,
                "args": json.dumps(args, ensure_ascii=False),
                "status": "completed",
                "output": output,
            },
            True,
        )
        note = tr("octop_bot.dispatch_recovery", ctx["locale"])
        result["event"] = {"type": "text", "text": note, "is_chunk": False}
        await self.send({"type": "text_delta", "text": note}, False)


def observe_dispatch(tid: str, runner: str, kwargs: dict[str, Any]) -> DispatchRecovery | None:
    active = active_chief_turn(tid)
    if not active or runner != "antigravity" or not callable(kwargs.get("on_message")):
        return None
    _, scope = active
    if not {_DELEGATE, _PROPOSE}.issubset(scope.tools):
        return None
    recovery = DispatchRecovery(tid, kwargs["on_message"])
    kwargs["on_message"] = recovery.observe
    return recovery
