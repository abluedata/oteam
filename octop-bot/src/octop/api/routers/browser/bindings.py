"""Authenticated Oteam panel for a TaskSpace managed by the official Skill."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict

from octop.api.deps import get_server, require_permission
from octop.infra.control.browser.autofill import CredentialStore, fill
from octop.infra.control.browser.bindings import Bindings, Rejected
from octop.infra.control.browser.engines import for_manager, get_engine
from octop.infra.users.identity import User

router = APIRouter(prefix="/browser/ego", tags=["browser"])
Actor = Annotated[User, Depends(require_permission("browser"))]


class PanelControl(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    action: Literal["take", "release", "show"]
    control_epoch: int


class AutofillRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    control_epoch: int


class AutofillResult(BaseModel):
    filled: bool


class EgoSession(BaseModel):
    session_id: str
    page_id: str
    can_fill: bool
    agent_id: str
    thread_id: str
    name: str
    resource: str
    access: Literal["control", "view"]
    control_epoch: int
    state: Literal["ready", "manual", "paused", "popup"]


class EgoState(BaseModel):
    available: bool
    session: EgoSession | None


class EgoFrame(BaseModel):
    image: str
    mime: Literal["image/png"]


async def bindings(server: Any = Depends(get_server)) -> AsyncIterator[Bindings]:
    try:
        yield for_manager(server.app_runtime.agent_registry)
    except Rejected as exc:
        raise HTTPException(exc.status, exc.reason) from exc


Hub = Annotated[Bindings, Depends(bindings)]


@router.get("/state", summary="Find the authorized ego-lite task for this conversation")
async def state(
    user: Actor,
    hub: Hub,
    agent_id: str,
    thread_id: str,
    response: Response,
    discover: bool = False,
    server: Any = Depends(get_server),
) -> EgoState:
    response.headers["Cache-Control"] = "private, no-store"
    available = get_engine(server.app_runtime.agent_registry, agent_id) is not None
    try:
        s = await hub.current(user.id, agent_id, thread_id, discover=discover)
    except Rejected as exc:
        if exc.status != 403:
            raise
        s = None
    return EgoState(
        available=available, session=EgoSession.model_validate(s.public()) if s else None
    )


@router.post(
    "/bindings/{sid}/control", summary="Hand control to the user, return it or allow a preview"
)
async def control(sid: str, body: PanelControl, user: Actor, hub: Hub) -> EgoSession:
    s = hub.get(user.id, sid)
    await hub.control(s, body.action, body.control_epoch)
    return EgoSession.model_validate(s.public())


@router.post("/bindings/{sid}/autofill", summary="Fill an opted-in resource without submitting")
async def autofill(
    sid: str,
    body: AutofillRequest,
    user: Actor,
    hub: Hub,
    response: Response,
    server: Any = Depends(get_server),
) -> AutofillResult:
    response.headers["Cache-Control"] = "private, no-store"
    await fill(
        hub,
        hub.get(user.id, sid),
        body.control_epoch,
        CredentialStore(server.services.secret_repo),
    )
    return AutofillResult(filled=True)


@router.get("/bindings/{sid}/frame", summary="Read the current authorized preview")
async def frame(sid: str, user: Actor, hub: Hub, response: Response) -> EgoFrame:
    response.headers["Cache-Control"] = "private, no-store"
    return EgoFrame.model_validate(await hub.frame(hub.get(user.id, sid)))
