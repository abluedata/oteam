"""Coordinate independent member tasks and owner-requested TaskSpace transfers."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from octop.infra.agents.bot_workspace import is_private_bot
from octop.infra.control.browser.bindings import Binding, Rejected, Row, Scope
from octop.infra.control.browser.conversations import conversation_root, owned_agent, skill_enabled
from octop.infra.control.browser.engines import for_manager, get_engine
from octop.infra.gateway.threads import ThreadRegistry


class BrowserCollaboration:
    def __init__(self, runtime: Any) -> None:
        self.manager = runtime.agent_registry
        self.gateway = runtime.gateway
        self.hub = for_manager(self.manager)

    def busy(self, scope: Scope) -> bool:
        uid, aid, tid = scope
        return bool(
            self.manager.is_agent_active(aid)
            or self.gateway.ws_hub.is_turn_active(tid)
            or self.gateway.processor.hitl_coordinator.store.resolve_pending_for_thread(
                tid, agent_id=aid, user_id=uid
            )
        )

    def describe(self, s: Binding) -> Row:
        self.hub.check(s)
        row = self.manager.get_row(s.scope[1])
        idle = not self.busy(s.scope)
        return {
            **s.public(),
            "agent_name": row.name,
            "parent_agent_id": s.parent[1] if s.parent else None,
            "parent_thread_id": s.parent[2] if s.parent else None,
            "can_handoff": s.transferable
            and s.page["access"] == "control"
            and idle
            and not is_private_bot(row),
            "can_continue": idle and s.page["access"] == "control",
        }

    async def state(self, scope: Scope, *, discover: bool) -> Row:
        uid, aid, tid = scope
        empty: Row = {"available": False, "session": None, "members": []}
        if not owned_agent(self.manager.get_row(aid), uid, team=True):
            return empty
        root = conversation_root(self.manager, scope) if tid else scope
        if not root or (engine := get_engine(self.manager, aid)) is None:
            return empty
        scopes = [scope]
        if tid and root == scope:
            scopes.extend(s.scope for s in self.hub.sessions.values() if s.parent == scope)
            if discover:
                now = time.monotonic()
                scopes.extend(
                    child
                    for child, watch in self.hub.watches.items()
                    if watch.parent == scope
                    and watch.entries
                    and watch.expires > now
                    and child not in scopes
                )

        group_observer = getattr(engine, "group_observer", None)
        observe = group_observer() if len(scopes) > 1 and group_observer else None

        async def current(key: Scope) -> Binding | Rejected | None:
            try:
                return await self.hub.current(*key, discover=discover, observe=observe)
            except Rejected as exc:
                return None if exc.status == 403 else exc

        active = await asyncio.gather(*(current(key) for key in scopes))
        result: Row = {**empty, "available": True}
        failure = None
        for s in active:
            if isinstance(s, Rejected):
                failure = s
                continue
            if not s:
                continue
            try:
                if s.scope == scope:
                    result["session"] = self.describe(s)
                elif s.parent == scope and conversation_root(self.manager, s.scope) == scope:
                    result["members"].append(self.describe(s))
            except Rejected as exc:
                if exc.status != 403:
                    failure = exc
        if failure and not result["session"] and not result["members"]:
            raise failure
        return result

    def target_page(self, s: Binding, row: Any) -> Row | None:
        uid, aid, _ = s.scope
        if (
            not owned_agent(row, uid)
            or row.agent_id == aid
            or is_private_bot(row)
            or self.manager.is_agent_active(row.agent_id)
            or not skill_enabled(self.manager, row.agent_id)
            or get_engine(self.manager, row.agent_id) is not s.engine
        ):
            return None
        page: Row | None = self.hub.repo.page(uid, row.agent_id, s.page["page_id"])
        return page if page and page["access"] == "control" else None

    def targets(self, s: Binding) -> list[Row]:
        if not self.describe(s)["can_handoff"]:
            return []
        return [
            {"agent_id": row.agent_id, "name": row.name, "grant_version": page["version"]}
            for row in self.manager.list_agents(s.scope[0])
            if (page := self.target_page(s, row))
        ]

    async def handoff(self, s: Binding, epoch: int, aid: str, version: int) -> Binding:
        async with s.lock:
            self.hub.check(s, write=True)
            if epoch != s.control_epoch or not self.describe(s)["can_handoff"]:
                raise Rejected()
            target = self.target_page(s, self.manager.get_row(aid))
            if not target or target["version"] != version:
                raise Rejected(403, "target_unavailable")
            # The CLI call yields. Check both authorizations and turn activity again.
            if not await self.hub.refresh(s, inherit=False):
                raise Rejected()
            if epoch != s.control_epoch or not self.describe(s)["can_handoff"]:
                raise Rejected()
            if self.target_page(s, self.manager.get_row(aid)) != target:
                raise Rejected(403, "target_unavailable")
            uid = s.scope[0]
            tid = self.gateway.thread_registry.create_thread(
                agent_id=aid,
                user_id=uid,
                channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
                session_key=ThreadRegistry.dashboard_key(agent_id=aid, user_id=uid),
                title=target["name"],
            )
            return self.hub.transfer(s, (uid, aid, tid), target)
