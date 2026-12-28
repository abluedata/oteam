"""Authenticated conversation links for controlled organization goals."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from octop.api.deps import get_server
from octop.infra.organization.dispatch_proposals import (
    DispatchConfirmation,
    DispatchReview,
    DispatchReviewResult,
    confirm,
    review,
)
from octop.infra.organization.manual_dispatch import check_manual
from octop.infra.organization.message_links import (
    LinkedTaskMessage,
    LinkedTaskMessageList,
    MessageLinks,
    MessageSourceKind,
)
from octop.infra.organization.parallel_messages import (
    ParallelPreview,
    ParallelReply,
    ParallelRequest,
)
from octop.infra.organization.personal_archive import PrivateArchiveRequest, archive_private_task
from octop.infra.organization.personal_panel import (
    ContinuePrivateTask,
    continue_private_task,
    preview_material,
)
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.remote_access.adapter import control_errors
from octop.infra.run_control import ControlError
from octop.infra.server import OctopServer

from .organization import Owner, Runs

router = APIRouter()


class LinkGoalMessageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    group_id: str
    source_kind: MessageSourceKind
    source_id: str
    agent_id: str | None = None
    source_message_id: str | None = Field(default=None, max_length=256)


class CoordinateChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_id: str = Field(min_length=1, max_length=256)
    instruction: str = Field(min_length=1, max_length=4000)
    execution: TaskOptions = Field(default_factory=TaskOptions)
    command_id: str = Field(min_length=1, max_length=128)
    source_message_id: str | None = Field(default=None, max_length=256)

    @field_validator("command_id")
    @classmethod
    def manual_command_id(cls, value: str) -> str:
        if value.startswith(("prop_", "turn-")):
            raise ValueError("reserved_command_id")
        return value


@router.get(
    "/chat-coordination/parallel",
    summary="Read pending private replies before they reach conversation history",
    response_model=list[ParallelPreview],
)
async def pending_parallel_chat(
    source_id: str,
    response: Response,
    user: Owner,
    runs: Runs,
    checking: list[str] | None = Query(default=None, max_length=128),
    server: OctopServer = Depends(get_server),
) -> list[ParallelPreview]:
    response.headers["Cache-Control"] = "private, no-store"
    with control_errors(private_turn=True):
        sessions = runs.org.sessions
        if not sessions or server.services is None:
            raise ControlError("blocked")
        return await sessions.parallel_chat.pending(
            server.services, user.id, source_id, checking=checking
        )


@router.post(
    "/chat-coordination/parallel",
    summary="Answer or route an independent text message in a busy private assistant chat",
    response_model=ParallelReply,
)
async def parallel_chat(
    body: ParallelRequest, user: Owner, runs: Runs, server: OctopServer = Depends(get_server)
) -> ParallelReply:
    with control_errors(private_turn=True):
        sessions = runs.org.sessions
        if not sessions or server.services is None:
            raise ControlError("blocked")
        return await sessions.parallel_chat.submit(server.services, user, body)


@router.post(
    "/chat-coordination",
    summary="Delegate a private assignment from a personal assistant chat",
    response_model=LinkedTaskMessage,
)
async def coordinate_chat(
    body: CoordinateChatRequest, user: Owner, runs: Runs
) -> LinkedTaskMessage:
    with control_errors():
        await asyncio.to_thread(
            check_manual, runs.org.db, user.id, body.source_id, body.instruction, body.execution
        )
        return await MessageLinks(runs).coordinate(
            user.id,
            body.source_id,
            body.instruction,
            body.command_id,
            body.execution,
            source_message_id=body.source_message_id,
        )


@router.post(
    "/chat-coordination/proposal",
    summary="Inspect, revise or withdraw an unconfirmed private dispatch draft",
    response_model=DispatchReviewResult,
)
async def review_chat_proposal(
    body: DispatchReview, user: Owner, runs: Runs
) -> DispatchReviewResult:
    with control_errors():
        return await asyncio.to_thread(review, runs.org.db, user.id, body)


@router.post(
    "/chat-coordination/confirm",
    summary="Confirm a private draft with its original request, experts and allowed choices",
    response_model=LinkedTaskMessage,
)
async def confirm_chat_proposal(
    body: DispatchConfirmation, user: Owner, runs: Runs
) -> LinkedTaskMessage:
    with control_errors():
        return await confirm(MessageLinks(runs), user.id, body)


@router.get(
    "/chat-coordination/{task_id}/materials/{index}",
    summary="Preview a material from this private task",
)
async def private_material(
    task_id: str, index: int, source_id: str, user: Owner, runs: Runs
) -> Response:
    with control_errors(private_turn=True):
        data, mime = await preview_material(MessageLinks(runs), user.id, source_id, task_id, index)
    return Response(
        content=data,
        media_type=mime,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post(
    "/chat-coordination/continue",
    summary="Continue the current private assignment with its original expert",
    response_model=LinkedTaskMessage,
)
async def continue_chat_assignment(
    body: ContinuePrivateTask, user: Owner, runs: Runs
) -> LinkedTaskMessage:
    with control_errors(private_turn=True):
        return await continue_private_task(MessageLinks(runs), user.id, body)


@router.post(
    "/chat-coordination/archive",
    summary="Archive or restore a completed conversation in the owner's private task queue",
    response_model=LinkedTaskMessageList,
)
async def archive_chat_assignment(
    body: PrivateArchiveRequest, user: Owner, runs: Runs
) -> LinkedTaskMessageList:
    with control_errors(private_turn=True):
        return await asyncio.to_thread(archive_private_task, MessageLinks(runs), user.id, body)


@router.get(
    "/personal-tasks",
    summary="List tasks in the current user's personal assistant space",
    response_model=LinkedTaskMessageList,
)
async def list_personal_tasks(
    user: Owner, runs: Runs, include_archived: bool = False
) -> LinkedTaskMessageList:
    return await asyncio.to_thread(
        MessageLinks(runs).list_personal, user.id, include_archived=include_archived
    )


@router.post(
    "/message-links",
    summary="Link a controlled goal to its source conversation",
    response_model=LinkedTaskMessage,
)
async def link_goal_message(
    body: LinkGoalMessageRequest, user: Owner, runs: Runs
) -> LinkedTaskMessage:
    return await asyncio.to_thread(
        MessageLinks(runs).link,
        user.id,
        body.group_id,
        body.source_kind,
        body.source_id,
        body.agent_id,
        body.source_message_id,
    )


@router.get(
    "/message-links",
    summary="List published task messages and their current approval state",
    response_model=LinkedTaskMessageList,
)
async def list_goal_messages(
    source_kind: MessageSourceKind,
    source_id: str,
    user: Owner,
    runs: Runs,
    include_archived: bool = False,
) -> LinkedTaskMessageList:
    return await asyncio.to_thread(
        MessageLinks(runs).list_for_source,
        user.id,
        source_kind,
        source_id,
        include_archived=include_archived,
    )
