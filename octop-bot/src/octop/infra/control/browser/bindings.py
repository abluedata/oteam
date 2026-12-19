"""Authoritative, process-local browser ownership. Never persist live handles."""

from __future__ import annotations

import asyncio
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit


class Rejected(Exception):
    def __init__(self, status: int = 409, reason: str = "stale_state") -> None:
        self.status = status
        self.reason = reason
        super().__init__(reason)


@dataclass
class Binding:
    uid: int
    agent_id: str
    thread_id: str
    page: dict[str, Any]
    engine: Any
    session_id: str = field(default_factory=lambda: secrets.token_hex(16))
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    control_epoch: int = 1
    page_revision: int = 1
    state: str = "starting"
    error: str = ""
    tab_id: str = ""
    popup: str = ""
    allow_vision: bool = False
    deadline: float = 0
    last_frame: dict[str, Any] = field(default_factory=dict)
    frame_at: float = 0
    model_frame: bool = False
    actions: set[str] = field(default_factory=set)
    steps: list[dict[str, str]] = field(default_factory=list)
    shortcut_id: str = ""
    model_actions: int = 0
    review_steps: int | None = None

    def public(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "agent_id": self.agent_id,
            "thread_id": self.thread_id,
            "page_id": self.page["page_id"],
            "name": self.page["name"],
            "resource": self.page["resource"],
            "access": self.page["access"],
            "control_epoch": self.control_epoch,
            "page_revision": self.page_revision,
            "state": self.state,
            "error": self.error,
            "tab_id": self.tab_id,
            "allow_vision": self.allow_vision,
            "review_steps": self.review_steps,
            "step_kind": self.steps[0]["kind"] if self.steps else "",
            "next_step": self.steps[0]["value"] if self.steps else "",
        }

    def update(self, state: str, error: str = "") -> None:
        self.control_epoch += 1
        self.state, self.error = state, error
        self.last_frame = {}
        if state not in ("ready", "manual"):
            self.allow_vision = False


