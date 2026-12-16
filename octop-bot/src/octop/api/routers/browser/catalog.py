"""Authenticated management of the controlled browser catalog."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field

from octop.api.deps import get_server, require_admin, require_permission
from octop.infra.control.browser.policy import Access, BrowserAccess, BrowserPageDraft
from octop.infra.control.browser.shortcuts import ShortcutDraft
from octop.infra.users.identity import User

router = APIRouter(prefix="/browser/ego", tags=["browser"])


class BrowserGrant(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent_id: str
    page_id: str
    access: Access


class CatalogPage(BrowserPageDraft):
    page_id: str
    access: Access
    version: int


class ShortcutEdit(ShortcutDraft):
    version: int = Field(ge=1)


class CatalogShortcut(ShortcutEdit):
    shortcut_id: str


class BrowserActionEvent(BaseModel):
    action: str
    status: str
    created_at: datetime
    policy_version: int
    duration_ms: int


class BrowserCatalog(BaseModel):
    pages: list[CatalogPage]
    shortcuts: list[CatalogShortcut]
    events: list[BrowserActionEvent]
    can_manage: bool


class BrowserCatalogVersion(BaseModel):
    version: int


class BrowserPageId(BaseModel):
    page_id: str


def _access(server: Any = Depends(get_server)) -> BrowserAccess:
    result: BrowserAccess = server.services.browser_access
    return result


Store = Annotated[BrowserAccess, Depends(_access)]
Member = Annotated[User, Depends(require_permission("browser"))]
Admin = Annotated[User, Depends(require_admin())]


@router.get("/catalog", summary="List authorized browser pages, shortcuts and recent events")
def catalog(agent_id: str, user: Member, store: Store) -> BrowserCatalog:
    return BrowserCatalog.model_validate(store.catalog(user, agent_id))


@router.post("/pages", summary="Register a browser destination without granting access")
def page(body: BrowserPageDraft, _: Admin, store: Store) -> BrowserPageId:
    return BrowserPageId(page_id=store.add_page(body))


@router.put("/grants", summary="Set or revoke the agent owner's browser grant")
def grant(body: BrowserGrant, user: Admin, store: Store) -> BrowserCatalogVersion:
    return BrowserCatalogVersion(
        version=store.set_grant(user.id, body.agent_id, body.page_id, body.access)
    )


@router.post("/shortcuts", summary="Create a personal browser shortcut")
def create_shortcut(
    agent_id: str, body: ShortcutDraft, user: Member, store: Store
) -> CatalogShortcut:
    return CatalogShortcut.model_validate(store.save(user.id, agent_id, body))


@router.put("/shortcuts/{shortcut_id}", summary="Append a browser shortcut revision")
def edit_shortcut(
    shortcut_id: str, agent_id: str, body: ShortcutEdit, user: Member, store: Store
) -> CatalogShortcut:
    return CatalogShortcut.model_validate(
        store.save(user.id, agent_id, body, shortcut_id, body.version)
    )


@router.get(
    "/shortcuts/{shortcut_id}/versions", summary="List revisions for browser shortcut rollback"
)
def versions(shortcut_id: str, agent_id: str, user: Member, store: Store) -> list[CatalogShortcut]:
    return [
        CatalogShortcut.model_validate(row) for row in store.history(user.id, agent_id, shortcut_id)
    ]


@router.delete(
    "/shortcuts/{shortcut_id}", summary="Disable a browser shortcut at its current revision"
)
def delete_shortcut(
    shortcut_id: str,
    agent_id: str,
    version: Annotated[int, Query(ge=1)],
    user: Member,
    store: Store,
) -> BrowserCatalogVersion:
    return BrowserCatalogVersion.model_validate(
        store.save(user.id, agent_id, None, shortcut_id, version)
    )
