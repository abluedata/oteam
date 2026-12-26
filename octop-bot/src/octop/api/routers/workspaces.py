"""Standalone panoramic Workspaces API router (/api/workspaces/*)."""

from __future__ import annotations

import asyncio
import mimetypes
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from octop.api.common.content_disposition import content_disposition
from octop.api.deps import get_server, require_any_permission
from octop.api.routers.ai_team.deps import allowed_workspace_root, configured_git_binary
from octop.infra.users.identity import User
from octop.infra.workspaces import (
    add_local_workspace,
    create_workspace_subfolder,
    get_workspace_git_diff_async,
    get_workspace_git_status_async,
    list_workspace_files,
    list_workspace_memories,
    list_workspaces_async,
    read_workspace_file,
    remove_local_workspace,
    resolve_workspace_root,
    resolve_workspace_write_root,
    save_workspace_text,
)
from octop.infra.workspaces.content_search import warm_search
from octop.infra.workspaces.file_actions import WorkspaceAction, apply_workspace_action
from octop.infra.workspaces.local_sessions_init import show_workspace

from .organization import Owner, Runs

router = APIRouter()
_WORKSPACE_PERM = require_any_permission("octop_bot", "chat", "octop_bot_myai")


class WorkspaceCreateInput(BaseModel):
    location: str = Field(..., description="Local directory path to attach as a workspace")
    name: str = Field(default="", description="Optional display name for the workspace")


class WorkspaceFolderCreateInput(BaseModel):
    parent_path: str = Field(default=".", description="Workspace-relative parent directory")
    name: str = Field(..., description="New subfolder name")


class WorkspaceActionInput(BaseModel):
    action: WorkspaceAction
    path: str = Field(min_length=1)
    destination: str | None = None


class WorkspaceActionResult(BaseModel):
    applied: bool


class WorkspaceTextSaveInput(BaseModel):
    content: str = Field(max_length=1024 * 1024)
    expected_content: str = Field(max_length=1024 * 1024)


class WorkspaceTextSaveResult(BaseModel):
    saved: bool


class WorkspaceDelegation(BaseModel):
    enabled: bool = Field(strict=True)


class WorkspaceCapabilitiesModel(BaseModel):
    is_admin: bool
    in_container: bool
    git_available: bool
    workspace_root_dir: str | None = None


class WorkspaceItemModel(BaseModel):
    id: str
    name: str
    display_path: str
    root_path: str
    kind: str
    is_git_repo: bool
    branch: str | None = None
    changed_count: int = 0
    exists: bool = True
    can_remove: bool = False
    can_write: bool = False
    can_delegate: bool = False
    delegated: bool = False


class WorkspaceListResponseModel(BaseModel):
    items: list[WorkspaceItemModel]
    capabilities: WorkspaceCapabilitiesModel


class WorkspaceDeleteResponseModel(BaseModel):
    deleted: bool
    workspace_id: str


class WorkspaceContentMatchModel(BaseModel):
    line: int
    preview: str