class Bindings:
    def __init__(self, repo: Any, resolve: Callable[..., Any]) -> None:
        self.repo = repo
        self.resolve = resolve
        self.sessions: dict[str, Binding] = {}

    def check(self, s: Binding, *, write: bool = False) -> None:
        p = self.repo.page(s.uid, s.agent_id, s.page["page_id"])
        engine = self.resolve(s.uid, s.agent_id, s.thread_id)
        if (
            p
            and p["access"] == "view"
            and s.page["access"] == "control"
            and p["version"] == s.page["version"] + 1
            and s.state in ("ready", "manual")
        ):
            # Downgrade the existing view without inheriting prior frame/input consent.
            s.page = p
            s.allow_vision = False
            s.update("ready")
        if not p or engine is None or engine != s.engine or p["version"] != s.page["version"]:
            s.update("paused", "revoked")
            self.sessions.pop(s.session_id, None)
            forget = getattr(s.engine, "forget", None)
            if forget:
                forget(s.session_id)
            raise Rejected(403, "revoked")
        if write and p["access"] != "control":
            raise Rejected(403, "read_only")

    def get(self, uid: int, sid: str) -> Binding:
        s = self.sessions.get(sid)
        if not s or s.uid != uid:
            raise Rejected(404, "unknown_session")
        self.check(s)
        return s

    def current(self, uid: int, agent_id: str, thread_id: str) -> Binding | None:
        for s in self.sessions.values():
            if (s.uid, s.agent_id, s.thread_id) == (uid, agent_id, thread_id):
                return self.get(uid, s.session_id)
        return None

    async def call(self, s: Binding, op: str, **args: Any) -> dict[str, Any]:
        self.check(s, write=op not in ("frame", "inspect"))
        epoch = s.control_epoch
        started = time.monotonic()
        try:
            result: dict[str, Any] = await s.engine(
                op, session_id=s.session_id, allowed_urls=[s.popup or s.page["url"]], **args
            )
        except (Exception, asyncio.CancelledError):
            s.update("paused", "result_unknown")
            raise
        self.check(s)
        if epoch != s.control_epoch:
            raise Rejected()
        if result.get("ok") and op == "activate":
            source = urlsplit(s.page["url"])
            try:
                dest = urlsplit(result.get("popup_url", ""))
                if (
                    not dest.netloc
                    or (source.scheme, source.hostname, source.port)
                    != (dest.scheme, dest.hostname, dest.port)
                    or dest.username is not None
                ):
                    result = {"ok": False, "error": "untrusted_popup"}
            except ValueError:
                result = {"ok": False, "error": "untrusted_popup"}
        if op != "frame" or not result["ok"]:
            self.repo.event(
                s.uid,
                s.agent_id,
                op,
                "ok" if result["ok"] else "error",
                policy_version=s.page["version"],
                duration_ms=int((time.monotonic() - started) * 1000),
            )
        if (
            not result["ok"]
            and result.get("error") == "stale_frame"
            and op in {"frame", "key", "click", "scroll", "text"}
        ):
            s.update(s.state, "stale_frame")
            return result
        if not result["ok"]:
            error = result["error"]
            s.update(
                "login"
                if error in {"needs_login", "needs_handoff", "untrusted_page"}
                else "paused",
                error,
            )
        elif result.get("tab_id"):
            s.tab_id = result["tab_id"]
        return result

    async def open(self, uid: int, aid: str, tid: str, pid: str, shortcut_id: str = "") -> Binding:
        p = self.repo.page(uid, aid, pid)
        engine = self.resolve(uid, aid, tid)
        if not p or p["access"] != "control" or not engine:
            raise Rejected(403, "unavailable")
        existing = self.current(uid, aid, tid)
        if existing:
            if existing.page["page_id"] != pid or shortcut_id != existing.shortcut_id:
                raise Rejected(409, "end_previous_session")
            return existing
        s = Binding(uid, aid, tid, p, engine, shortcut_id=shortcut_id)
        if shortcut_id:
            q = self.repo.shortcut(uid, shortcut_id)
            if not q or q["page_id"] != pid:
                raise Rejected(404, "unknown_shortcut")
            s.steps = [step for step in q["steps"] if step["kind"] in {"menu", "wait"}]
        self.sessions[s.session_id] = s
        async with s.lock:
            if (await self.call(s, "open", url=p["url"]))["ok"]:
                await self.prepare(s)
        return s

    async def prepare(self, s: Binding) -> None:
        if s.page["resource"] and not s.popup:
            if (await self.call(s, "locate", resource=s.page["resource"]))["ok"]:
                s.update("confirm")
                s.deadline = time.monotonic() + 90
        else:
            self.advance(s)

    def advance(self, s: Binding) -> None:
        if s.steps and s.steps[0]["kind"] == "wait":
            s.update("manual")
        else:
            s.update("ready")

    async def dock_login(self, s: Binding, epoch: int, bounds: dict[str, int]) -> None:
        async with s.lock:
            self.check(s, write=True)
            if s.state != "login" or s.control_epoch != epoch:
                raise Rejected()
            # No model surface, no screenshots and no navigation. Failure keeps
            # the original handoff usable even with a pre-docking adapter.
            result = await s.engine(
                "dock_login",
                session_id=s.session_id,
                allowed_urls=[s.popup or s.page["url"]],
                bounds=bounds,
            )
            self.check(s, write=True)
            if s.control_epoch != epoch:
                raise Rejected()
            self.repo.event(s.uid, s.agent_id, "dock_login", "ok" if result.get("ok") else "error")
            if not result.get("ok"):
                raise Rejected(409, "window_unavailable")
            s.update("login", s.error)

    async def control(
        self, s: Binding, action: str, epoch: int, allow_vision: bool = False
    ) -> None:
        self.check(s, write=action != "vision")
        if epoch != s.control_epoch or s.state == "ended":
            raise Rejected()
        if action == "take" and s.state == "ready":
            s.update("manual")
        elif action == "vision" and s.state == "ready":
            s.update("ready")
            s.allow_vision = allow_vision
        elif (
            action == "advance" and s.state == "manual" and s.steps and s.steps[0]["kind"] == "menu"
        ):
            s.steps.pop(0)
            s.update("manual")
        elif action == "release" and s.state == "manual":
            if s.steps and s.steps[0]["kind"] == "wait":
                s.steps.pop(0)
            self.advance(s)
        else:
            async with s.lock:
                if epoch != s.control_epoch:
                    raise Rejected()
                if action == "confirm" and s.state == "confirm":
                    if time.monotonic() > s.deadline:
                        s.update("paused", "confirmation_expired")
                        raise Rejected()
                    s.update("starting")
                    result = await self.call(s, "activate", resource=s.page["resource"])
                    if result["ok"]:
                        s.popup = result["popup_url"]
                        s.page_revision += 1
                        self.advance(s)
                elif action == "release" and s.state == "login":
                    s.update("starting")
                    if (await self.call(s, "resume", return_to_entry=not s.popup))["ok"]:
                        await self.prepare(s)
                elif action in {"keep", "end", "cancel"}:
                    s.update("starting")
                    result = await self.call(s, "finish", keep=action == "keep")
                    if result["ok"] or result.get("error") == "unknown_session":
                        s.update("ended")
                        self.sessions.pop(s.session_id, None)
                else:
                    raise Rejected()
        if action in {"advance", "take", "release", "confirm", "cancel", "end", "keep", "vision"}:
            self.repo.event(s.uid, s.agent_id, action, "error" if s.error else "ok")

    async def frame(self, s: Binding, *, model: bool = False) -> dict[str, Any]:
        async with s.lock:
            self.check(s)
            if model and (not s.allow_vision or s.state != "ready"):
                raise Rejected(403, "vision_not_authorized")
            if s.state not in ("ready", "manual"):
                raise Rejected()
            # UI refresh must not invalidate a frame being interpreted by the model.
            if (
                not model
                and s.last_frame
                and time.monotonic() - s.frame_at < (15 if s.model_frame else 0.4)
            ):
                return s.last_frame
            data = await self.call(s, "frame")
            if not data["ok"]:
                raise Rejected(409, s.error)
            s.last_frame = {k: data[k] for k in ("frame_id", "image", "mime", "width", "height")}
            s.error = ""
            s.model_frame = model
            s.frame_at = time.monotonic()
            return s.last_frame

    async def input(self, s: Binding, args: dict[str, Any], *, model: bool = False) -> None:
        async with s.lock:
            self.check(s, write=True)
            if (
                s.control_epoch != args["control_epoch"]
                or s.page_revision != args["page_revision"]
                or s.state != ("ready" if model else "manual")
            ):
                raise Rejected()
            if args["action_id"] in s.actions:
                return
            if (
                not s.last_frame
                or s.model_frame != model
                or (model and not s.allow_vision)
                or s.last_frame["frame_id"] != args["frame_id"]
                or time.monotonic() - s.frame_at > 15
            ):
                raise Rejected(409, "stale_frame")
            if args["op"] not in {"click", "scroll", "key", "text"}:
                raise Rejected(403, "invalid_input")
            s.actions.add(args["action_id"])
            s.last_frame = {}
            result = await self.call(
                s,
                args["op"],
                **{
                    k: args[k]
                    for k in ("x", "y", "delta_y", "text", "key", "frame_id")
                    if k in args
                },
            )
            if result["ok"] and model:
                s.model_actions += 1
