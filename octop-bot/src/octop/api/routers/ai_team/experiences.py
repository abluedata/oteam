"""Team experiences, confirmed project requirements, and rule promotion routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query

from octop.api.deps import get_server, require_permission
from octop.api.routers.ai_team.deps import require_perm_key
from octop.api.routers.ai_team.schemas import (
    ConfirmRequirementInput,
    DirectExperienceInput,
    ExperiencePublishInput,
    PromoteRuleInput,
    RequirementActionInput,
    RequirementReferenceInput,
    RequirementUpdateInput,
)
from octop.infra.bot_groups.ai_team_domain import (
    confirm_project_requirement,
    create_team_experience,
    disable_experience,
    list_team_experiences,
    list_team_requirements,
    manage_requirement_ref,
    promote_my_ai_rule,
    publish_experience,
    sync_task_requirement_async,
    update_or_revoke_requirement,
)
from octop.infra.users.identity import User

router = APIRouter(tags=["ai-team-experiences"])


@router.get(
    "/experiences",
    summary="List team experiences scoped to the caller's team",
    operation_id="ai_team_experiences",
)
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
    "/requirements",
    summary="List confirmed project requirements scoped to the caller's team",
    operation_id="ai_team_requirements",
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


@router.post(
    "/requirements",
    summary="Confirm a public conversation message as a project requirement",
    operation_id="ai_team_create_requirement",
)
def create_requirement(
    body: ConfirmRequirementInput,
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return confirm_project_requirement(
        server.services.db,
        caller_user_id=user.id,
        caller_name=user.label or "成员",
        thread_id=body.thread_id,
        msg_pk=body.msg_pk,
        title=body.title,
        statement=body.statement,
        project_id=body.project_id,
        req_id=body.req_id,
        team_id=body.team_id,
    )


@router.patch(
    "/requirements/{req_id}",
    summary="Revise or revoke a confirmed project requirement",
    operation_id="ai_team_patch_requirement",
)
def patch_requirement(
    req_id: str,
    body: RequirementUpdateInput,
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_or_revoke_requirement(
        server.services.db,
        caller_user_id=user.id,
        req_id=req_id,
        new_statement=body.statement,
        title=body.title,
        revoke=body.revoke,
        enable=body.enable,
    )


@router.post(
    "/experiences/{exp_id}/publish",
    summary="Audit and publish a candidate team experience",
    operation_id="ai_team_publish_team_experience",
)
def publish_team_experience(
    exp_id: str,
    body: ExperiencePublishInput,
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return publish_experience(
        server.services.db,
        caller_user_id=user.id,
        caller_name=user.label or "成员",
        exp_id=exp_id,
        title=body.title,
        applicable_when=body.applicable_when,
        not_applicable_when=body.not_applicable_when,
        action_steps=body.action_steps,
    )


@router.post(
    "/experiences/{exp_id}/disable",
    summary="Disable a team experience from future task matching",
    operation_id="ai_team_disable_team_experience",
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


@router.post(
    "/tasks/{group_id}/sync-requirement",
    summary="Re-sync a task with a revised project requirement",
    operation_id="ai_team_task_requirement_sync",
)
async def task_requirement_sync(
    group_id: str,
    body: RequirementReferenceInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await sync_task_requirement_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        req_id=body.req_id,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.post(
    "/tasks/{group_id}/requirement-refs",
    summary="Attach or detach a confirmed project requirement on a task",
    operation_id="ai_team_task_requirement_ref",
)
def task_requirement_ref(
    group_id: str,
    body: RequirementActionInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return manage_requirement_ref(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        req_id=body.req_id,
        action=body.action,
    )


@router.post(
    "/promote-rule",
    summary="Promote a chat conclusion into a confirmed team requirement",
    operation_id="ai_team_promote_rule",
)
def promote_rule(
    body: PromoteRuleInput,
    user: User = Depends(require_permission("chat")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    require_perm_key(user, "octop_bot_exp")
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


@router.post(
    "/experiences",
    summary="Create and publish a direct team experience entry",
    operation_id="ai_team_post_team_experience",
)
def post_team_experience(
    body: DirectExperienceInput,
    user: User = Depends(require_permission("octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_team_experience(
        server.services.db,
        caller_user_id=user.id,
        title=body.title,
        statement=body.statement,
        project_id=body.project_id,
        source_group_id=body.source_group_id,
        team_id=body.team_id,
    )


__all__ = [
    "create_requirement",
    "disable_team_experience",
    "experiences",
    "patch_requirement",
    "post_team_experience",
    "promote_rule",
    "publish_team_experience",
    "requirements",
    "router",
    "task_requirement_ref",
    "task_requirement_sync",
]
