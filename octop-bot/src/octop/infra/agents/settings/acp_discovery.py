"""Check selected local agents and enable only successfully verified configurations."""

from __future__ import annotations

import asyncio
from typing import Any

from octop.infra.agents.settings.acp import ACPSettingsStore
from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS
from octop.infra.agents.settings.acp_host import acp_host_connect
from octop.infra.agents.settings.execution_engine_catalog import classify_account_error


async def connect_local_agents(
    store: ACPSettingsStore, user_id: int, names: list[str]
) -> tuple[list[dict[str, str]], bool]:
    runners = await asyncio.to_thread(store.load_runners, user_id)
    slots = asyncio.Semaphore(4)

    async def check(name: str) -> dict[str, str]:
        spec = ACP_RUNNERS.get(name)
        if spec is None or name not in runners:
            return {"runner": name, "status": "failed", "detail": "unknown_agent"}
        async with slots:
            try:
                ok, detail = await acp_host_connect(spec, runners[name])
            except OSError:
                return {"runner": name, "status": "failed", "detail": "session_failed"}
        if ok:
            return {"runner": name, "status": "connected"}
        status, reason = classify_account_error(detail)
        if status == "auth_required":
            return {
                "runner": name,
                "status": "needs_login",
                "login_command": spec.login or spec.cli,
            }
        # A runner's arbitrary error text can contain local credentials.
        if detail in {"command_missing", "agent_missing", "node_missing"}:
            reason = detail
        elif "timed out" in detail.lower():
            reason = "session_timeout"
        elif status == "protocol_error":
            reason = "session_failed"
        return {"runner": name, "status": "failed", "detail": reason}

    results = list(await asyncio.gather(*(check(name) for name in dict.fromkeys(names))))
    changed = await asyncio.to_thread(_enable_verified, store, user_id, runners, results)
    return results, changed


def _enable_verified(
    store: ACPSettingsStore,
    user_id: int,
    checked: dict[str, Any],
    results: list[dict[str, str]],
) -> bool:
    """A runner edited during a slow handshake must be checked again before enabling."""
    latest = store.load_runners(user_id)
    changed = False
    for result in results:
        if result["status"] != "connected":
            continue
        name = result["runner"]
        if latest.get(name) != checked[name]:
            result.update(status="failed", detail="configuration_changed")
        elif not latest[name]["enabled"]:
            latest[name]["enabled"] = True
            changed = True
    if changed:
        store.save_runners(user_id, latest)
    return changed
