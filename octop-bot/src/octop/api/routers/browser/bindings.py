"""Authenticated Oteam panel for a TaskSpace managed by the official Skill."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict

from octop.api.deps import get_server, require_permission
from octop.infra.control.browser.autofill import CredentialStore, fill
from octop.infra.control.browser.bindings import Bindings, Rejected
from octop.infra.control.browser.collaboration import BrowserCollaboration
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
    agent_name: str
    parent_agent_id: str | None
    parent_thread_id: str | None
    can_handoff: bool
    can_continue: bool
    thread_id: str
    name: str
    resource: str
    access: Literal["control", "view"]
    control_epoch: int
    state: Literal["ready", "manual", "paused", "popup"]


class EgoState(BaseModel):
    available: bool
    session: EgoSession | None
    members: list[EgoSession]


class EgoHandoffTarget(BaseModel):
    agent_id: str
    name: str
    grant_version: int


class EgoHandoffRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    control_epoch: int
    target_agent_id: str
    grant_version: int


class EgoFrame(BaseModel):
    image: str
    mime: Literal["image/png"]


async def collaboration(server: Any = Depends(get_server)) -> AsyncIterator[BrowserCollaboration]:
    try:
        yield BrowserCollaboration(server.app_runtime)
    except Rejected as exc:
        raise HTTPException(exc.status, exc.reason) from exc


Collaboration = Annotated[BrowserCollaboration, Depends(collaboration)]


async def bindings(service: Collaboration) -> Bindings:
    return service.hub


Hub = Annotated[Bindings, Depends(bindings)]


@router.get("/state", summary="Find the authorized ego-lite task for this conversation")
async def state(
    user: Actor,
    service: Collaboration,
    agent_id: str,
    thread_id: str,
    response: Response,
    discover: bool = False,
) -> EgoState:
    response.headers["Cache-Control"] = "private, no-store"
    return EgoState.model_validate(
        await service.state((user.id, agent_id, thread_id), discover=discover)
    )


@router.post(
    "/bindings/{sid}/control", summary="Hand control to the user, return it or allow a preview"
)
async def control(sid: str, body: PanelControl, user: Actor, service: Collaboration) -> EgoSession:
    s = service.hub.get(user.id, sid)
    await service.hub.control(s, body.action, body.control_epoch)
    return EgoSession.model_validate(service.describe(s))


@router.get("/bindings/{sid}/targets", summary="List agents authorized to take this page")
async def handoff_targets(
    sid: str, user: Actor, service: Collaboration, response: Response
) -> list[EgoHandoffTarget]:
    response.headers["Cache-Control"] = "private, no-store"
    return [
        EgoHandoffTarget.model_validate(row)
        for row in service.targets(service.hub.get(user.id, sid))
    ]


@router.post("/bindings/{sid}/handoff", summary="Transfer a verified page to an idle agent")
async def handoff(
    sid: str, body: EgoHandoffRequest, user: Actor, service: Collaboration
) -> EgoSession:
    s = await service.handoff(
        service.hub.get(user.id, sid), body.control_epoch, body.target_agent_id, body.grant_version
    )
    return EgoSession.model_validate(service.describe(s))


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
