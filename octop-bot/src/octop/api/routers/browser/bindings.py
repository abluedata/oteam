"""Authenticated HTTP surface for step-based local browser sessions."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from octop.api.deps import get_server, require_permission
from octop.infra.control.browser.bindings import Bindings, Rejected
from octop.infra.control.browser.engines import for_manager, get_engine
from octop.infra.users.identity import User

router = APIRouter(prefix="/browser/ego", tags=["browser"])
Actor = Annotated[User, Depends(require_permission("browser"))]


class Start(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent_id: str
    thread_id: str
    page_id: str
    shortcut_id: str = ""


class Control(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["advance", "take", "release", "end", "keep", "confirm", "cancel", "vision"]
    control_epoch: int
    allow_vision: bool = False


class LoginPlacement(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    control_epoch: int
    left: int = Field(ge=-32768, le=32768)
    top: int = Field(ge=-32768, le=32768)
    width: int = Field(ge=400, le=8192)
    height: int = Field(ge=320, le=8192)


class ManualInput(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    op: Literal["click", "scroll", "key", "text"]
    action_id: str = Field(min_length=1, max_length=100)
    control_epoch: int
    page_revision: int
    frame_id: str
    x: float | None = None
    y: float | None = None
    key: str | None = Field(default=None, max_length=32)
    delta_y: float | None = None
    text: str | None = Field(default=None, max_length=256)


async def bindings(server: Any = Depends(get_server)) -> AsyncIterator[Bindings]:
    try:
        yield for_manager(server.app_runtime.agent_registry)
    except Rejected as exc:
        raise HTTPException(exc.status, exc.reason) from exc


Hub = Annotated[Bindings, Depends(bindings)]


@router.get("/state")
async def state(
    user: Actor, hub: Hub, agent_id: str, thread_id: str, server: Any = Depends(get_server)
) -> dict[str, Any]:
    available = get_engine(server.app_runtime.agent_registry, agent_id) is not None
    try:
        s = hub.current(user.id, agent_id, thread_id)
    except Rejected:
        s = None
    return {"available": available, "session": s.public() if s else None}


@router.post("/bindings")
async def start(body: Start, user: Actor, hub: Hub) -> dict[str, Any]:
    s = await hub.open(user.id, body.agent_id, body.thread_id, body.page_id, body.shortcut_id)
    return s.public()


@router.post("/bindings/{sid}/control")
async def control(sid: str, body: Control, user: Actor, hub: Hub) -> dict[str, Any]:
    s = hub.get(user.id, sid)
    await hub.control(s, body.action, body.control_epoch, body.allow_vision)
    return s.public()


@router.post("/bindings/{sid}/login-window")
async def place_login(sid: str, body: LoginPlacement, user: Actor, hub: Hub) -> dict[str, Any]:
    if os.getenv("OCTOP_DESKTOP_SHELL") != "1":
        raise HTTPException(403, "desktop_only")
    s = hub.get(user.id, sid)
    await hub.dock_login(s, body.control_epoch, body.model_dump(exclude={"control_epoch"}))
    return s.public()


@router.get("/bindings/{sid}/frame")
async def frame(sid: str, user: Actor, hub: Hub, response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "private, no-store"
    return await hub.frame(hub.get(user.id, sid))


@router.post("/bindings/{sid}/actions")
async def manual(sid: str, body: ManualInput, user: Actor, hub: Hub) -> dict[str, Any]:
    s = hub.get(user.id, sid)
    await hub.input(s, body.model_dump(exclude_none=True))
    return s.public()
