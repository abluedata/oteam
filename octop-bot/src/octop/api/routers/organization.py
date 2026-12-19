"""Authenticated desktop intake. A paired device never acquires owner privileges."""

from __future__ import annotations

import asyncio
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from octop.api.deps import require_permission
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.coordination import Coordination, RouterInbox, RouterKind
from octop.infra.organization.goals import Goal, NewGoal
from octop.infra.organization.prototype import ContractBundle, bundle_for
from octop.infra.organization.repo_grants import (
    ControlledRepoWriteRequest,
    RepoGrantsOverview,
    RepoRevokeReceipt,
    RepoWriteResult,
    WritePermissionRequest,
    controlled_repo_write,
    decide_write_request,
    list_repo_grants,
    revoke_repo_write,
)
from octop.infra.organization.study import StudyReply, StudyRequest, study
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


class RevokeRepoWriteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revoke_read: bool = False


class DecideWriteRequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    approve: bool


@router.get(
    "/goals/{group_id}/resources",
    summary="List repository permissions, writes and pending requests",
)
def resources(group_id: str, user: Owner, runs: Runs) -> RepoGrantsOverview:
    return list_repo_grants(runs.org.db, user.id, group_id)


@router.post(
    "/goals/{group_id}/resources/{source_id}/revoke-write",
    summary="Withdraw repository access and return its written files",
)
def revoke_write(
    group_id: str, source_id: str, body: RevokeRepoWriteBody, user: Owner, runs: Runs
) -> RepoRevokeReceipt:
    return revoke_repo_write(
        runs.org.db, user.id, group_id, source_id, revoke_read=body.revoke_read
    )


@router.post(
    "/goals/{group_id}/resources/write",
    summary="Apply a file change under the current repository grants",
)
def write_resource(
    group_id: str, body: ControlledRepoWriteRequest, user: Owner, runs: Runs
) -> RepoWriteResult:
    with control_errors():
        return controlled_repo_write(runs.org.db, user.id, group_id, body)


@router.post(
    "/goals/{group_id}/write-requests/{request_id}",
    summary="Approve or reject a repository write permission request",
)
def decide_repo_write(
    group_id: str, request_id: str, body: DecideWriteRequestBody, user: Owner, runs: Runs
) -> WritePermissionRequest:
    with control_errors():
        return decide_write_request(
            runs.org.db, user.id, group_id, request_id, approve=body.approve
        )


@router.post("/goals", summary="Create or look up a controlled team goal")
async def create(body: NewGoal, user: Owner, runs: Runs) -> RemoteSnapshot:
    with control_errors():
        snap = await runs.org.create(user.id, body)
        return RemoteSnapshot.model_validate(await asyncio.to_thread(runs.view, user.id, snap))


@router.get("/goals/{group_id}", summary="Inspect the workflow and accountable person")
async def read(group_id: str, user: Owner, runs: Runs) -> Goal:
    with control_errors():
        return await asyncio.to_thread(runs.org.goals.inspect, user.id, group_id)


@router.post("/goals/{group_id}/revoke", summary="Stop a goal and withdraw its resource grants")
async def revoke(group_id: str, user: Owner, runs: Runs) -> RemoteSnapshot:
    with control_errors():
        snap = await runs.org.revoke(user.id, group_id)
        return RemoteSnapshot.model_validate(await asyncio.to_thread(runs.view, user.id, snap))


class Reconcile(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    step_id: str = Field(min_length=1, max_length=256)
    generation: int = Field(ge=1)
    outcome: Literal["completed", "cancelled", "failed"]
    evidence: str = Field(min_length=1, max_length=2000)


@router.post(
    "/runs/{run_id}/reconcile", summary="Record a checked result without resuming dispatch"
)
async def reconcile(run_id: str, body: Reconcile, user: Owner, runs: Runs) -> RemoteSnapshot:
    with control_errors():
        snap = await runs.org.reconcile(
            user.id,
            run_id,
            body.step_id,
            generation=body.generation,
            outcome=body.outcome,
            evidence=body.evidence,
        )
        return RemoteSnapshot.model_validate(await asyncio.to_thread(runs.view, user.id, snap))


@router.get(
    "/goals/{group_id}/contract", summary="Read the versioned, explicitly authorized example files"
)
async def contract(group_id: str, user: Owner, runs: Runs) -> ContractBundle:
    with control_errors():
        goal = await asyncio.to_thread(runs.org.goals.read, user.id, group_id)
        if goal.revoked or not goal.plan.intent.build_contract:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        snap = await asyncio.to_thread(
            runs.org.control.current, runs.org.principal(user.id), "team_task", group_id
        )
        if snap is None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return bundle_for(snap)


@router.post(
    "/goals/{group_id}/study",
    summary="Study one approved revision without changing the shared task",
)
async def study_contract(group_id: str, body: StudyRequest, user: Owner, runs: Runs) -> StudyReply:
    with control_errors():
        return await study(runs.org, user.id, group_id, body)


@router.get("/inbox", summary="Inspect authorized personal, workspace or agent coordination")
async def inbox(
    user: Owner,
    runs: Runs,
    kind: RouterKind | None = None,
    workspace_id: str | None = None,
    group_id: str | None = None,
) -> RouterInbox:
    return await asyncio.to_thread(
        Coordination(runs.org.db).inbox,
        user.id,
        kind=kind,
        workspace_id=workspace_id,
        group_id=group_id,
    )
