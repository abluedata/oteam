"""FastAPI router for the Intelligent Organization (ai-team) workspace in Octop Bot."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server, require_admin
from octop.infra.bot_groups.ai_team import (
    approve_deliverable_version,
    attach_citation_to_group,
    confirm_project_requirement,
    create_deliverable_version,
    create_my_ai_thread,
    create_task_and_run_pipeline,
    disable_experience,
    get_citation_provenance,
    get_llm_config,
    get_workspace_bundle,
    list_available_roles,
    list_demo_users,
    list_my_ai_threads,
    list_my_teams,
    list_team_public_threads,
    post_my_ai_message,
    post_task_message,
    publish_experience,
    reject_deliverable_version,
    reset_demo_data,
    save_llm_config,
    set_thread_visibility,
    test_llm_connection,
    update_or_revoke_requirement,
    update_task_settings,
)
from octop.infra.users.identity import User

router = APIRouter(prefix="/ai-team", tags=["octop-bot-ai-team"])


class ThreadVisibilityPatch(BaseModel):
    visibility: Literal["private", "public"]
    project_id: str = Field(default="customer-a", min_length=1, max_length=120)


class CreateMyAiThreadInput(BaseModel):
    title: str = Field(default="", max_length=200)
    project_id: str = Field(default="customer-a", min_length=1, max_length=120)
    visibility: Literal["private", "public"] = "public"


class MyAiMessageInput(BaseModel):
    content: str = Field(min_length=1, max_length=8000)


class CreateTaskInput(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    project_id: str = Field(default="customer-a", min_length=1, max_length=120)
    goal: str = Field(default="", max_length=4000)
    input_doc_name: str = Field(default="任务输入资料.md", max_length=200)
    input_content: str = Field(default="", max_length=20000)
    acceptance_criteria: str = Field(default="", max_length=4000)
    budget_limit_cents: int = Field(default=2500, ge=500, le=100000)
    team_id: str | None = Field(default=None, max_length=120)
    member_agent_ids: list[str] | None = Field(default=None, max_length=16)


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
    project_id: str = Field(default="customer-a", min_length=1, max_length=120)
    req_id: str | None = None


class RequirementUpdateInput(BaseModel):
    statement: str | None = Field(default=None, max_length=4000)
    revoke: bool = False


class DeliverableRejectInput(BaseModel):
    comment: str = Field(min_length=1, max_length=4000)
    auto_revise: bool = True


class DeliverableCreateInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    content_md: str = Field(min_length=1)
    page_summary: str = "正文 8/10 页 ✓"
    input_doc_name: str = "客户访谈记录.md"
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


@router.get("/overview", summary="Load the full live Intelligent Organization workspace state")
def overview(
    group_id: str | None = Query(default=None),
    team_id: str | None = Query(default=None),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_workspace_bundle(
        server.services.db, user.id, group_id=group_id, team_id=team_id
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
def test_llm(
    body: LlmConfigInput | None = None,
    _: User = Depends(require_admin()),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return test_llm_connection(
        server.services.db,
        base_url=body.base_url if body else None,
        model=body.model if body else None,
        api_key=body.api_key if body else None,
    )


@router.post("/tasks", summary="Create a new task and run its 1~N custom role pipeline")
def create_task(
    body: CreateTaskInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_task_and_run_pipeline(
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
    )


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
    )


@router.post("/my-ai/threads/{thread_id}/messages", summary="Chat with personal AI assistant")
def send_my_ai_message(
    thread_id: str,
    body: MyAiMessageInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return post_my_ai_message(
        server.services.db,
        caller_user_id=user.id,
        thread_id=thread_id,
        content=body.content,
    )


@router.patch("/threads/{thread_id}/visibility", summary="Set a thread's public/private visibility")
def patch_thread_visibility(
    thread_id: str,
    body: ThreadVisibilityPatch,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return set_thread_visibility(
        server.services.db,
        caller_user_id=user.id,
        thread_id=thread_id,
        visibility=body.visibility,
        project_id=body.project_id,
    )


@router.get("/public-threads", summary="List or search team-public work conversations (read-only)")
def get_public_threads(
    project_id: str | None = Query(default=None),
    q: str = Query(default="", max_length=200),
    team_id: str | None = Query(default=None),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_team_public_threads(
        server.services.db,
        caller_user_id=user.id,
        project_id=project_id,
        query=q,
        team_id=team_id,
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
    name = getattr(user, "display_name", None) or user.username or "小张"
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
    )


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
def send_task_message(
    group_id: str,
    body: TaskMessageInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return post_task_message(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        text=body.text,
        attachment_name=body.attachment_name,
        attachment_content=body.attachment_content,
    )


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
    return approve_deliverable_version(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        version=version,
    )


@router.post("/groups/{group_id}/deliverables/{version}/reject", summary="Reject deliverable version and trigger bounded auto-revision")
def reject_deliverable(
    group_id: str,
    version: int,
    body: DeliverableRejectInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    name = getattr(user, "display_name", None) or user.username or "小李"
    return reject_deliverable_version(
        server.services.db,
        caller_user_id=user.id,
        caller_name=name,
        group_id=group_id,
        version=version,
        comment=body.comment,
        auto_revise=body.auto_revise,
    )


@router.post("/experiences/{exp_id}/publish", summary="Audit and publish a candidate team experience")
def publish_team_experience(
    exp_id: str,
    body: ExperiencePublishInput,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    name = getattr(user, "display_name", None) or user.username or "小李"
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
