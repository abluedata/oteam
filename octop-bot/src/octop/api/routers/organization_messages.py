"""Authenticated conversation links for controlled organization goals."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from octop.api.deps import get_server
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.message_links import (
    LinkedTaskMessage,
    LinkedTaskMessageList,
    MessageLinks,
    MessageSourceKind,
)
from octop.infra.organization.session_dispatch import dispatch_task_to_session_agent
from octop.infra.remote_access.adapter import control_errors
from octop.infra.server import OctopServer

from .organization import Owner, Runs

router = APIRouter()


class LinkGoalMessageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    group_id: str
    source_kind: MessageSourceKind
    source_id: str
    agent_id: str | None = None


class CoordinateChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_id: str = Field(min_length=1, max_length=256)
    instruction: str = Field(min_length=1, max_length=4000)
    command_id: str = Field(min_length=1, max_length=128)


@router.post(
    "/chat-coordination",
    summary="Start a private text task from the personal assistant chat",
    response_model=LinkedTaskMessage,
)
async def coordinate_chat(
    body: CoordinateChatRequest, user: Owner, runs: Runs, server: OctopServer = Depends(get_server)
) -> LinkedTaskMessage:
    with control_errors():
        return await MessageLinks(
            runs, services=server.services, runtime=server.app_runtime
        ).coordinate(user.id, body.source_id, body.instruction, body.command_id)


class DispatchGoalSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    agent_id: str | None = None
    instruction: str | None = None
    source_kind: MessageSourceKind | None = None
    source_id: str | None = None


@router.post(
    "/message-links",
    summary="Link a controlled goal to its source conversation",
    response_model=LinkedTaskMessage,
)
async def link_goal_message(
    body: LinkGoalMessageRequest, user: Owner, runs: Runs, server: OctopServer = Depends(get_server)
) -> LinkedTaskMessage:
    return await asyncio.to_thread(
        MessageLinks(runs, services=server.services, runtime=server.app_runtime).link,
        user.id,
        body.group_id,
        body.source_kind,
        body.source_id,
        body.agent_id,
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
    server: OctopServer = Depends(get_server),
) -> LinkedTaskMessageList:
    return await asyncio.to_thread(
        MessageLinks(runs, services=server.services, runtime=server.app_runtime).list_for_source,
        user.id,
        source_kind,
        source_id,
    )


@router.post(
    "/message-links/{group_id}/dispatch",
    summary="Dispatch a linked task to a workspace session agent",
    response_model=LinkedTaskMessage,
)
async def dispatch_goal_message(
    group_id: str,
    body: DispatchGoalSessionRequest,
    user: Owner,
    runs: Runs,
    server: OctopServer = Depends(get_server),
) -> LinkedTaskMessage:
    if server.services is None or server.app_runtime is None:
        raise OctopError.localized(ErrorCode.SETUP_REQUIRED)
    return await dispatch_task_to_session_agent(
        server.services,
        server.app_runtime,
        runs,
        user,
        group_id,
        agent_id=body.agent_id,
        instruction=body.instruction,
        source_kind=body.source_kind,
        source_id=body.source_id,
    )
