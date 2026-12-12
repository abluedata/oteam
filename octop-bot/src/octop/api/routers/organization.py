"""Authenticated desktop intake. A paired device never acquires owner privileges."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from octop.api.deps import require_permission
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.goals import Goal, NewGoal
from octop.infra.remote_access.adapter import ControlAdapter, control_errors
from octop.infra.remote_access.views import RemoteSnapshot
from octop.infra.users.identity import User

router = APIRouter()


def _runs(request: Request, response: Response) -> ControlAdapter:
    response.headers["Cache-Control"] = "no-store"
    runs = request.app.state.remote_runs
    if not isinstance(runs, ControlAdapter):
        raise OctopError(ErrorCode.SETUP_REQUIRED, "setup_required")
    return runs


Owner = Annotated[User, Depends(require_permission("octop_bot"))]
Runs = Annotated[ControlAdapter, Depends(_runs)]


@router.post("/goals", summary="Create or look up a controlled team goal")
async def create(body: NewGoal, user: Owner, runs: Runs) -> RemoteSnapshot:
    with control_errors():
        snap = await runs.org.create(user.id, body)
        return RemoteSnapshot.model_validate(await asyncio.to_thread(runs.view, user.id, snap))


@router.get("/goals/{group_id}", summary="Inspect the workflow and accountable person")
async def read(group_id: str, user: Owner, runs: Runs) -> Goal:
    return await asyncio.to_thread(runs.org.goals.read, user.id, group_id)


@router.post("/goals/{group_id}/revoke", summary="Stop a goal and withdraw its resource grants")
async def revoke(group_id: str, user: Owner, runs: Runs) -> RemoteSnapshot:
    with control_errors():
        snap = await runs.org.revoke(user.id, group_id)
        return RemoteSnapshot.model_validate(await asyncio.to_thread(runs.view, user.id, snap))
