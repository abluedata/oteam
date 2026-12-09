"""Teams, preset roles, members, LLM settings, and thread visibility routes."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Query

from octop.api.deps import (
    current_user,
    get_server,
    require_admin,
    require_any_permission,
    require_permission,
)
from octop.api.routers.ai_team.deps import ANY_AI_TEAM_PERM
from octop.api.routers.ai_team.schemas import (
    AiTeamRoleEngineUpdateInput,
    LlmConfigInput,
    PresetRoleUpdateInput,
    TeamMemberDutiesInput,
    ThreadVisibilityPatch,
)
from octop.infra.bot_groups.ai_team_domain import (
    get_llm_config,
    list_available_roles,
    list_demo_users,
    list_my_teams,
    list_team_public_threads,
    reset_demo_data,
    save_llm_config,
    set_thread_visibility,
    test_llm_connection,
    update_preset_role,
    update_role_engine,
    update_team_member_duties,
)
from octop.infra.users.identity import User

router = APIRouter(tags=["ai-team-teams-roles"])


@router.get(
    "/my-teams",
    summary="List enabled teams the current signed-in member belongs to",
    operation_id="ai_team_my_teams",
)
def my_teams(
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_my_teams(server.services.db, user.id)


@router.get(
    "/roles",
    summary="List custom AI roles eligible for task orchestration",
    operation_id="ai_team_available_roles",
)
def available_roles(
    team_id: str | None = Query(default=None),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_available_roles(server.services.db, user.id, team_id=team_id)


@router.patch(
    "/roles/{agent_id}",
    summary="Update a built-in preset AI role's team instructions",
    operation_id="ai_team_patch_preset_role",
)
def patch_preset_role(
    agent_id: str,
    body: PresetRoleUpdateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_preset_role(
        server.services.db,
        caller_user_id=user.id,
        agent_id=agent_id,
        name=body.name,
        description=body.description,
        system_prompt=body.system_prompt,
        default_model=body.default_model,
        team_id=body.team_id,
    )


@router.put(
    "/roles/{agent_id}/engine",
    summary="Set a team or personal default execution engine for an AI role",
    operation_id="ai_team_put_role_engine",
)
def put_role_engine(
    agent_id: str,
    body: AiTeamRoleEngineUpdateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_role_engine(
        server.services.db,
        caller_user_id=user.id,
        agent_id=agent_id,
        engine=body.model_dump(exclude={"team_id"}),
        team_id=body.team_id,
    )


@router.get(
    "/users",
    summary="List same-team workspace members",
    operation_id="ai_team_users",
)
def users(
    team_id: str | None = Query(default=None),
    user: User = Depends(ANY_AI_TEAM_PERM),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return list_demo_users(server.services.db, caller_user_id=user.id, team_id=team_id)


@router.post(
    "/seed-demo",
    summary="Reset and seed demo workspace (admin + OCTOP_DEMO_MODE=1 only)",
    operation_id="ai_team_seed_demo",
)
def seed_demo(
    _: User = Depends(require_admin()),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return reset_demo_data(server.services.db)


@router.get(
    "/llm-config",
    summary="Get OpenAI-compatible LLM configuration (masked)",
    operation_id="ai_team_get_llm",
)
def get_llm(
    _: User = Depends(ANY_AI_TEAM_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_llm_config(server.services.db, mask_key=True)


@router.put(
    "/llm-config",
    summary="Save OpenAI-compatible LLM configuration (admin)",
    operation_id="ai_team_put_llm",
)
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
    "/llm-config/test",
    summary="Test configured OpenAI-compatible LLM connectivity (admin)",
    operation_id="ai_team_test_llm",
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


@router.patch(
    "/threads/{thread_id}/visibility",
    summary="Set a thread's public/private visibility",
    operation_id="ai_team_patch_thread_visibility",
)
def patch_thread_visibility(
    thread_id: str,
    body: ThreadVisibilityPatch,
    user: User = Depends(require_permission("chat")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return set_thread_visibility(
        server.services.db,
        caller_user_id=user.id,
        thread_id=thread_id,
        visibility=body.visibility,
        project_id=body.project_id,
        team_id=body.team_id,
    )


@router.get(
    "/public-threads",
    summary="List or search team-public work conversations (read-only)",
    operation_id="ai_team_get_public_threads",
)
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


@router.patch(
    "/teams/{team_id}/members/{member_user_id}",
    summary="Update a team member's role title and responsibility",
    operation_id="ai_team_patch_team_member_duties",
)
def patch_team_member_duties(
    team_id: str,
    member_user_id: int,
    body: TeamMemberDutiesInput,
    user: User = Depends(ANY_AI_TEAM_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return update_team_member_duties(
        server.services.db,
        caller_user_id=user.id,
        team_id=team_id,
        member_user_id=member_user_id,
        role_title=body.role_title,
        responsibility=body.responsibility,
    )


__all__ = [
    "available_roles",
    "get_llm",
    "get_public_threads",
    "my_teams",
    "patch_preset_role",
    "patch_team_member_duties",
    "patch_thread_visibility",
    "put_llm",
    "router",
    "seed_demo",
    "test_llm",
    "users",
]
