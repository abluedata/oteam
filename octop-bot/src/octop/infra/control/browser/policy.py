"""Resolve fresh browser grants for the exact user and agent on every lookup."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal, Self
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from octop.infra.control.browser.autofill import Credential, CredentialStore
from octop.infra.control.browser.bindings import Rejected
from octop.infra.db.repos.browser_access import BrowserAccessRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission

if TYPE_CHECKING:
    from octop.infra.db.services import RepoBundle

Access = Literal["deny", "view", "control"]
Row = dict[str, Any]
_ACTIONS = frozenset(
    {"attach", "detach", "show", "take", "release", "grant", "autofill", "handoff"}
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

    def private_session(self, user_id: int, agent_id: str, thread_id: str) -> str | None:
        return self.repo.private_session(user_id, agent_id, thread_id)

    def pages(self, user_id: int, agent_id: str) -> list[Row]:
        if not self._allowed(user_id, agent_id):
            return []
        return [p for p in self.repo.pages(user_id, agent_id) if p["access"] != "deny"]

    def page(self, user_id: int, agent_id: str, page_id: str) -> Row | None:
        if not self._allowed(user_id, agent_id):
            return None
        pages = self.repo.pages(user_id, agent_id, page_id)
        return pages[0] if pages and pages[0]["access"] != "deny" else None

    def _owner_and_coordinator(self, agent_id: str) -> tuple[int, bool]:
        agent = self.repos.agent_repo.get(agent_id)
        if not agent or agent.user_id is None:
            raise OctopError(ErrorCode.AGENT_NOT_FOUND, "agent_id", status=404)
        return agent.user_id, agent.kind == "team"

    def catalog(self, user: User, agent_id: str) -> Row:
        owner, coordinator = self._owner_and_coordinator(agent_id)
        if not user.is_admin and owner != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "agent_id")
        pages = self.repo.pages(owner, agent_id) if user.is_admin else self.pages(user.id, agent_id)
        if owner == user.id and self._allowed(owner, agent_id):
            store = CredentialStore(self.repos.secret_repo)
            for page in pages:
                if store.eligible(page):
                    page["autofill"] = store.status(owner, agent_id, page)
        return {
            "pages": pages,
            "can_manage": user.is_admin,
            "coordinator": coordinator,
            "events": self.repo.events(user.id, agent_id),
        }

    def update_autofill(
        self,
        uid: int,
        aid: str,
        pid: str,
        version: int,
        *,
        enabled: bool | None,
        credential: Credential | None = None,
    ) -> None:
        store = CredentialStore(self.repos.secret_repo)
        page = self.page(uid, aid, pid)
        if not page or not store.eligible(page):
            raise Rejected(403, "autofill_forbidden")
        if page["version"] != version:
            raise Rejected()
        if enabled is None:
            store.delete(uid, aid, pid)
        elif credential is None:
            store.set_enabled(uid, aid, page, enabled)
        else:
            store.configure(uid, aid, page, credential, enabled=enabled)

    def add_page(self, page: BrowserPageDraft) -> str:
        pid = self.repo.add_page(page.name, page.url, page.resource)
        if not pid:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "page_exists", status=409)
        return pid

    def grant(
        self,
        user_id: int,
        agent_id: str,
        page_id: str,
        access: Access,
        *,
        actor: int | None = None,
        continuous: bool = False,
    ) -> int:
        owner, coordinator = self._owner_and_coordinator(agent_id)
        if user_id != owner or (coordinator and access != "deny"):
            raise OctopError(ErrorCode.FORBIDDEN, "agent_id")
        version = self.repo.grant(
            user_id, agent_id, page_id, access, actor or user_id, continuous=continuous
        )
        if version is None:
            raise OctopError(ErrorCode.NOT_FOUND, "page_id")
        if access != "control":
            CredentialStore(self.repos.secret_repo).delete(user_id, agent_id, page_id)
        return version

    def set_grant(
        self, actor: int, agent_id: str, page_id: str, access: Access, *, continuous: bool = False
    ) -> int:
        owner, _ = self._owner_and_coordinator(agent_id)
        return self.grant(owner, agent_id, page_id, access, actor=actor, continuous=continuous)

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
