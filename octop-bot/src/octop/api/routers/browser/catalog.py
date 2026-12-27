"""Authenticated management of the controlled browser catalog."""

from __future__ import annotations

import asyncio
from datetime import datetime
from functools import partial
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from octop.api.deps import get_server, require_admin, require_permission
from octop.infra.control.browser.autofill import Credential
from octop.infra.control.browser.bindings import Rejected
from octop.infra.control.browser.engines import get_engine
from octop.infra.control.browser.policy import Access, BrowserAccess, BrowserPageDraft
from octop.infra.control.browser.skill import SetupIssue, apply_browser_grant, setup_issue
from octop.infra.users.identity import User

router = APIRouter(prefix="/browser/ego", tags=["browser"])


class BrowserGrant(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent_id: str
    page_id: str
    access: Access
    continuous: bool = Field(default=False, strict=True)


class AutofillStatus(BaseModel):
    configured: bool
    enabled: bool


class AutofillSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)
    version: int = Field(ge=1)
    enabled: bool = False
    username: SecretStr | None = Field(default=None, max_length=1024)
    password: SecretStr | None = Field(default=None, min_length=1, max_length=4096)


class CatalogPage(BrowserPageDraft):
    page_id: str
    access: Access
    version: int
    continuous: bool = False
    autofill: AutofillStatus | None = None


class BrowserActionEvent(BaseModel):
    action: str
    status: str
    created_at: datetime
    policy_version: int
    duration_ms: int


class BrowserCatalog(BaseModel):
    pages: list[CatalogPage]
    events: list[BrowserActionEvent]
    can_manage: bool
    autofill_available: bool
    coordinator: bool
    setup_issue: SetupIssue | None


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


@router.get("/catalog", summary="List authorized browser pages and recent events")
def catalog(
    agent_id: str, user: Member, store: Store, response: Response, server: Any = Depends(get_server)
) -> BrowserCatalog:
    response.headers["Cache-Control"] = "private, no-store"
    result = store.catalog(user, agent_id)
    manager = server.app_runtime.agent_registry
    engine = get_engine(manager, agent_id)
    return BrowserCatalog(
        **result,
        autofill_available=getattr(engine, "secure_fill_protocol", None) == 1,
        setup_issue=setup_issue(manager, agent_id, engine),
    )


@router.put(
    "/credentials/{page_id}",
    status_code=204,
    summary="Save or toggle a resource credential",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": AutofillSettings.model_json_schema()}},
        }
    },
)
async def configure_credential(
    agent_id: str, page_id: str, request: Request, user: Member, store: Store
) -> None:
    # Never echo the request body in FastAPI validation errors.
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(415, "autofill_configuration")
    if request.url.scheme != "https" and (
        not request.client or request.client.host not in {"127.0.0.1", "::1"}
    ):
        raise HTTPException(403, "autofill_transport")
    try:
        body = AutofillSettings.model_validate_json(await request.body())
    except ValidationError:
        raise HTTPException(422, "autofill_configuration") from None
    if body.password is None and body.username is not None:
        raise HTTPException(422, "autofill_configuration")
    credential = (
        Credential(
            body.username.get_secret_value() if body.username else "",
            body.password.get_secret_value(),
        )
        if body.password
        else None
    )
    try:
        await asyncio.get_running_loop().run_in_executor(
            None,
            partial(
                store.update_autofill,
                user.id,
                agent_id,
                page_id,
                body.version,
                enabled=body.enabled,
                credential=credential,
            ),
        )
    except Rejected as exc:
        raise HTTPException(exc.status, exc.reason) from None


@router.delete("/credentials/{page_id}", status_code=204, summary="Forget a resource credential")
def delete_credential(
    agent_id: str, page_id: str, version: int, user: Member, store: Store
) -> None:
    try:
        store.update_autofill(user.id, agent_id, page_id, version, enabled=None)
    except Rejected as exc:
        raise HTTPException(exc.status, exc.reason) from None


@router.post("/pages", summary="Register a browser destination without granting access")
def page(body: BrowserPageDraft, _: Admin, store: Store) -> BrowserPageId:
    return BrowserPageId(page_id=store.add_page(body))


@router.put("/grants", summary="Set or revoke the agent owner's browser grant")
async def grant(
    body: BrowserGrant, user: Admin, server: Any = Depends(get_server)
) -> BrowserCatalogVersion:
    return BrowserCatalogVersion(
        version=await apply_browser_grant(
            server.app_runtime.agent_registry,
            user.id,
            body.agent_id,
            body.page_id,
            body.access,
            continuous=body.continuous,
        )
    )