class WorkspaceFileEntryModel(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int
    modified_ms: int
    content_match: WorkspaceContentMatchModel | None = None


class WorkspaceFilesListResponseModel(BaseModel):
    path: str
    query: str
    entries: list[WorkspaceFileEntryModel]
    truncated: bool


class WorkspaceMemoryEntryModel(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int
    modified_ms: int
    category: str


class WorkspaceMemoriesResponseModel(BaseModel):
    items: list[WorkspaceMemoryEntryModel]


class WorkspaceGitFileModel(BaseModel):
    path: str
    status: str
    staged: bool
    added: int | None = None
    removed: int | None = None
    orig_path: str | None = None


class WorkspaceGitStatusResponseModel(BaseModel):
    is_repo: bool
    git_available: bool
    branch: str | None = None
    upstream: str | None = None
    ahead: int = 0
    behind: int = 0
    head_short: str | None = None
    added: int = 0
    removed: int = 0
    files: list[WorkspaceGitFileModel] = Field(default_factory=list)


class WorkspaceGitDiffResponseModel(BaseModel):
    path: str
    staged: bool
    diff: str
    truncated: bool = False
    binary: bool = False


def _octop_home(server: Any) -> Any:
    return getattr(getattr(server, "paths", None), "root", None)


@router.get(
    "",
    summary="List browsable local workspaces and runtime capabilities",
    response_model=WorkspaceListResponseModel,
)
async def get_workspaces(
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await list_workspaces_async(
        server.services.db,
        user.id,
        is_admin=user.is_admin,
        octop_home=_octop_home(server),
        allowed_root=allowed_workspace_root(server, user),
        configured_git=configured_git_binary(server),
    )


@router.post(
    "",
    summary="Register a local host folder as a workspace",
    response_model=WorkspaceItemModel,
)
async def post_workspace(
    body: WorkspaceCreateInput,
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    item = await asyncio.to_thread(
        add_local_workspace,
        server.services.db,
        user.id,
        location=body.location,
        name=body.name,
        is_admin=user.is_admin,
        allowed_root=allowed_workspace_root(server, user),
    )
    await asyncio.to_thread(show_workspace, server.services, user, item["id"])
    return item


@router.put(
    "/{workspace_id}/delegation",
    summary="Grant or revoke private expert access to an owned local workspace",
    response_model=WorkspaceDelegation,
)
async def put_delegation(
    workspace_id: str,
    body: WorkspaceDelegation,
    user: Owner,
    runs: Runs,
) -> WorkspaceDelegation:
    enabled = await runs.org.set_workspace_delegation(user.id, workspace_id, body.enabled)
    return WorkspaceDelegation(enabled=enabled)


@router.delete(
    "/{workspace_id}",
    summary="Unregister a custom local workspace",
    response_model=WorkspaceDeleteResponseModel,
)
async def delete_workspace(
    workspace_id: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await asyncio.to_thread(
        remove_local_workspace,
        server.services.db,
        user.id,
        workspace_id,
        is_admin=user.is_admin,
    )


@router.get(
    "/{workspace_id}/files",
    summary="List workspace files or search paths and UTF-8 text",
    response_model_exclude_none=True,
    response_model=WorkspaceFilesListResponseModel,
)
async def get_workspace_files(
    workspace_id: str,
    background_tasks: BackgroundTasks,
    path: str = Query(default="."),
    q: str = Query(default=""),
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    root = await asyncio.to_thread(
        resolve_workspace_root,
        server.services.db,
        user.id,
        workspace_id,
        is_admin=user.is_admin,
        octop_home=_octop_home(server),
        allowed_root=allowed_workspace_root(server, user),
    )
    listing = await asyncio.to_thread(list_workspace_files, root, path=path, query=q)
    if not listing["query"] and listing["path"] == "." and workspace_id != "default":
        background_tasks.add_task(warm_search, root)
    return listing


@router.post(
    "/{workspace_id}/folders",
    summary="Create a new subfolder inside a workspace",
    response_model=WorkspaceFileEntryModel,
    response_model_exclude_none=True,
)
async def post_workspace_folder(
    workspace_id: str,
    body: WorkspaceFolderCreateInput,
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    root = await asyncio.to_thread(
        resolve_workspace_write_root,
        server.services.db,
        user.id,
        workspace_id,
        allowed_root=allowed_workspace_root(server, user),
    )
    return await asyncio.to_thread(
        create_workspace_subfolder,
        root,
        parent_path=body.parent_path,
        name=body.name,
    )


@router.get(
    "/{workspace_id}/file",
    summary="Preview or download a file from a workspace",
    response_class=Response,
    responses={200: {"content": {"application/octet-stream": {}}}},
)
async def get_workspace_file(
    workspace_id: str,
    path: str = Query(...),
    inline: bool = Query(default=True),
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> Response:
    root = await asyncio.to_thread(
        resolve_workspace_root,
        server.services.db,
        user.id,
        workspace_id,
        is_admin=user.is_admin,
        octop_home=_octop_home(server),
        allowed_root=allowed_workspace_root(server, user),
    )
    name, data, _rel, size, modified_ms = await asyncio.to_thread(
        read_workspace_file, root, path=path
    )
    media_type = (
        (mimetypes.guess_type(name)[0] or "application/octet-stream")
        if inline
        else "application/octet-stream"
    )
    disposition = "inline" if inline else "attachment"
    return Response(
        content=data,
        media_type=media_type,
        headers={
            "Content-Disposition": content_disposition(name, disposition=disposition),
            "X-File-Size": str(size),
            "X-File-Mtime": str(modified_ms),
            "Cache-Control": "no-store",
        },
    )


@router.put(
    "/{workspace_id}/file",
    summary="Save an existing text file in an owned local workspace",
    response_model=WorkspaceTextSaveResult,
)
async def put_workspace_text(
    workspace_id: str,
    body: WorkspaceTextSaveInput,
    path: str = Query(...),
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, bool]:
    root = await asyncio.to_thread(
        resolve_workspace_write_root,
        server.services.db,
        user.id,
        workspace_id,
        allowed_root=allowed_workspace_root(server, user),
    )
    saved = await asyncio.to_thread(save_workspace_text, root, path=path, **body.model_dump())
    if not saved:
        raise HTTPException(status_code=409, detail="Workspace file changed")
    return {"saved": True}


@router.post(
    "/{workspace_id}/file-actions",
    summary="Create, move, copy or trash an entry in an owned local workspace",
    response_model=WorkspaceActionResult,
)
async def post_workspace_action(
    workspace_id: str,
    body: WorkspaceActionInput,
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> WorkspaceActionResult:
    root = await asyncio.to_thread(
        resolve_workspace_write_root,
        server.services.db,
        user.id,
        workspace_id,
        allowed_root=allowed_workspace_root(server, user),
    )
    await asyncio.to_thread(apply_workspace_action, root, **body.model_dump())
    return WorkspaceActionResult(applied=True)


@router.get(
    "/{workspace_id}/memories",
    summary="List workspace-level memory and instruction documents",
    response_model=WorkspaceMemoriesResponseModel,
)
async def get_workspace_memories(
    workspace_id: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    root = await asyncio.to_thread(
        resolve_workspace_root,
        server.services.db,
        user.id,
        workspace_id,
        is_admin=user.is_admin,
        octop_home=_octop_home(server),
        allowed_root=allowed_workspace_root(server, user),
    )
    items = await asyncio.to_thread(list_workspace_memories, root)
    return {"items": items}


@router.get(
    "/{workspace_id}/git/status",
    summary="Inspect Git branch and changed files for a workspace",
    response_model=WorkspaceGitStatusResponseModel,
)
async def get_workspace_git_status(
    workspace_id: str,
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    root = await asyncio.to_thread(
        resolve_workspace_root,
        server.services.db,
        user.id,
        workspace_id,
        is_admin=user.is_admin,
        octop_home=_octop_home(server),
        allowed_root=allowed_workspace_root(server, user),
    )
    return await get_workspace_git_status_async(root, configured_git=configured_git_binary(server))


@router.get(
    "/{workspace_id}/git/diff",
    summary="Inspect unified Git diff for a changed file in a workspace",
    response_model=WorkspaceGitDiffResponseModel,
)
async def get_workspace_git_diff(
    workspace_id: str,
    path: str = Query(...),
    staged: bool = Query(default=False),
    user: User = Depends(_WORKSPACE_PERM),
    server: Any = Depends(get_server),
) -> dict[str, object]:
    root = await asyncio.to_thread(
        resolve_workspace_root,
        server.services.db,
        user.id,
        workspace_id,
        is_admin=user.is_admin,
        octop_home=_octop_home(server),
        allowed_root=allowed_workspace_root(server, user),
    )
    return await get_workspace_git_diff_async(
        root,
        path=path,
        staged=staged,
        configured_git=configured_git_binary(server),
    )
