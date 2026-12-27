"""Resolve an optional ego-lite panel. There are no model-facing plugin tools."""

from __future__ import annotations

from typing import Any

from octop.infra.agents.plugins.plugin_tool_defaults import agent_plugin_enabled
from octop.infra.control.browser.bindings import Bindings
from octop.infra.control.browser.conversations import conversation_root, skill_enabled

PLUGIN = "plugin-ego-lite"


def get_engine(manager: Any, agent_id: str) -> Any | None:
    from octop_harness.plugins import PluginRegistry

    plugins = getattr(manager, "_plugin_manager", None)
    if not plugins or plugins.global_enabled_map().get(PLUGIN) is False:
        return None
    if not agent_plugin_enabled(manager.get_config(agent_id).get("plugins"), PLUGIN):
        return None
    loaded = PluginRegistry().get(PLUGIN)
    panel = getattr(loaded.context, "ego_panel", None) if loaded and not loaded.tools else None
    return panel if getattr(panel, "protocol", None) == 1 else None


def for_manager(manager: Any) -> Bindings:
    cached = getattr(manager, "ego_bindings", None)
    if isinstance(cached, Bindings):
        return cached
    repos = manager._repos

    def resolve(uid: int, aid: str, tid: str) -> Any | None:
        if not conversation_root(manager, (uid, aid, tid)) or not skill_enabled(manager, aid):
            return None
        return get_engine(manager, aid)

    hub = Bindings(repos.browser_access, resolve)
    manager.ego_bindings = hub
    return hub
