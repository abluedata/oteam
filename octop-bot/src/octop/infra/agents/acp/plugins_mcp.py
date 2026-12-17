"""Loopback MCP for the plugin tools enabled on this expert."""

from __future__ import annotations

import json
import secrets
from dataclasses import dataclass
from typing import Any

from octop.infra.agents.acp.mcp_tools import dispatch

_SCOPES: dict[str, PluginScope] = {}
_TOKENS: dict[tuple[str, tuple[str, ...], int | None, str], str] = {}

_RESERVED = frozenset(
    {
        "cronjob_list",
        "cronjob_get",
        "cronjob_create",
        "cronjob_update",
        "cronjob_delete",
        "cronjob_run_now",
        "memory_search",
        "memory_get",
        "memory_save",
        "send_file_to_user",
        "ask_agent",
        "agent_list",
        "search_knowledge",
    }
)


@dataclass(frozen=True)
class PluginScope:
    agent_id: str
    user_id: int | None = None
    thread_id: str = ""

    def tools(self, manager: Any, config: dict[str, Any]) -> list[Any]:
        return plugin_tools(
            manager, config, agent_id=self.agent_id, user_id=self.user_id, thread_id=self.thread_id
        )


def plugin_scope(token: str) -> PluginScope | None:
    return _SCOPES.get(token)


def retain_plugin_scope(
    agent_id: str, tool_names: tuple[str, ...], *, user_id: int | None = None, thread_id: str = ""
) -> str:
    """Change the token when the enabled tool set changes, so the session reloads."""
    if "ego_browser" not in tool_names:
        user_id, thread_id = None, ""
    key = (agent_id, tool_names, user_id, thread_id)
    token = _TOKENS.get(key)
    if token is None:
        token = secrets.token_urlsafe(32)
        _TOKENS[key] = token
    _SCOPES[token] = PluginScope(agent_id, user_id, thread_id)
    return token


def plugin_tools(
    manager: Any,
    config: dict[str, Any],
    *,
    agent_id: str = "",
    user_id: int | None = None,
    thread_id: str = "",
) -> list[Any]:
    """Enabled plugin tools, with the same names a native expert would expose."""
    plugin_manager = getattr(manager, "_plugin_manager", None)
    if plugin_manager is None:
        return []
    from octop_harness.plugins import PluginRegistry, build_plugin_tools

    from octop.infra.agents.plugins.plugin_tool_defaults import (
        agent_plugin_enabled,
        expand_plugin_tools_default_on,
    )
    from octop.infra.agents.plugins.plugin_tool_names import sanitize_plugin_tool_names
    from octop.infra.agents.settings.tool_catalog import tools_disabled_set

    global_plugins = plugin_manager.global_enabled_map()
    if not isinstance(global_plugins, dict):
        global_plugins = {}
    registered = [(reg.plugin_id, reg.name) for reg in PluginRegistry().all_tools()]
    agent_plugins = config.get("plugins")
    agent_plugins_map = agent_plugins if isinstance(agent_plugins, dict) else {}
    effective = dict(global_plugins)
    for plugin in PluginRegistry().list_plugins():
        if not agent_plugin_enabled(agent_plugins_map, plugin.manifest.id):
            effective[plugin.manifest.id] = False
    mount = expand_plugin_tools_default_on(
        agent_plugins_map,
        registered_tools=registered,
        global_plugins=effective,
    )
    tools = build_plugin_tools(agent_plugins=mount, global_plugins=effective)
    disabled = tools_disabled_set(config)
    tools = [tool for tool in tools if str(getattr(tool, "name", "")) not in disabled]
    from octop.infra.control.browser.observation import scoped_tools

    tools = scoped_tools(tools, manager, agent_id, user_id=user_id, thread_id=thread_id)
    return sanitize_plugin_tool_names(tools, reserved=set(_RESERVED))


def plugin_tool_configs(config: dict[str, Any]) -> dict[str, Any]:
    from octop_harness.plugins import collect_plugin_tool_configs

    plugins = config.get("plugins")
    return collect_plugin_tool_configs(plugins if isinstance(plugins, dict) else None)


async def handle_plugins_mcp(
    body: dict[str, Any],
    *,
    tools: list[Any],
    tool_configs: dict[str, Any] | None = None,
) -> dict[str, Any]:
    response = await dispatch(
        body,
        server_name="octop-plugins",
        tools=tools,
        config={"plugin_tool_configs": tool_configs or {}},
    )

    params = body.get("params") or {}
    if (
        isinstance(params, dict)
        and params.get("name") == "ego_browser"
        and body.get("method") == "tools/call"
    ):
        result = response.get("result", {})
        content = result.get("content", [])
        if content and content[0].get("text", "").startswith("["):
            parts = json.loads(content[0]["text"])
            if len(parts) == 2 and parts[1].get("type") == "image_url":
                prefix, data = parts[1]["image_url"]["url"].split(",", 1)
                result["content"] = [
                    parts[0],
                    {"type": "image", "mimeType": prefix[5:].split(";")[0], "data": data},
                ]
    return response
