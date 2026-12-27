"""Permission-scoped views of independently created ego-lite TaskSpaces."""

from __future__ import annotations

import asyncio
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

Scope = tuple[int, str, str]
Row = dict[str, Any]
Observer = Callable[..., Awaitable[Row]]


def _scope_options(engine: Any, entries: dict[str, Row]) -> Row:
    """A handoff also needs a fresh check of the resource on the original tab."""
    if getattr(engine, "continuous_protocol", None) != 1:
        return {}
    resources = {
        name: page["resource"]
        for name, page in entries.items()
        if page["access"] == "control"
        and (page.get("continuous") is True or getattr(engine, "handoff_protocol", None) == 1)
    }
    return {"resources": resources} if resources else {}


class Rejected(Exception):
    def __init__(self, status: int = 409, reason: str = "stale_state") -> None:
        self.status = status
        self.reason = reason
        super().__init__(reason)


@dataclass
class Watch:
    entries: dict[str, Row]
    expires: float
    parent: Scope | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@dataclass
class Binding:
    scope: Scope
    page: Row
    engine: Any
    space: str
    space_id: int
    session_id: str = field(default_factory=lambda: secrets.token_hex(16))
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    control_epoch: int = 0
    state: str = ""
    candidate: str = ""
    approved: str = ""
    last_attempt: str = ""
    can_fill: bool = False
    parent: Scope | None = None
    transferred: bool = False
    transferable: bool = False

    def public(self) -> Row:
        return {
            "session_id": self.session_id,
            "page_id": self.page["page_id"],
            "can_fill": self.can_fill and self.page["access"] == "control",
            "agent_id": self.scope[1],
            "thread_id": self.scope[2],
            "name": self.page["name"],
            "resource": self.page["resource"],
            "access": self.page["access"],
            "control_epoch": self.control_epoch,
            "state": self.state,
        }

    def update(self, data: Row) -> None:
        state, candidate = data.get("state"), data.get("candidate", "")
        if state not in ("ready", "manual", "paused", "popup"):
            raise Rejected(502, "panel_unavailable")
        can_fill = (
            state == "paused"
            and not candidate
            and data.get("can_fill") is True
            and getattr(self.engine, "secure_fill_protocol", None) == 1
        )
        transferable = (
            state == "ready"
            and not candidate
            and data.get("transferable") is True
            and getattr(self.engine, "handoff_protocol", None) == 1
        )
        if (state, candidate, can_fill, transferable) != (
            self.state,
            self.candidate,
            self.can_fill,
            self.transferable,
        ):
            self.control_epoch += 1
            self.state, self.candidate = state, candidate
            self.can_fill = can_fill
            self.transferable = transferable
        if state != "ready" or candidate != self.approved:
            self.approved = ""


