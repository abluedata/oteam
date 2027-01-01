"""Thin HTTP permission guards and runtime policy helpers for AI Team routes."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter
from fastapi.routing import APIRoute

from octop.api.deps import require_any_permission
from octop.infra.bot_groups.ai_team_domain import change_task_execution
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)

ANY_AI_TEAM_PERM = require_any_permission("octop_bot", "octop_bot_exp")


def require_perm_key(user: User, key: str) -> None:
    if not user_has_permission(user, key):
        raise OctopError(
            ErrorCode.FORBIDDEN,
            f"missing permission: {key}",
            details={"permission": key},
        )


def crop_overview_for_user(bundle: dict[str, Any], user: User) -> dict[str, Any]:
    can_tasks = user_has_permission(user, "octop_bot")
    can_exp = user_has_permission(user, "octop_bot_exp")
    if not can_tasks:
        bundle["tasks"] = []
        bundle["pending_collaborations"] = []
        bundle["group"] = None
        bundle["sop_run"] = None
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


def allowed_workspace_root(server: Any, user: User) -> str | None:
    policy_repo = getattr(getattr(server, "services", None), "user_policy_repo", None)
    if policy_repo is None:
        return None
    return effective_workspace_root_dir(policy_repo.get(user.id, POLICY_WORKSPACE_ROOT_DIR))


def configured_git_binary(server: Any) -> str | None:
    cfg = getattr(server, "config", None)
    val = getattr(cfg, "git_binary", "") if cfg is not None else ""
    return str(val or "").strip() or None


async def run_task_execution(
    group_id: str,
    action: Literal["start-now", "cancel", "stop", "rollback"],
    user: User,
    server: Any,
) -> dict[str, Any]:
    return await change_task_execution(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        action=action,
    )


def mount_subrouter(parent: APIRouter, child: APIRouter) -> None:
    """Register child APIRoute entries onto parent so flat route introspection works."""
    for route in child.routes:
        if not isinstance(route, APIRoute):
            parent.include_router(child)
            return
        parent.add_api_route(
            route.path,
            route.endpoint,
            response_model=route.response_model,
            status_code=route.status_code,
            tags=list(route.tags),
            dependencies=list(route.dependencies),
            summary=route.summary,
            description=route.description,
            response_description=route.response_description,
            responses=route.responses,
            deprecated=route.deprecated,
            methods=list(route.methods) if route.methods else None,
            operation_id=route.operation_id,
            response_model_include=route.response_model_include,
            response_model_exclude=route.response_model_exclude,
            response_model_by_alias=route.response_model_by_alias,
            response_model_exclude_unset=route.response_model_exclude_unset,
            response_model_exclude_defaults=route.response_model_exclude_defaults,
            response_model_exclude_none=route.response_model_exclude_none,
            include_in_schema=route.include_in_schema,
            response_class=route.response_class,
            name=route.name,
            callbacks=route.callbacks,
            openapi_extra=route.openapi_extra,
        )


__all__ = [
    "ANY_AI_TEAM_PERM",
    "allowed_workspace_root",
    "configured_git_binary",
    "crop_overview_for_user",
    "mount_subrouter",
    "require_perm_key",
    "run_task_execution",
]
