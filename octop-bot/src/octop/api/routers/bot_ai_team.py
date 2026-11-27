"""FastAPI router for the Intelligent Organization (ai-team) workspace in Octop Bot."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server, require_admin
from octop.infra.bot_groups.ai_team_domain import (
    approve_deliverable_version,
    archive_task,
    attach_citation_to_group,
    confirm_project_requirement,
    create_deliverable_version,
    create_my_ai_thread,
    create_task_and_run_pipeline_async,
    disable_experience,
    get_citation_provenance,
    get_llm_config,
    get_task_detail,
    get_workspace_bundle,
    list_available_roles,
    list_demo_users,
    list_my_ai_threads,
    list_my_teams,
    list_team_experiences,
    list_team_public_threads,
    list_team_requirements,
    list_team_tasks,
    post_my_ai_message,
    post_task_message_async,
    publish_experience,
    reject_deliverable_version_async,
    reset_demo_data,
    resume_halted_task_async,
    save_llm_config,
    set_thread_visibility,
    task_event_hub,
    test_llm_connection,
    update_or_revoke_requirement,
    update_task_settings,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User

router = APIRouter(prefix="/ai-team", tags=["octop-bot-ai-team"])


class ThreadVisibilityPatch(BaseModel):
    visibility: Literal["private", "public"]
    project_id: str = Field(default="default", min_length=1, max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class CreateMyAiThreadInput(BaseModel):
    title: str = Field(default="", max_length=200)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    visibility: Literal["private", "public"] = "private"
    team_id: str | None = Field(default=None, max_length=120)


class MyAiMessageInput(BaseModel):
    content: str = Field(min_length=1, max_length=8000)


class CreateTaskInput(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    goal: str = Field(default="", max_length=4000)
    input_doc_name: str = Field(default="任务输入资料.md", max_length=200)
    input_content: str = Field(default="", max_length=20000)
    acceptance_criteria: str = Field(default="", max_length=4000)
    budget_limit_cents: int = Field(default=2500, ge=500, le=100000)
    team_id: str | None = Field(default=None, max_length=120)
    member_agent_ids: list[str] | None = Field(default=None, max_length=16)
    async_run: bool = False


class TaskSettingsPatchInput(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    project_id: str | None = Field(default=None, min_length=1, max_length=120)
    budget_limit_cents: int | None = Field(default=None, ge=500, le=100000)
    max_revisions: int | None = Field(default=None, ge=1, le=10)
    member_agent_ids: list[str] | None = Field(default=None, max_length=16)


class TaskMessageInput(BaseModel):
    text: str = Field(default="", max_length=8000)
    attachment_name: str | None = None
    attachment_content: str | None = None


class AttachCitationInput(BaseModel):
    msg_pk: int = Field(ge=1)


class ConfirmRequirementInput(BaseModel):
    thread_id: str = Field(min_length=1)
    msg_pk: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=4000)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    req_id: str | None = None
    team_id: str | None = Field(default=None, max_length=120)


class RequirementUpdateInput(BaseModel):
    statement: str | None = Field(default=None, max_length=4000)
    revoke: bool = False


class DeliverableRejectInput(BaseModel):
    comment: str = Field(min_length=1, max_length=4000)
    auto_revise: bool = True
    async_run: bool = False


class DeliverableCreateInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    content_md: str = Field(min_length=1)
    page_summary: str = ""
    input_doc_name: str = "任务输入资料.md"
    cost_cents_delta: int = 0


class ExperiencePublishInput(BaseModel):
    title: str | None = None
    applicable_when: str | None = None
    not_applicable_when: str | None = None
    action_steps: str | None = None


class LlmConfigInput(BaseModel):
    provider_name: str = Field(default="DeepSeek / OpenAI 兼容", max_length=120)
    base_url: str = Field(default="https://api.deepseek.com/v1", max_length=500)
    model: str = Field(default="deepseek-chat", max_length=120)
    api_key: str | None = None
    enabled: bool = True


class TaskArchiveInput(BaseModel):
    archived: bool = True


class TaskResumeInput(BaseModel):
    async_run: bool = True


def _bad_request(exc: ValueError) -> OctopError:
    return OctopError(ErrorCode.SLASH_BAD_ARGS, str(exc), status=400)


@router.get("/overview", summary="Load the Intelligent Organization workspace state")
def overview(
    group_id: str | None = Query(default=None),
    team_id: str | None = Query(default=None),
    include_threads: bool = Query(default=True),
    include_archived: bool = Query(default=False),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_workspace_bundle(
        server.services.db,
        user.id,
        group_id=group_id,
        team_id=team_id,
        include_threads=include_threads,
        include_archived=include_archived,
    )


@router.get("/tasks", summary="List team deliverable tasks without heavy thread/markdown payloads")
def list_tasks(
    team_id: str | None = Query(default=None),
    include_archived: bool = Query(default=False),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return list_team_tasks(
        server.services.db,
        user.id,
        team_id=team_id,
        include_archived=include_archived,
    )


@router.get("/tasks/{group_id}", summary="Get a single deliverable task detail bundle")
def task_detail(
    group_id: str,
    team_id: str | None = Query(default=None),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_task_detail(server.services.db, user.id, group_id, team_id=team_id)


@router.get("/tasks/{group_id}/events", summary="Stream real-time task pipeline events over SSE")
async def task_events(
    group_id: str,
    request: Request,
    team_id: str | None = Query(default=None),
    once: bool = Query(default=False),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> StreamingResponse:
    initial = await asyncio.to_thread(
        get_task_detail, server.services.db, user.id, group_id, team_id=team_id
    )

    async def _stream() -> AsyncIterator[str]:
        snap = {
            "type": "snapshot",
            "group_id": group_id,
            "pipeline_stage": initial["group"]["pipeline_stage"],
            "current_version": initial["group"]["current_version"],
        }
        yield f"event: snapshot\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n"
        if once:
            return
        async with task_event_hub.subscribe(group_id) as queue:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evt = await asyncio.wait_for(queue.get(), timeout=2.0)
                    evt_type = str(evt.get("type") or "update")
                    yield f"event: {evt_type}\ndata: {json.dumps(evt, ensure_ascii=False)}\n\n"
                except TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": keepalive\n\n"

    return StreamingResponse(
        _stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/experiences", summary="List team experiences scoped to the caller's team")
def experiences(
    team_id: str | None = Query(default=None),
    status: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_team_experiences(
        server.services.db,
        caller_user_id=user.id,
        team_id=team_id,
        status=status,
        project_id=project_id,
        limit=limit,
        offset=offset,
    )


@router.get("/requirements", summary="List confirmed project requirements scoped to the caller's team")
def requirements(
    team_id: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_team_requirements(
        server.services.db,
        user.id,
        team_id=team_id,
        project_id=project_id,
    )


@router.get("/my-teams", summary="List enabled teams the current signed-in member belongs to")
def my_teams(
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_my_teams(server.services.db, user.id)


@router.get("/roles", summary="List custom AI roles eligible for task orchestration")
def available_roles(
    team_id: str | None = Query(default=None),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_available_roles(server.services.db, user.id, team_id=team_id)


@router.get("/users", summary="List same-team workspace members")
def users(
    team_id: str | None = Query(default=None),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_demo_users(server.services.db, caller_user_id=user.id, team_id=team_id)


@router.post("/seed-demo", summary="Reset and seed demo workspace (admin + OCTOP_DEMO_MODE=1 only)")
def seed_demo(
    _: User = Depends(require_admin()),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return reset_demo_data(server.services.db)


@router.get("/llm-config", summary="Get OpenAI-compatible LLM configuration (masked)")
def get_llm(
    _: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_llm_config(server.services.db, mask_key=True)


@router.put("/llm-config", summary="Save OpenAI-compatible LLM configuration (admin)")
def put_llm(
    body: LlmConfigInput,
    _: User = Depends(require_admin()),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return save_llm_config(
        server.services.db,
        base_url=body.base_url,
        model=body.model,
        api_key=body.api_key,
        provider_name=body.provider_name,
        enabled=body.enabled,
    )


@router.post("/llm-config/test", summary="Test configured OpenAI-compatible LLM connectivity (admin)")
async def test_llm(
    body: LlmConfigInput | None = None,
    _: User = Depends(require_admin()),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await asyncio.to_thread(
        test_llm_connection,
        server.services.db,
        base_url=body.base_url if body else None,
        model=body.model if body else None,
        api_key=body.api_key if body else None,
    )


@router.post("/tasks", summary="Create a new task and run its 1~N custom role pipeline")
async def create_task(
    body: CreateTaskInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await create_task_and_run_pipeline_async(
            server.services.db,
            caller_user_id=user.id,
            name=body.name,
            project_id=body.project_id,
            goal=body.goal,
            input_doc_name=body.input_doc_name,
            input_content=body.input_content,
            acceptance_criteria=body.acceptance_criteria,
            budget_limit_cents=body.budget_limit_cents,
            team_id=body.team_id,
            member_agent_ids=body.member_agent_ids,
            async_run=body.async_run,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get("/my-ai/threads", summary="List current member's personal assistant work threads")
def get_my_ai_threads(
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_my_ai_threads(server.services.db, caller_user_id=user.id)


@router.post("/my-ai/threads", summary="Create a personal assistant work thread")
def post_my_ai_thread(
    body: CreateMyAiThreadInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_my_ai_thread(
        server.services.db,
        caller_user_id=user.id,
        title=body.title,
        project_id=body.project_id,
        visibility=body.visibility,
        team_id=body.team_id,
    )


@router.post("/my-ai/threads/{thread_id}/messages", summary="Chat with personal AI assistant")
async def send_my_ai_message(
    thread_id: str,
    body: MyAiMessageInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(
            post_my_ai_message,
            server.services.db,
            caller_user_id=user.id,
            thread_id=thread_id,
            content=body.content,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/threads/{thread_id}/visibility", summary="Set a thread's public/private visibility")
def patch_thread_visibility(
    thread_id: str,
    body: ThreadVisibilityPatch,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return set_thread_visibility(
            server.services.db,
            caller_user_id=user.id,
            thread_id=thread_id,
            visibility=body.visibility,
            project_id=body.project_id,
            team_id=body.team_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get("/public-threads", summary="List or search team-public work conversations (read-only)")
def get_public_threads(
    project_id: str | None = Query(default=None),
    q: str = Query(default="", max_length=200),
    team_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_team_public_threads(
        server.services.db,
        caller_user_id=user.id,
        project_id=project_id,
        query=q,
        team_id=team_id,
        limit=limit,
        offset=offset,
    )


@router.get("/citations/{msg_pk}/context", summary="Read citation provenance context for the 520px drawer")
def citation_context(
    msg_pk: int,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_citation_provenance(
        server.services.db,
        caller_user_id=user.id,
        msg_pk=msg_pk,
    )


@router.post("/requirements", summary="Confirm a public conversation message as a project requirement")
def create_requirement(
    body: ConfirmRequirementInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    name = getattr(user, "display_name", None) or user.username or "成员"
    try:
        return confirm_project_requirement(
            server.services.db,
            caller_user_id=user.id,
            caller_name=name,
            thread_id=body.thread_id,
            msg_pk=body.msg_pk,
            title=body.title,
            statement=body.statement,
            project_id=body.project_id,
            req_id=body.req_id,
            team_id=body.team_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/requirements/{req_id}", summary="Revise or revoke a confirmed project requirement")
def patch_requirement(
    req_id: str,
    body: RequirementUpdateInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_or_revoke_requirement(
        server.services.db,
        caller_user_id=user.id,
        req_id=req_id,
        new_statement=body.statement,
        revoke=body.revoke,
    )


@router.patch("/groups/{group_id}", summary="Update a deliverable task's settings and custom roles")
def patch_task_settings(
    group_id: str,
    body: TaskSettingsPatchInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_task_settings(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        name=body.name,
        project_id=body.project_id,
        budget_limit_cents=body.budget_limit_cents,
        max_revisions=body.max_revisions,
        member_agent_ids=body.member_agent_ids,
    )


@router.post("/groups/{group_id}/messages", summary="Post a human message into a task collaboration stream")
async def send_task_message(
    group_id: str,
    body: TaskMessageInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await post_task_message_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            text=body.text,
            attachment_name=body.attachment_name,
            attachment_content=body.attachment_content,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/groups/{group_id}/citations", summary="Attach a same-team public message as a task citation")
def attach_citation(
    group_id: str,
    body: AttachCitationInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return attach_citation_to_group(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        msg_pk=body.msg_pk,
    )


@router.post("/groups/{group_id}/deliverables", summary="Create a new deliverable version (invalidates old approvals)")
def create_deliverable(
    group_id: str,
    body: DeliverableCreateInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_deliverable_version(
        server.services.db,
        group_id=group_id,
        title=body.title,
        content_md=body.content_md,
        page_summary=body.page_summary,
        input_doc_name=body.input_doc_name,
        cost_cents_delta=body.cost_cents_delta,
        caller_user_id=user.id,
    )


@router.post("/groups/{group_id}/deliverables/{version}/approve", summary="Human-only approval of a specific deliverable version")
def approve_deliverable(
    group_id: str,
    version: int,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return approve_deliverable_version(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            version=version,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/groups/{group_id}/deliverables/{version}/reject", summary="Reject deliverable version and trigger bounded auto-revision")
async def reject_deliverable(
    group_id: str,
    version: int,
    body: DeliverableRejectInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    name = getattr(user, "display_name", None) or user.username or "成员"
    try:
        return await reject_deliverable_version_async(
            server.services.db,
            caller_user_id=user.id,
            caller_name=name,
            group_id=group_id,
            version=version,
            comment=body.comment,
            auto_revise=body.auto_revise,
            async_run=body.async_run,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/experiences/{exp_id}/publish", summary="Audit and publish a candidate team experience")
def publish_team_experience(
    exp_id: str,
    body: ExperiencePublishInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    name = getattr(user, "display_name", None) or user.username or "成员"
    return publish_experience(
        server.services.db,
        caller_user_id=user.id,
        caller_name=name,
        exp_id=exp_id,
        title=body.title,
        applicable_when=body.applicable_when,
        not_applicable_when=body.not_applicable_when,
        action_steps=body.action_steps,
    )


@router.post("/tasks/{group_id}/archive", summary="Soft-archive or unarchive a deliverable task")
def archive_team_task(
    group_id: str,
    body: TaskArchiveInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return archive_task(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        archived=body.archived,
    )


@router.post("/tasks/{group_id}/resume", summary="Resume a halted deliverable task pipeline")
async def resume_team_task(
    group_id: str,
    body: TaskResumeInput | None = None,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await resume_halted_task_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            async_run=body.async_run if body else True,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/experiences/{exp_id}/disable", summary="Disable a team experience from future task matching")
def disable_team_experience(
    exp_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return disable_experience(
        server.services.db,
        caller_user_id=user.id,
        exp_id=exp_id,
    )