class Bindings:
    def __init__(self, repo: Any, resolve: Callable[..., Any]) -> None:
        self.repo = repo
        self.resolve = resolve
        self.watches: dict[Scope, Watch] = {}
        self.sessions: dict[str, Binding] = {}

    def prepare(
        self, uid: int, aid: str, tid: str, pages: list[Row], *, parent: Scope | None = None
    ) -> list[Row]:
        """Give this private turn opaque names only. Never launch a browser here."""
        now = time.monotonic()
        for key, old in list(self.watches.items()):
            if old.expires <= now:
                self.watches.pop(key)
        scope = (uid, aid, tid)
        watch = self.watches.setdefault(scope, Watch({}, now))
        watch.expires = now + 3600
        watch.parent = parent
        names = {p["page_id"]: (n, p["version"]) for n, p in watch.entries.items()}
        resume = ""
        for s in self.sessions.values():
            if s.scope == scope:
                names[s.page["page_id"]] = (s.space, s.page["version"])
                if s.transferred:
                    resume = s.space
        entries = {}
        for p in pages:
            if p["access"] != "control":
                continue
            name, version = names.get(p["page_id"], ("", 0))
            if not name or version != p["version"]:
                name = "Oteam-" + secrets.token_hex(12)
            if resume and name != resume:
                continue
            entries[name] = p
        watch.entries = entries
        return [
            {
                "space": n,
                "name": p["name"],
                "url": p["url"],
                "resource": p["resource"],
                "continuous": p.get("continuous") is True,
                **({"resume": True} if n == resume else {}),
            }
            for n, p in entries.items()
        ]

    def check(self, s: Binding, *, write: bool = False) -> None:
        uid, aid, _ = s.scope
        p = self.repo.page(uid, aid, s.page["page_id"])
        if (
            p
            and p["access"] == "view"
            and s.page["access"] == "control"
            and p["version"] == s.page["version"] + 1
        ):
            s.page = p
            s.approved = ""
            s.control_epoch += 1
        if (
            not p
            or p["version"] != s.page["version"]
            or self.resolve(*s.scope) is not s.engine
            or self.sessions.get(s.session_id) is not s
        ):
            self.sessions.pop(s.session_id, None)
            raise Rejected(403, "revoked")
        if write and p["access"] != "control":
            raise Rejected(403, "read_only")

    def get(self, uid: int, sid: str) -> Binding:
        s = self.sessions.get(sid)
        if not s or s.scope[0] != uid:
            raise Rejected(404, "unknown_session")
        self.check(s)
        return s

    def audit(self, s: Binding, action: str, status: str) -> None:
        self.repo.event(*s.scope[:2], action, status, policy_version=s.page["version"])

    def transfer(self, s: Binding, target: Scope, page: Row) -> Binding:
        """Replace the panel binding without copying approvals or the previous conversation."""
        watch = self.watches.get(s.scope)
        if watch:
            watch.entries.pop(s.space, None)
        self.sessions.pop(s.session_id)
        new = Binding(target, page, s.engine, s.space, s.space_id, transferred=True)
        new.update({"state": "ready", "transferable": True})
        self.sessions[new.session_id] = new
        self.audit(s, "handoff", "ok")
        self.audit(new, "attach", "ok")
        return new

    async def current(
        self,
        uid: int,
        aid: str,
        tid: str,
        *,
        discover: bool = True,
        observe: Observer | None = None,
    ) -> Binding | None:
        scope = (uid, aid, tid)
        watch = self.watches.get(scope)
        for s in list(self.sessions.values()):
            if s.scope == scope:
                async with s.lock:
                    return s if await self.refresh(s, observe=observe) else None
        if not discover or not watch or watch.expires <= time.monotonic():
            return None
        async with watch.lock:
            for existing in self.sessions.values():
                if existing.scope == scope:
                    return self.get(uid, existing.session_id)
            engine = self.resolve(*scope)
            if engine is None:
                return None
            entries = {
                name: p
                for name, p in watch.entries.items()
                if self.repo.page(uid, aid, p["page_id"]) == p
            }
            if not entries:
                return None
            try:
                data = await (observe or engine.observe)(
                    {n: p["url"] for n, p in entries.items()}, **_scope_options(engine, entries)
                )
            except (RuntimeError, OSError, ValueError, TimeoutError) as exc:
                raise Rejected(503, "panel_unavailable") from exc
            name = data.get("space")
            if not isinstance(name, str):
                return None
            page = entries.get(name)
            if (
                not page
                or type(data.get("space_id")) is not int
                or self.watches.get(scope) is not watch
                or watch.entries.get(name) != page
            ):
                return None
            s = Binding(scope, page, engine, name, data["space_id"], parent=watch.parent)
            s.update(data)
            self.sessions[s.session_id] = s
            self.check(s)
            self.audit(s, "attach", "ok")
            async with s.lock:
                await self._inherit(s, data)
            return s if self.sessions.get(s.session_id) is s else None

    async def _inherit(self, s: Binding, data: Row) -> None:
        # A candidate token alone proves neither destination nor resource.
        # Older panels therefore retain the explicit show flow.
        if (
            s.state != "popup"
            or getattr(s.engine, "continuous_protocol", None) != 1
            or s.page["access"] != "control"
            or s.page.get("continuous") is not True
            or not isinstance(s.candidate, str)
            or not s.candidate
            or s.candidate == s.last_attempt
            or data.get("candidate_url") != s.page["url"]
            or data.get("candidate_resource") != s.page["resource"]
            or data.get("sensitive") is not False
        ):
            return
        self.check(s, write=True)
        s.last_attempt = s.candidate
        s.approved = s.candidate
        try:
            await self.refresh(s, inherit=False)
            if s.state == "ready":
                if s.approved != s.last_attempt:
                    s.update({"state": "paused"})
                    return
                self.audit(s, "show", "ok")
        finally:
            if s.state != "ready":
                s.approved = ""

    async def refresh(
        self,
        s: Binding,
        *,
        frame: bool = False,
        inherit: bool = True,
        observe: Observer | None = None,
    ) -> Row | None:
        self.check(s)
        epoch = s.control_epoch
        try:
            data: Row = await (observe or s.engine.observe)(
                {s.space: s.page["url"]},
                s.space_id,
                approved=s.approved,
                frame=frame,
                **_scope_options(s.engine, {s.space: s.page}),
            )
        except (RuntimeError, OSError, ValueError, TimeoutError) as exc:
            raise Rejected(503, "panel_unavailable") from exc
        self.check(s)
        if epoch != s.control_epoch:
            raise Rejected()
        if data.get("space") != s.space or data.get("space_id") != s.space_id:
            self.sessions.pop(s.session_id, None)
            self.audit(s, "detach", "ok")
            return None
        was_manual = s.state == "manual"
        s.update(data)
        if inherit and not frame and not was_manual:
            await self._inherit(s, data)
            if self.sessions.get(s.session_id) is not s:
                return None
        return data

    async def control(self, s: Binding, action: str, epoch: int) -> None:
        async with s.lock:
            self.check(s, write=True)
            if epoch != s.control_epoch:
                raise Rejected()
            try:
                if action == "take" and s.state in {"ready", "popup", "paused"}:
                    await s.engine.take(s.space, s.space_id)
                    s.update({"state": "manual"})
                elif action == "release" and s.state == "manual":
                    await s.engine.release(s.space, s.space_id)
                    s.update({"state": "paused"})
                    await self.refresh(s)
                elif action == "show" and s.state == "popup" and s.candidate:
                    s.approved = s.candidate
                    s.control_epoch += 1
                    await self.refresh(s, inherit=False)
                else:
                    raise Rejected()
            except (RuntimeError, OSError, ValueError, TimeoutError) as exc:
                self.audit(s, action, "error")
                raise Rejected(409, "panel_unavailable") from exc
            self.check(s, write=True)
            self.audit(s, action, "ok")

    async def frame(self, s: Binding) -> Row:
        async with s.lock:
            self.check(s)
            if s.state != "ready":
                raise Rejected()
            data = await self.refresh(s, frame=True)
            if (
                not data
                or s.state != "ready"
                or not data.get("image")
                or data.get("mime") != "image/png"
            ):
                raise Rejected()
            return {"image": data["image"], "mime": "image/png"}
