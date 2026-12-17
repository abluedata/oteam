"""Resolve fresh browser grants for the exact user and agent on every lookup."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal, Self
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from octop.infra.control.browser.shortcuts import ShortcutDraft
from octop.infra.db.repos.browser_access import BrowserAccessRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_ulid

if TYPE_CHECKING:
    from octop.infra.db.services import RepoBundle

Access = Literal["deny", "view", "control"]
Row = dict[str, Any]
_ACTIONS = frozenset(
    [
        "open",
        "locate",
        "activate",
        "frame",
        "inspect",
        "click",
        "key",
        "text",
        "scroll",
        "take",
        "release",
        "confirm",
        "cancel",
        "end",
        "keep",
        "handoff",
        "dock_login",
        "resume",
        "menu",
        "wait",
        "bind",
        "grant",
        "vision",
        "advance",
    ]
)
_STATUSES = {"ok", "error", "denied", "paused"}


class BrowserPageDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100, pattern=r"^[^\x00-\x1f<>]+$")
    url: str = Field(
        min_length=1,
        max_length=1024,
        pattern=r"^https?://[a-zA-Z0-9.\-]+(:[0-9]+)?(/[\w.\-/]*)?(#/([\w.\-/]*))?$",
    )
    resource: str = Field(default="", max_length=160, pattern=r"^[\w .（）()\-]*$")

    @model_validator(mode="after")
    def validate_url(self) -> Self:
        u = urlsplit(self.url)
        if not u.hostname or u.hostname.endswith(".") or u.port == 0 or ".." in self.url:
            raise ValueError("page_address")
        if u.scheme == "http" and u.hostname not in {"localhost", "127.0.0.1"}:
            raise ValueError("page_scheme")
        return self


class BrowserAccess:
    def __init__(self, repos: RepoBundle) -> None:
        self.repos = repos
        self.repo = BrowserAccessRepo(repos.db)

    def _allowed(self, user_id: int, agent_id: str) -> bool:
        agent = self.repos.agent_repo.get(agent_id)
        if not agent or not agent.enabled or agent.user_id != user_id:
            return False
        row = self.repos.user_repo.get(user_id)
        if not row or row.disabled:
            return False
        user = User(row.id, row.username, row.role, row.display_name, permissions=row.permissions)
        return user_has_permission(user, "browser")

    def pages(self, user_id: int, agent_id: str) -> list[Row]:
        if not self._allowed(user_id, agent_id):
            return []
        return [p for p in self.repo.pages(user_id, agent_id) if p["access"] != "deny"]

    def page(self, user_id: int, agent_id: str, page_id: str) -> Row | None:
        if not self._allowed(user_id, agent_id):
            return None
        pages = self.repo.pages(user_id, agent_id, page_id)
        return pages[0] if pages and pages[0]["access"] != "deny" else None

    def _owner(self, agent_id: str) -> int:
        agent = self.repos.agent_repo.get(agent_id)
        if not agent or agent.user_id is None:
            raise OctopError(ErrorCode.AGENT_NOT_FOUND, "agent_id", status=404)
        return agent.user_id

    def catalog(self, user: User, agent_id: str) -> Row:
        owner = self._owner(agent_id)
        if not user.is_admin and owner != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "agent_id")
        pages = self.repo.pages(owner, agent_id) if user.is_admin else self.pages(user.id, agent_id)
        visible = {p["page_id"] for p in pages if p["access"] != "deny" and owner == user.id}
        return {
            "pages": pages,
            "can_manage": user.is_admin,
            "shortcuts": [s for s in self.shortcuts(user.id) if s["page_id"] in visible],
            "events": self.repo.events(user.id, agent_id),
        }

    def add_page(self, page: BrowserPageDraft) -> str:
        pid = self.repo.add_page(page.name, page.url, page.resource)
        if not pid:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "page_exists", status=409)
        return pid

    def grant(
        self, user_id: int, agent_id: str, page_id: str, access: Access, *, actor: int | None = None
    ) -> int:
        if user_id != self._owner(agent_id):
            raise OctopError(ErrorCode.FORBIDDEN, "agent_id")
        version = self.repo.grant(user_id, agent_id, page_id, access, actor or user_id)
        if version is None:
            raise OctopError(ErrorCode.NOT_FOUND, "page_id")
        return version

    def set_grant(self, actor: int, agent_id: str, page_id: str, access: Access) -> int:
        return self.grant(self._owner(agent_id), agent_id, page_id, access, actor=actor)

    def shortcuts(self, user_id: int) -> list[Row]:
        return self.repo.shortcuts(user_id)

    def shortcut(self, user_id: int, shortcut_id: str) -> Row | None:
        return next(iter(self.repo.shortcuts(user_id, shortcut_id)), None)

    def _control(self, uid: int, aid: str, pid: str) -> Row:
        page = self.page(uid, aid, pid)
        if not page or page["access"] != "control":
            raise OctopError(ErrorCode.FORBIDDEN, "page_id")
        return page

    def history(self, uid: int, aid: str, sid: str) -> list[Row]:
        rows = self.repo.shortcuts(uid, sid, history=True)
        if not rows:
            raise OctopError(ErrorCode.NOT_FOUND, "shortcut_id")
        self._control(uid, aid, rows[0]["page_id"])
        return rows

    def save(
        self,
        uid: int,
        aid: str,
        draft: ShortcutDraft | None,
        sid: str | None = None,
        version: int = 0,
    ) -> Row:
        if sid is not None:
            current = self.shortcut(uid, sid)
            if not current:
                raise OctopError(ErrorCode.NOT_FOUND, "shortcut_id")
            pid = current["page_id"]
            if version < 1 or (draft and draft.page_id != pid):
                raise OctopError(ErrorCode.SLASH_BAD_ARGS, "page_id")
        elif draft and version == 0:
            sid = new_ulid()
            pid = draft.page_id
        else:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "shortcut_id")
        page = self._control(uid, aid, pid)
        if draft and not draft.matches(page["resource"]):
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "steps", status=422)
        data = draft.model_dump(include={"name", "page_id", "steps"}) if draft else None
        if not self.repo.save(uid, aid, sid, version, data, pid, page["version"]):
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "version", status=409)
        return {"shortcut_id": sid, "version": version + 1, **(data or {})}

    def event(
        self,
        user_id: int,
        agent_id: str,
        action: str,
        status: str,
        *,
        policy_version: int = 0,
        duration_ms: int = 0,
    ) -> None:
        self.repo.event(
            user_id,
            agent_id,
            action if action in _ACTIONS else "unknown",
            status if status in _STATUSES else "error",
            policy_version,
            duration_ms,
        )
