"""Keep the ACP tool title when a later update omits it.

Cursor sends ``tool_call`` with a title, then ``tool_call_update`` with only a
status. The harness fills a missing title with ``unknown``, and the chat
catalog translates that to "未知工具". Remember the first real title for each
call so the update keeps the original name.
"""

from __future__ import annotations

from typing import Any

from octop.infra.agents.acp.chief_mcp import CHIEF_TOOLS
from octop.infra.agents.acp.turn import LOOPBACK_NAMES

_INSTALLED = False
_TITLES = "_octop_tool_titles"
_MCP_ACTIONS = "_octop_mcp_actions"
_PLACEHOLDER = "unknown"


def _chief_name(title: str) -> str:
    for prefix in ("octop-agents:", "mcp__octop-agents__", "octop-agents/", "MCP Tool "):
        if title.startswith(prefix):
            name = title[len(prefix) :].strip()
            if name in CHIEF_TOOLS:
                return name
    return title


def permission_with_title(client: Any, call: Any) -> Any:
    """Codex can send just the tool call ID when it pauses for approval."""
    payload = call if isinstance(call, dict) else call.model_dump(by_alias=True, exclude_none=True)
    call_id = payload.get("toolCallId")
    title = str(payload.get("title") or "").strip()
    if title:
        chosen, path = _chief_name(title), None
    else:
        previous = getattr(client, _TITLES, {}).get(call_id)
        chosen, path = getattr(client, _MCP_ACTIONS, {}).get(call_id, (previous, None))
    if not chosen or chosen == payload.get("title"):
        return call
    named = {**payload, "title": chosen}
    if path and not payload.get("locations"):
        named["locations"] = [{"path": path}]
    return named if isinstance(call, dict) else type(call).model_validate(named)


def _remember_mcp_action(client: Any, call_id: str, raw: Any) -> None:
    """Retain only the tool name and delivery path, never the full MCP arguments."""
    if not isinstance(raw, dict) or str(raw.get("server") or "") not in LOOPBACK_NAMES:
        return
    tool = raw.get("tool")
    if not isinstance(tool, str) or not tool:
        return
    args = raw.get("arguments")
    path = args.get("file_path") if isinstance(args, dict) else None
    actions = getattr(client, _MCP_ACTIONS, None)
    if not isinstance(actions, dict):
        actions = {}
        setattr(client, _MCP_ACTIONS, actions)
    actions[call_id] = (tool, path if isinstance(path, str) else None)


def _raw_tool_name(update: Any) -> str:
    title = getattr(update, "title", None)
    if isinstance(title, str):
        text = title.strip()
        if text and text.lower() != _PLACEHOLDER:
            return text
    raw = getattr(update, "raw_input", None)
    if isinstance(raw, dict):
        for key in ("name", "toolName", "tool_name", "tool"):
            value = raw.get(key)
            if isinstance(value, str):
                text = value.strip()
                if text and text.lower() != _PLACEHOLDER:
                    return text
    return ""


def install_acp_tool_titles() -> None:
    """Reuse the first real ACP tool title when a later update has none."""
    global _INSTALLED
    if _INSTALLED:
        return
    from octop_harness.acp.client import ACPHostedClient

    original_event = ACPHostedClient._tool_event_from_state
    original_start = ACPHostedClient.start_prompt

    def start_prompt(self: Any, on_message: Any) -> None:
        setattr(self, _TITLES, {})
        setattr(self, _MCP_ACTIONS, {})
        original_start(self, on_message)

    def _tool_event_from_state(self: Any, update: Any) -> dict[str, Any] | None:
        event = original_event(self, update)
        if not isinstance(event, dict):
            return event
        call_id = str(event.get("call_id") or "")
        remembered = getattr(self, _TITLES, None)
        if not isinstance(remembered, dict):
            remembered = {}
            setattr(self, _TITLES, remembered)
        if call_id:
            _remember_mcp_action(self, call_id, getattr(update, "raw_input", None))
        raw = _raw_tool_name(update)
        current = str(event.get("name") or "")
        if raw:
            chosen = raw
        elif current and current.lower() != _PLACEHOLDER:
            chosen = current
        elif call_id and isinstance(remembered.get(call_id), str):
            chosen = str(remembered[call_id])
        else:
            chosen = current
        chosen = _chief_name(chosen)
        if call_id and chosen and chosen.lower() != _PLACEHOLDER:
            remembered[call_id] = chosen
            event["name"] = chosen
            event["title"] = chosen
            event["detail"] = chosen
        return event

    ACPHostedClient.start_prompt = start_prompt  # type: ignore[method-assign]
    ACPHostedClient._tool_event_from_state = _tool_event_from_state  # type: ignore[method-assign]
    _INSTALLED = True


__all__ = ["install_acp_tool_titles", "permission_with_title"]
