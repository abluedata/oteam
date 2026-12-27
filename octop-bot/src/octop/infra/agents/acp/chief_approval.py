"""Single-use approvals for the active private chief's own MCP tools."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from octop.infra.agents.acp.chief_mcp import CHIEF_TOOLS

if TYPE_CHECKING:
    from octop.infra.agents.acp.delegation import AgentScope


class ChiefApproval:
    def __init__(self, session_id: str, scope: AgentScope, ctx: dict[str, Any]) -> None:
        self.session_id = session_id
        self.scope = scope
        self.ctx = ctx
        self.seen: set[str] = set()
        self.pending: dict[str, dict[str, Any]] = {}

    def observe(self, key: str, update: Any) -> None:
        from acp.schema import ToolCallStart

        raw = update.raw_input
        if update.status in ("completed", "failed"):
            self.pending.pop(key, None)
            self.seen.add(key)
            return
        if not isinstance(update, ToolCallStart):
            if raw is not None and raw != self.pending.get(key):
                self.pending.pop(key, None)
            return
        if key in self.seen:
            self.pending.pop(key, None)
            return
        self.seen.add(key)
        if not isinstance(raw, dict):
            return
        if set(raw) == {"ServerName", "ToolName", "Arguments"}:
            server, tool, args = raw["ServerName"], raw["ToolName"], raw["Arguments"]
        elif set(raw) == {"server", "tool", "arguments"}:
            server, tool, args = raw["server"], raw["tool"], raw["arguments"]
        else:
            return
        if server != "octop-agents" or not isinstance(args, dict):
            return
        if (
            tool in CHIEF_TOOLS
            and tool in self.scope.tools
            and update.name in (None, tool, "call_mcp_tool", f"mcp__octop-agents__{tool}")
        ):
            self.pending[key] = raw

    def consume(self, sid: str, call: Any, flag: Any) -> bool:
        raw = self.pending.pop(getattr(call, "tool_call_id", ""), None)
        if not raw or sid != self.session_id or self.scope.chief_context is not self.ctx:
            return False
        if flag is not True and not (flag is None and "ServerName" in raw):
            return False
        tool = raw.get("ToolName", raw.get("tool"))
        return bool(
            call.status not in ("completed", "failed")
            and call.name in (None, tool, "call_mcp_tool", f"mcp__octop-agents__{tool}")
            and (call.raw_input is None or call.raw_input == raw)
        )
