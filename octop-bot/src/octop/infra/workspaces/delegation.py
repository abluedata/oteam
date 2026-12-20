"""Long-lived, owner-only permission for Xiao O to work in a registered folder."""

from __future__ import annotations

import hashlib
from pathlib import Path

from pydantic import BaseModel, ConfigDict

from octop.infra.bot_groups.ai_team_domain.code_sources import get_code_source_row
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.user_policies import UserPolicyRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.paths import PathLayout
from octop.infra.utils.ulid import new_ulid

from .text_edit import resolve_workspace_write_root


class WorkspaceGrant(BaseModel):
    model_config = ConfigDict(frozen=True)
    workspace_id: str
    name: str
    revision: str
    identity: str


def _prefix(owner: int) -> str:
    return f"octop_bot:workspace:{owner}:"


def _root(db: DatabasePool, owner: int, workspace_id: str) -> Path:
    policy = UserPolicyRepo(db).get(owner, POLICY_WORKSPACE_ROOT_DIR)
    root = resolve_workspace_write_root(
        db, owner, workspace_id, allowed_root=effective_workspace_root_dir(policy)
    ).resolve(strict=True)
    if root.is_relative_to(PathLayout.from_env().root.resolve()):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return root


def _identity(root: Path) -> str:
    info = root.stat()
    return hashlib.sha256(f"{root}\0{info.st_dev}\0{info.st_ino}".encode()).hexdigest()


def set_delegation(db: DatabasePool, owner: int, workspace_id: str, enabled: bool) -> bool:
    repo = SettingsRepo(db)
    key = _prefix(owner) + workspace_id
    if not enabled:
        # Revocation must remain possible after the directory disappears or policy changes.
        repo.delete(key)
        return False
    root = _root(db, owner, workspace_id)
    identity = _identity(root)
    if not (repo.get(key) or "").endswith(":" + identity):
        repo.set(key, f"{new_ulid()}:{identity}")
    return True


def authorized_root(db: DatabasePool, owner: int, grant: WorkspaceGrant) -> Path:
    value = SettingsRepo(db).get(_prefix(owner) + grant.workspace_id)
    if value != f"{grant.revision}:{grant.identity}":
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    root = _root(db, owner, grant.workspace_id)
    if _identity(root) != grant.identity:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return root


def workspace_grant(db: DatabasePool, owner: int, workspace_id: str) -> WorkspaceGrant:
    value = SettingsRepo(db).get(_prefix(owner) + workspace_id)
    if not value:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    row = get_code_source_row(db, owner, workspace_id)
    revision, _, identity = value.partition(":")
    grant = WorkspaceGrant(
        workspace_id=workspace_id, name=str(row["name"]), revision=revision, identity=identity
    )
    authorized_root(db, owner, grant)
    return grant


def authorized_workspaces(db: DatabasePool, owner: int) -> list[WorkspaceGrant]:
    prefix = _prefix(owner)
    grants = []
    for key in SettingsRepo(db).with_prefix(prefix):
        try:
            grants.append(workspace_grant(db, owner, key.removeprefix(prefix)))
        except (OctopError, OSError):
            continue
    return grants
