"""FastAPI router for the Intelligent Organization (ai-team) workspace in Octop Bot."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from octop.api.common.upload_limit import read_upload_capped
from octop.api.deps import (
    current_user,
    get_server,
    require_admin,
    require_any_permission,
    require_permission,
)
from octop.infra.bot_groups.ai_team_domain import (
    approve_deliverable_version_async,
    archive_task,
    attach_citation_to_group,
    bind_task_code_source_async,
    change_task_execution,
    confirm_project_requirement,
    create_code_source,
    create_deliverable_version,
    create_human_request,
    create_task_and_run_pipeline_async,
    create_team_experience,
    delete_code_source,
    delete_task,
    disable_experience,
    extract_task_attachment_text,
    get_citation_provenance,
    get_llm_config,
    get_task_detail,
    get_workspace_bundle,
    has_task_access,
    list_available_roles,
    list_code_sources,
    list_demo_users,
    list_my_teams,
    list_team_experiences,
    list_team_public_threads,
    list_team_requirements,
    list_team_tasks,
    manage_requirement_ref,
    manage_task_collaborator,
    pause_task_pipeline_async,
    post_task_message_async,
    probe_code_source_async,
    promote_my_ai_rule,
    publish_experience,
    reject_deliverable_version_async,
    reply_human_request_async,
    reset_demo_data,
    resolve_task_conflict_async,
    resume_paused_task_async,
    retry_failed_task_async,
    save_llm_config,
    set_task_approver,
    set_thread_visibility,
    sync_task_requirement_async,
    task_event_hub,
    test_llm_connection,
    update_code_source,
    update_or_revoke_requirement,
    update_task_settings,
    update_team_member_duties,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.git.binary import resolve_git_binary
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.host_dirs import running_in_container
from octop.infra.utils.locale import Locale, normalize_locale, resolve_request_locale

router = APIRouter(prefix="/ai-team", tags=["octop-bot-ai-team"])


class ThreadVisibilityPatch(BaseModel):
    visibility: Literal["private", "public"]
    project_id: str = Field(default="default", min_length=1, max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class CreateTaskInput(BaseModel):
    name: str = Field(default="", max_length=200)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    goal: str = Field(default="", max_length=4000)
    input_doc_name: str = Field(default="任务输入资料.md", max_length=200)
    input_content: str = Field(default="", max_length=60000)
    acceptance_criteria: str = Field(default="", max_length=4000)
    approver_user_id: int | None = Field(default=None, ge=1)
    team_id: str | None = Field(default=None, max_length=120)
    member_agent_ids: list[str] | None = Field(default=None, max_length=16)
    code_source_id: str | None = Field(default=None, max_length=120)
    code_branch: str = Field(default="", max_length=160)
    code_subdirectory: str = Field(default="", max_length=240)


class CodeSourceCreateInput(BaseModel):
    name: str = Field(default="", max_length=80)
    source_type: Literal["git", "local_dir", "server_dir"] = "git"
    location: str = Field(min_length=1, max_length=500)
    default_branch: str = Field(default="", max_length=160)
    subdirectory: str = Field(default="", max_length=240)
    credential: str = Field(default="", max_length=500)
    project_id: str = Field(default="default", max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class CodeSourceUpdateInput(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    location: str | None = Field(default=None, max_length=500)
    default_branch: str | None = Field(default=None, max_length=160)
    subdirectory: str | None = Field(default=None, max_length=240)
    credential: str | None = Field(default=None, max_length=500)
    clear_credential: bool = False
    project_id: str | None = Field(default=None, max_length=120)


class CodeSourceProbeInput(BaseModel):
    source_id: str | None = Field(default=None, max_length=120)
    source_type: Literal["git", "local_dir", "server_dir"] = "git"
    location: str = Field(default="", max_length=500)
    subdirectory: str = Field(default="", max_length=240)
    credential: str = Field(default="", max_length=500)


class TaskCodeBindingInput(BaseModel):
    code_source_id: str | None = Field(default=None, max_length=120)
    code_branch: str = Field(default="", max_length=160)
    code_subdirectory: str = Field(default="", max_length=240)


class TaskSettingsPatchInput(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    project_id: str | None = Field(default=None, min_length=1, max_length=120)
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
    title: str | None = Field(default=None, max_length=200)
    statement: str | None = Field(default=None, max_length=4000)
    revoke: bool = False
    enable: bool = False


class DeliverableRejectInput(BaseModel):
    comment: str = Field(min_length=1, max_length=4000)


class DeliverableCreateInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    content_md: str = Field(min_length=1)
    page_summary: str = ""
    input_doc_name: str = "任务输入资料.md"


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


class DeliverableApproveInput(BaseModel):
    confirmed_high_risk: bool = False


class CollaboratorInput(BaseModel):
    action: Literal["add", "remove", "confirm"]
    user_id: int | None = Field(default=None, ge=1)
    focus: str | None = Field(default=None, max_length=4000)


class ApproverInput(BaseModel):
    approver_user_id: int = Field(ge=1)


class ConflictDecisionInput(BaseModel):
    chosen_option: str = Field(min_length=1, max_length=4000)


class RequirementReferenceInput(BaseModel):
    req_id: str = Field(min_length=1, max_length=200)


class RequirementActionInput(RequirementReferenceInput):
    action: Literal["attach", "detach"]


class HumanRequestInput(BaseModel):
    group_id: str = Field(min_length=1, max_length=200)
    target_user_id: int = Field(ge=1)
    question: str = Field(min_length=1, max_length=4000)
    context: str = Field(default="", max_length=4000)
    options: list[str] = Field(default_factory=list, max_length=12)


class HumanReplyInput(BaseModel):
    answer: str = Field(min_length=1, max_length=4000)
    save_as_rule: bool = True


class PromoteRuleInput(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    statement: str = Field(min_length=1, max_length=4000)
    thread_id: str | None = None
    msg_pk: int | None = Field(default=None, ge=1)
    project_id: str | None = Field(default=None, max_length=120)
    team_id: str | None = Field(default=None, max_length=120)


class DirectExperienceInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=4000)
    project_id: str | None = Field(default=None, max_length=120)
    source_group_id: str | None = None
    team_id: str | None = Field(default=None, max_length=120)


class TeamMemberDutiesInput(BaseModel):
    role_title: str = Field(max_length=120)
    responsibility: str = Field(max_length=4000)


class _AiTeamBadRequest(OctopError):
    def localized_message(self, locale: str | Locale, **kwargs: object) -> str:
        return self.message


def _bad_request(exc: ValueError) -> OctopError:
    return _AiTeamBadRequest(ErrorCode.SLASH_BAD_ARGS, str(exc), status=400)


_ANY_AI_TEAM_PERM = require_any_permission("octop_bot", "octop_bot_exp")


def _require_perm_key(user: User, key: str) -> None:
    if not user_has_permission(user, key):
        raise OctopError(
            ErrorCode.FORBIDDEN,
            f"missing permission: {key}",
            details={"permission": key},
        )


def _crop_overview_for_user(bundle: dict[str, Any], user: User) -> dict[str, Any]:
    can_tasks = user_has_permission(user, "octop_bot")
    can_exp = user_has_permission(user, "octop_bot_exp")
    if not can_tasks:
        bundle["tasks"] = []
        bundle["group"] = None
        bundle["group_messages"] = []
        bundle["deliverable_versions"] = []
        bundle["group_citations"] = []
        bundle["task_collaborators"] = []
        bundle["task_conflicts"] = []
        bundle["human_requests"] = []
        bundle["available_roles"] = []
        bundle["code_sources"] = []
    if not can_exp and not can_tasks:
        bundle["team_experiences"] = []
    return bundle


@router.get("/overview", summary="Load the Intelligent Organization workspace state")
def overview(
    group_id: str | None = Query(default=None),
    team_id: str | None = Query(default=None),
    include_threads: bool = Query(default=False),
    include_archived: bool = Query(default=False),
    user: User = Depends(_ANY_AI_TEAM_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    if group_id:
        _require_perm_key(user, "octop_bot")
    bundle = get_workspace_bundle(
        server.services.db,
        user.id,
        group_id=group_id if user_has_permission(user, "octop_bot") else None,
        team_id=team_id,
        include_threads=include_threads,
        include_archived=include_archived,
    )
    return _crop_overview_for_user(bundle, user)


@router.get("/tasks", summary="List team deliverable tasks without heavy thread/markdown payloads")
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


@router.get("/tasks/{group_id}", summary="Get a single deliverable task detail bundle")
def task_detail(
    group_id: str,
    team_id: str | None = Query(default=None),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_task_detail(server.services.db, user.id, group_id, team_id=team_id)


@router.get("/tasks/{group_id}/events", summary="Stream real-time task pipeline events over SSE")
async def task_events(
    group_id: str,
    request: Request,
    team_id: str | None = Query(default=None),
    once: bool = Query(default=False),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> StreamingResponse:
    _require_perm_key(user, "octop_bot")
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


@router.get("/experiences", summary="List team experiences scoped to the caller's team")
def experiences(
    team_id: str | None = Query(default=None),
    status: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_permission("octop_bot_exp")),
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


@router.get(
    "/requirements", summary="List confirmed project requirements scoped to the caller's team"
)
def requirements(
    team_id: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    user: User = Depends(require_permission("octop_bot_exp")),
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
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_available_roles(server.services.db, user.id, team_id=team_id)


@router.get("/users", summary="List same-team workspace members")
def users(
    team_id: str | None = Query(default=None),
    user: User = Depends(_ANY_AI_TEAM_PERM),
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
    _: User = Depends(_ANY_AI_TEAM_PERM),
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


@router.post(
    "/llm-config/test", summary="Test configured OpenAI-compatible LLM connectivity (admin)"
)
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


@router.post(
    "/parse-file",
    summary="Extract text content from an uploaded document for task creation",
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
    try:
        return await asyncio.to_thread(
            extract_task_attachment_text,
            file.filename or "",
            data,
            locale=locale,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks", summary="Create a new task and run its 1~N custom role pipeline")
async def create_task(
    body: CreateTaskInput,
    user: User = Depends(require_permission("octop_bot")),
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
            approver_user_id=body.approver_user_id,
            team_id=body.team_id,
            member_agent_ids=body.member_agent_ids,
            code_source_id=body.code_source_id,
            code_branch=body.code_branch,
            code_subdirectory=body.code_subdirectory,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/threads/{thread_id}/visibility", summary="Set a thread's public/private visibility")
def patch_thread_visibility(
    thread_id: str,
    body: ThreadVisibilityPatch,
    user: User = Depends(require_permission("chat")),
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
    user: User = Depends(require_any_permission("octop_bot", "octop_bot_exp")),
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


@router.get(
    "/citations/{msg_pk}/context", summary="Read citation provenance context for the 520px drawer"
)
def citation_context(
    msg_pk: int,
    user: User = Depends(require_any_permission("octop_bot", "octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_citation_provenance(
        server.services.db,
        caller_user_id=user.id,
        msg_pk=msg_pk,
    )


@router.post(
    "/requirements", summary="Confirm a public conversation message as a project requirement"
)
def create_requirement(
    body: ConfirmRequirementInput,
    user: User = Depends(require_permission("octop_bot_exp")),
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
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return update_or_revoke_requirement(
            server.services.db,
            caller_user_id=user.id,
            req_id=req_id,
            new_statement=body.statement,
            title=body.title,
            revoke=body.revoke,
            enable=body.enable,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/groups/{group_id}", summary="Update a deliverable task's settings and custom roles")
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
    "/groups/{group_id}/messages", summary="Post a human message into a task collaboration stream"
)
async def send_task_message(
    group_id: str,
    body: TaskMessageInput,
    user: User = Depends(require_permission("octop_bot")),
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


@router.post(
    "/groups/{group_id}/citations", summary="Attach a same-team public message as a task citation"
)
def attach_citation(
    group_id: str,
    body: AttachCitationInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return attach_citation_to_group(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        msg_pk=body.msg_pk,
    )


@router.post(
    "/groups/{group_id}/deliverables",
    summary="Create a new deliverable version (invalidates old approvals)",
)
def create_deliverable(
    group_id: str,
    body: DeliverableCreateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_deliverable_version(
        server.services.db,
        group_id=group_id,
        title=body.title,
        content_md=body.content_md,
        page_summary=body.page_summary,
        input_doc_name=body.input_doc_name,
        caller_user_id=user.id,
    )


@router.post(
    "/groups/{group_id}/deliverables/{version}/approve",
    summary="Human-only approval of a specific deliverable version",
)
async def approve_deliverable(
    group_id: str,
    version: int,
    body: DeliverableApproveInput | None = None,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await approve_deliverable_version_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            version=version,
            confirmed_high_risk=bool(body and body.confirmed_high_risk),
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post(
    "/groups/{group_id}/deliverables/{version}/reject",
    summary="Submit deliverable feedback and schedule revision",
)
async def reject_deliverable(
    group_id: str,
    version: int,
    body: DeliverableRejectInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await reject_deliverable_version_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            version=version,
            comment=body.comment,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post(
    "/experiences/{exp_id}/publish", summary="Audit and publish a candidate team experience"
)
def publish_team_experience(
    exp_id: str,
    body: ExperiencePublishInput,
    user: User = Depends(require_permission("octop_bot_exp")),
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
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return archive_task(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        archived=body.archived,
    )


@router.post("/tasks/{group_id}/pause", summary="Pause an active task drafting pipeline")
async def pause_team_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await pause_task_pipeline_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/resume", summary="Resume a paused task pipeline")
async def resume_team_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await resume_paused_task_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/retry", summary="Retry a failed task pipeline")
async def retry_team_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await retry_failed_task_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post(
    "/experiences/{exp_id}/disable", summary="Disable a team experience from future task matching"
)
def disable_team_experience(
    exp_id: str,
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return disable_experience(
        server.services.db,
        caller_user_id=user.id,
        exp_id=exp_id,
    )


@router.post("/tasks/{group_id}/collaborators")
def task_collaborator(
    group_id: str,
    body: CollaboratorInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return manage_task_collaborator(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            action=body.action,
            user_id=body.user_id,
            focus=body.focus,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/set-approver")
def task_approver(
    group_id: str,
    body: ApproverInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return set_task_approver(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            approver_user_id=body.approver_user_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/conflict/resolve")
async def task_conflict_decision(
    group_id: str,
    body: ConflictDecisionInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await resolve_task_conflict_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            chosen_option=body.chosen_option,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/sync-requirement")
async def task_requirement_sync(
    group_id: str,
    body: RequirementReferenceInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await sync_task_requirement_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            req_id=body.req_id,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/requirement-refs")
def task_requirement_ref(
    group_id: str,
    body: RequirementActionInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return manage_requirement_ref(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            req_id=body.req_id,
            action=body.action,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/human-requests")
def post_human_request(
    body: HumanRequestInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return create_human_request(
            server.services.db,
            caller_user_id=user.id,
            group_id=body.group_id,
            target_user_id=body.target_user_id,
            question=body.question,
            context=body.context,
            options=body.options,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/human-requests/{request_id}/reply")
async def reply_human_request(
    request_id: str,
    body: HumanReplyInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    if body.save_as_rule:
        _require_perm_key(user, "octop_bot_exp")
    try:
        return await reply_human_request_async(
            server.services.db,
            caller_user_id=user.id,
            request_id=request_id,
            answer=body.answer,
            save_as_rule=body.save_as_rule,
            runtime=getattr(server, "app_runtime", None),
            caller_user=user,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/promote-rule", summary="Promote a chat conclusion into a confirmed team requirement")
def promote_rule(
    body: PromoteRuleInput,
    user: User = Depends(require_permission("chat")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _require_perm_key(user, "octop_bot_exp")
    try:
        return promote_my_ai_rule(
            server.services.db,
            caller_user_id=user.id,
            title=body.title,
            statement=body.statement,
            thread_id=body.thread_id,
            msg_pk=body.msg_pk,
            project_id=body.project_id,
            team_id=body.team_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/experiences")
def post_team_experience(
    body: DirectExperienceInput,
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return create_team_experience(
            server.services.db,
            caller_user_id=user.id,
            title=body.title,
            statement=body.statement,
            project_id=body.project_id,
            source_group_id=body.source_group_id,
            team_id=body.team_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/teams/{team_id}/members/{member_user_id}")
def patch_team_member_duties(
    team_id: str,
    member_user_id: int,
    body: TeamMemberDutiesInput,
    user: User = Depends(_ANY_AI_TEAM_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return update_team_member_duties(
            server.services.db,
            caller_user_id=user.id,
            team_id=team_id,
            member_user_id=member_user_id,
            role_title=body.role_title,
            responsibility=body.responsibility,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.delete("/tasks/{group_id}")
def remove_task(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return delete_task(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


async def _task_execution(
    group_id: str,
    action: Literal["start-now", "cancel", "stop", "rollback"],
    user: User,
    server: Any,
) -> dict[str, Any]:
    try:
        return await change_task_execution(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            action=action,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/tasks/{group_id}/execution/start-now")
async def start_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await _task_execution(group_id, "start-now", user, server)


@router.post("/tasks/{group_id}/execution/cancel")
async def cancel_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await _task_execution(group_id, "cancel", user, server)


@router.post("/tasks/{group_id}/execution/stop")
async def stop_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await _task_execution(group_id, "stop", user, server)


@router.post("/tasks/{group_id}/execution/rollback")
async def rollback_task_execution(
    group_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await _task_execution(group_id, "rollback", user, server)


def _allowed_workspace_root(server: Any, user: User) -> str | None:
    policy_repo = getattr(getattr(server, "services", None), "user_policy_repo", None)
    if policy_repo is None:
        return None
    return effective_workspace_root_dir(policy_repo.get(user.id, POLICY_WORKSPACE_ROOT_DIR))


def _configured_git_binary(server: Any) -> str | None:
    cfg = getattr(server, "config", None)
    val = getattr(cfg, "git_binary", "") if cfg is not None else ""
    return str(val or "").strip() or None


@router.get("/code-sources", summary="List team code projects and runtime capabilities")
async def get_code_sources(
    team_id: str | None = Query(default=None),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    is_admin = bool(getattr(user, "is_admin", False) or getattr(user, "role", "") == "admin")
    items = list_code_sources(
        server.services.db,
        user.id,
        team_id=team_id,
        is_admin=is_admin,
    )
    git_bin = await asyncio.to_thread(resolve_git_binary, _configured_git_binary(server))
    in_container = running_in_container()
    return {
        "items": items,
        "capabilities": {
            "is_admin": is_admin,
            "in_container": in_container,
            "git_available": git_bin is not None,
            "can_browse_server_dir": is_admin,
            "workspace_root_dir": _allowed_workspace_root(server, user),
        },
    }


@router.post("/code-sources", summary="Register a reusable team code project")
def post_code_source(
    body: CodeSourceCreateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    is_admin = bool(getattr(user, "is_admin", False) or getattr(user, "role", "") == "admin")
    try:
        return create_code_source(
            server.services.db,
            user.id,
            name=body.name,
            source_type=body.source_type,
            location=body.location,
            default_branch=body.default_branch,
            subdirectory=body.subdirectory,
            credential=body.credential,
            project_id=body.project_id,
            team_id=body.team_id,
            is_admin=is_admin,
            allowed_root=_allowed_workspace_root(server, user),
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/code-sources/{source_id}", summary="Update a registered team code project")
def patch_code_source(
    source_id: str,
    body: CodeSourceUpdateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    is_admin = bool(getattr(user, "is_admin", False) or getattr(user, "role", "") == "admin")
    try:
        return update_code_source(
            server.services.db,
            user.id,
            source_id,
            name=body.name,
            location=body.location,
            default_branch=body.default_branch,
            subdirectory=body.subdirectory,
            credential=body.credential,
            clear_credential=body.clear_credential,
            project_id=body.project_id,
            is_admin=is_admin,
            allowed_root=_allowed_workspace_root(server, user),
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.delete("/code-sources/{source_id}", summary="Delete a registered team code project")
def remove_code_source(
    source_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    is_admin = bool(getattr(user, "is_admin", False) or getattr(user, "role", "") == "admin")
    return delete_code_source(
        server.services.db,
        user.id,
        source_id,
        is_admin=is_admin,
    )


@router.post("/code-sources/probe", summary="Test a Git repository or directory and list branches")
async def probe_code_source(
    body: CodeSourceProbeInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    is_admin = bool(getattr(user, "is_admin", False) or getattr(user, "role", "") == "admin")
    try:
        return await probe_code_source_async(
            server.services.db,
            user.id,
            source_id=body.source_id,
            source_type=body.source_type,
            location=body.location,
            subdirectory=body.subdirectory,
            credential=body.credential,
            is_admin=is_admin,
            allowed_root=_allowed_workspace_root(server, user),
            configured_git=_configured_git_binary(server),
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.put("/tasks/{group_id}/code-source", summary="Bind, switch, or clear a task's code project")
async def put_task_code_source(
    group_id: str,
    body: TaskCodeBindingInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    try:
        return await bind_task_code_source_async(
            server.services.db,
            caller_user_id=user.id,
            group_id=group_id,
            code_source_id=body.code_source_id,
            code_branch=body.code_branch,
            code_subdirectory=body.code_subdirectory,
        )
    except ValueError as exc:
        raise _bad_request(exc) from exc
