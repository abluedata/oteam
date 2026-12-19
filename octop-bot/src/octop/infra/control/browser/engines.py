"""Resolve the local ego-lite adapter at dispatch time, including after reload."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from octop.infra.agents.plugins.plugin_tool_defaults import agent_plugin_enabled
from octop.infra.agents.settings.tool_catalog import tools_disabled_set
from octop.infra.control.browser.bindings import Bindings, Rejected

PLUGIN = "plugin-ego-lite"
PRIVATE = "ego_dispatch"
PUBLIC = "ego_browser"


@dataclass(frozen=True)
class EgoEngine:
    fn: Any

    def forget(self, sid: str) -> None:
        discard = self.fn.__globals__.get("forget_binding")
        if discard:
            discard(sid)

    async def __call__(self, op: str, **payload: Any) -> dict[str, Any]:
        flag = self.fn.__globals__["trusted_host"]
        token = flag.set(True)
        try:
            return dict(json.loads(await self.fn(json.dumps({"op": op, **payload}))))
        finally:
            flag.reset(token)


def get_engine(manager: Any, agent_id: str) -> EgoEngine | None:
    from octop_harness.plugins import PluginRegistry

    plugin_manager = getattr(manager, "_plugin_manager", None)
    if not plugin_manager or plugin_manager.global_enabled_map().get(PLUGIN) is False:
        return None
    config = manager.get_config(agent_id)
    plugins = config.get("plugins") or {}
    if not agent_plugin_enabled(plugins, PLUGIN) or {PUBLIC, PRIVATE}.intersection(
        tools_disabled_set(config)
    ):
        return None
    entry = plugins.get(PLUGIN) or {}
    for name in (PUBLIC, PRIVATE):
        if entry.get("tools", {}).get(name, {}).get("enabled") is False:
            return None
    for reg in PluginRegistry().all_tools():
        if (
            reg.plugin_id == PLUGIN
            and reg.name == PRIVATE
            and "trusted_host" in getattr(reg.fn, "__globals__", {})
        ):
            return EgoEngine(reg.fn)
    return None


def for_manager(manager: Any) -> Bindings:
    cached = getattr(manager, "ego_bindings", None)
    if isinstance(cached, Bindings):
        return cached
    repos = manager._repos

    def resolve(uid: int, aid: str, tid: str) -> EgoEngine | None:
        row = repos.thread_repo.get(tid)
        if row is None or row.agent_id != aid or row.user_id != uid:
            return None
        return get_engine(manager, aid)

    hub = Bindings(repos.browser_access, resolve)
    manager.ego_bindings = hub
    return hub


def choices(hub: Bindings, uid: int, aid: str, tid: str) -> dict[str, Any]:
    if not hub.resolve(uid, aid, tid):
        raise Rejected(403, "unavailable")
    pages = hub.repo.pages(uid, aid)
    ids = {p["page_id"] for p in pages}
    return {
        "pages": [{k: p[k] for k in ("name", "page_id", "access")} for p in pages],
        "shortcuts": [
            {k: q[k] for k in ("name", "page_id", "shortcut_id")}
            for q in hub.repo.shortcuts(uid)
            if q["page_id"] in ids
        ],
    }
