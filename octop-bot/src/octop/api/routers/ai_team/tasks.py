"""Task lifecycle, workspace overview, SSE event stream, and execution routes."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from fastapi.responses import StreamingResponse

from octop.api.common.upload_limit import read_upload_capped
from octop.api.deps import get_server, require_permission
from octop.api.routers.ai_team.deps import (
    ANY_AI_TEAM_PERM,
    crop_overview_for_user,
    require_perm_key,
    run_task_execution,
)
from octop.api.routers.ai_team.schemas import (
    CreateTaskInput,
    TaskArchiveInput,
    TaskSettingsPatchInput,
)
from octop.infra.bot_groups.ai_team_domain import (
    archive_task,
    create_task_and_run_pipeline_async,
    delete_task,
    extract_task_attachment_text,
    get_task_detail,
    get_workspace_bundle,
    has_task_access,
    list_team_tasks,
    pause_task_pipeline_async,
    resume_paused_task_async,
    retry_failed_task_async,
    task_event_hub,
    update_task_settings,
)
from octop.infra.errors import OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.locale import normalize_locale, resolve_request_locale

router = APIRouter(tags=["ai-team-tasks"])


@router.get(
    "/overview",
    summary="Load the Intelligent Organization workspace state",
    operation_id="ai_team_overview",
)
def overview(
    group_id: str | None = Query(default=None),
    team_id: str | None = Query(default=None),
    include_threads: bool = Query(default=False),
    include_archived: bool = Query(default=False),
    user: User = Depends(ANY_AI_TEAM_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    if group_id:
        require_perm_key(user, "octop_bot")
    bundle = get_workspace_bundle(
        server.services.db,
        user.id,
        group_id=group_id if user_has_permission(user, "octop_bot") else None,
        team_id=team_id,
        include_threads=include_threads,
        include_archived=include_archived,
    )
    return crop_overview_for_user(bundle, user)


@router.get(
    "/tasks",
    summary="List team deliverable tasks without heavy thread/markdown payloads",
    operation_id="ai_team_list_tasks",
)
def list_tasks(
    team_id: str | None = Query(default=None),
    include_archived: bool = Query(default=False),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return list_team_tasks(
        server.services.db,
        user.id,
        team_id=team_id,
        include_archived=include_archived,
    )


@router.get(
    "/tasks/{group_id}",
    summary="Get a single deliverable task detail bundle",
    operation_id="ai_team_task_detail",
)
def task_detail(
    group_id: str,
    team_id: str | None = Query(default=None),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_task_detail(server.services.db, user.id, group_id, team_id=team_id)


@router.get(
    "/tasks/{group_id}/events",
    summary="Stream real-time task pipeline events over SSE",
    operation_id="ai_team_task_events",
)
async def task_events(
    group_id: str,
    request: Request,
    team_id: str | None = Query(default=None),
    once: bool = Query(default=False),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> StreamingResponse:
    require_perm_key(user, "octop_bot")
    initial = await asyncio.to_thread(
        get_task_detail, server.services.db, user.id, group_id, team_id=team_id
    )

    async def _stream() -> AsyncIterator[str]:
        if once:
            snap = {
                "type": "snapshot",
                "group_id": group_id,
                "pipeline_stage": initial["group"]["pipeline_stage"],
                "current_version": initial["group"]["current_version"],
            }
            yield f"event: snapshot\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n"
            return
        async with task_event_hub.subscribe(group_id) as queue:
            try:
                fresh = await asyncio.to_thread(
                    get_task_detail, server.services.db, user.id, group_id, team_id=team_id
                )
            except OctopError:
                return
            snap = {
                "type": "snapshot",
                "group_id": group_id,
                "pipeline_stage": fresh["group"]["pipeline_stage"],
                "current_version": fresh["group"]["current_version"],
            }
            yield f"event: snapshot\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evt = await asyncio.wait_for(queue.get(), timeout=2.0)
                    allowed = await asyncio.to_thread(
                        has_task_access, server.services.db, user.id, group_id, team_id=team_id
                    )
                    if not allowed:
                        break
                    evt_type = str(evt.get("type") or "update")
                    yield f"event: {evt_type}\ndata: {json.dumps(evt, ensure_ascii=False)}\n\n"
                except TimeoutError:
                    if await request.is_disconnected():
                        break
                    allowed = await asyncio.to_thread(
                        has_task_access, server.services.db, user.id, group_id, team_id=team_id
                    )
                    if not allowed:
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


@router.post(
    "/parse-file",
    summary="Extract text content from an uploaded document for task creation",
    operation_id="ai_team_parse_task_file",
)
async def parse_task_file(
    request: Request,
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    user_loc = getattr(user, "locale", None)
    locale = normalize_locale(str(user_loc)) if user_loc else resolve_request_locale(request)
    max_bytes = getattr(
        getattr(getattr(server, "services", None), "config", None),
        "max_upload_bytes",
        20 * 1024 * 1024,
    )
    data = await read_upload_capped(file, max_bytes=max_bytes or 20 * 1024 * 1024)
    return await asyncio.to_thread(
        extract_task_attachment_text,
        file.filename or "",
        data,
        locale=locale,
    )


@router.post(
    "/tasks",
    summary="Create a new task and run its 1~N custom role pipeline",
    operation_id="ai_team_create_task",
)
async def create_task(
    body: CreateTaskInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await create_task_and_run_pipeline_async(
        server.services.db,
        caller_user_id=user.id,
        name=body.name,
        project_id=body.project_id,
        goal=body.goal,
        input_doc_name=body.input_doc_name,
        input_content=body.input_content,
        acceptance_criteria=body.acceptance_criteria,
        approver_user_id=body.approver_user_id,
        team_id=body.team_id,
        member_agent_ids=body.member_agent_ids,
        code_source_id=body.code_source_id,
        code_branch=body.code_branch,
        code_subdirectory=body.code_subdirectory,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.patch(
    "/groups/{group_id}",
    summary="Update a deliverable task's settings and custom roles",
    operation_id="ai_team_patch_task_settings",
)
def patch_task_settings(
    group_id: str,
    body: TaskSettingsPatchInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_task_settings(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        name=body.name,
        project_id=body.project_id,
        member_agent_ids=body.member_agent_ids,
    )


@router.post(
    "/tasks/{group_id}/archive",
    summary="Soft-archive or unarchive a deliverable task",
    operation_id="ai_team_archive_team_task",
)
def archive_team_task(
    group_id: str,
    body: TaskArchiveInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return archive_task(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        archived=body.archived,
    )


@router.post(
    "/tasks/{group_id}/pause",
    summary="Pause an active task drafting pipeline",
    operation_id="ai_team_pause_team_task",
)
async def pause_team_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await pause_task_pipeline_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
    )


@router.post(
    "/tasks/{group_id}/resume",
    summary="Resume a paused task pipeline",
    operation_id="ai_team_resume_team_task",
)
async def resume_team_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await resume_paused_task_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.post(
    "/tasks/{group_id}/retry",
    summary="Retry a failed task pipeline",
    operation_id="ai_team_retry_team_task",
)
async def retry_team_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await retry_failed_task_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.delete(
    "/tasks/{group_id}",
    summary="Permanently delete a deliverable task",
    operation_id="ai_team_remove_task",
)
def remove_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return delete_task(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
    )


@router.post(
    "/tasks/{group_id}/execution/start-now",
    summary="Skip post-approval countdown and start execution immediately",
    operation_id="ai_team_start_task_execution",
)
async def start_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await run_task_execution(group_id, "start-now", user, server)


@router.post(
    "/tasks/{group_id}/execution/cancel",
    summary="Cancel a post-approval execution countdown",
    operation_id="ai_team_cancel_task_execution",
)
async def cancel_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await run_task_execution(group_id, "cancel", user, server)


@router.post(
    "/tasks/{group_id}/execution/stop",
    summary="Stop an in-flight post-approval execution sequence",
    operation_id="ai_team_stop_task_execution",
)
async def stop_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await run_task_execution(group_id, "stop", user, server)


@router.post(
    "/tasks/{group_id}/execution/rollback",
    summary="Roll back reversible steps of a stopped post-approval execution",
    operation_id="ai_team_rollback_task_execution",
)
async def rollback_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await run_task_execution(group_id, "rollback", user, server)


__all__ = [
    "archive_team_task",
    "cancel_task_execution",
    "create_task",
    "list_tasks",
    "overview",
    "parse_task_file",
    "patch_task_settings",
    "pause_team_task",
    "remove_task",
    "resume_team_task",
    "retry_team_task",
    "rollback_task_execution",
    "router",
    "start_task_execution",
    "stop_task_execution",
    "task_detail",
    "task_events",
]
