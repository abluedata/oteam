"""Reusable team code project CRUD, Git/directory probing, and task code binding routes."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Query

from octop.api.deps import get_server, require_permission
from octop.api.routers.ai_team.deps import allowed_workspace_root, configured_git_binary
from octop.api.routers.ai_team.schemas import (
    CodeSourceCreateInput,
    CodeSourceProbeInput,
    CodeSourceUpdateInput,
    TaskCodeBindingInput,
)
from octop.infra.bot_groups.ai_team_domain import (
    bind_task_code_source_async,
    create_code_source,
    delete_code_source,
    list_code_sources,
    probe_code_source_async,
    update_code_source,
)
from octop.infra.git.binary import resolve_git_binary
from octop.infra.users.identity import User
from octop.infra.utils.host_dirs import running_in_container

router = APIRouter(tags=["ai-team-code-sources"])


@router.get(
    "/code-sources",
    summary="List team code projects and runtime capabilities",
    operation_id="ai_team_get_code_sources",
)
async def get_code_sources(
    team_id: str | None = Query(default=None),
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    is_admin = user.is_admin
    items = list_code_sources(
        server.services.db,
        user.id,
        team_id=team_id,
        is_admin=is_admin,
    )
    git_bin = await asyncio.to_thread(resolve_git_binary, configured_git_binary(server))
    in_container = running_in_container()
    return {
        "items": items,
        "capabilities": {
            "is_admin": is_admin,
            "in_container": in_container,
            "git_available": git_bin is not None,
            "can_browse_server_dir": is_admin,
            "workspace_root_dir": allowed_workspace_root(server, user),
        },
    }


@router.post(
    "/code-sources",
    summary="Register a reusable team code project",
    operation_id="ai_team_post_code_source",
)
def post_code_source(
    body: CodeSourceCreateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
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
        is_admin=user.is_admin,
        allowed_root=allowed_workspace_root(server, user),
    )


@router.patch(
    "/code-sources/{source_id}",
    summary="Update a registered team code project",
    operation_id="ai_team_patch_code_source",
)
def patch_code_source(
    source_id: str,
    body: CodeSourceUpdateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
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
        is_admin=user.is_admin,
        allowed_root=allowed_workspace_root(server, user),
    )


@router.delete(
    "/code-sources/{source_id}",
    summary="Delete a registered team code project",
    operation_id="ai_team_remove_code_source",
)
def remove_code_source(
    source_id: str,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return delete_code_source(
        server.services.db,
        user.id,
        source_id,
        is_admin=user.is_admin,
    )


@router.post(
    "/code-sources/probe",
    summary="Test a Git repository or directory and list branches",
    operation_id="ai_team_probe_code_source",
)
async def probe_code_source(
    body: CodeSourceProbeInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await probe_code_source_async(
        server.services.db,
        user.id,
        source_id=body.source_id,
        source_type=body.source_type,
        location=body.location,
        subdirectory=body.subdirectory,
        credential=body.credential,
        is_admin=user.is_admin,
        allowed_root=allowed_workspace_root(server, user),
        configured_git=configured_git_binary(server),
    )


@router.put(
    "/tasks/{group_id}/code-source",
    summary="Bind, switch, or clear a task's code project",
    operation_id="ai_team_put_task_code_source",
)
async def put_task_code_source(
    group_id: str,
    body: TaskCodeBindingInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await bind_task_code_source_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        code_source_id=body.code_source_id,
        code_branch=body.code_branch,
        code_subdirectory=body.code_subdirectory,
    )


__all__ = [
    "get_code_sources",
    "patch_code_source",
    "post_code_source",
    "probe_code_source",
    "put_task_code_source",
    "remove_code_source",
    "router",
]
