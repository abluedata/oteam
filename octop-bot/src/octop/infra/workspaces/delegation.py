"""Owner-scoped workspace access for standing delegation and confirmed tasks."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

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

from .explorer import SKIP_SEARCH_DIRS
from .text_edit import resolve_workspace_write_root

WorkspaceMode = Literal["read", "write"]


def sanitize_workspace_alias(raw: str, fallback: str) -> str:
    cleaned = "".join("-" if ch in '/\\:<>"|?*\0' or ord(ch) < 32 else ch for ch in raw.strip())
    parts = [p for p in cleaned.split() if p]
    slug = "-".join(parts).strip(".- ")
    if not slug or slug in {".", ".."} or slug in SKIP_SEARCH_DIRS:
        return fallback
    return slug[:64]


def validate_alias(alias: str) -> str:
    text = alias.strip()
    if not text:
        return ""
    if (
        len(text) > 64
        or text.startswith(".")
        or text in {".", ".."}
        or text in SKIP_SEARCH_DIRS
        or any(ch in '/\\:<>"|?*\0' or ord(ch) < 32 for ch in text)
    ):
        raise ValueError("invalid workspace mount alias")
    return text


class WorkspaceBinding(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    workspace_id: str = Field(min_length=1, max_length=128)
    alias: str = Field(default="", max_length=64, exclude_if=lambda value: not value)
    mode: WorkspaceMode = Field(default="write", exclude_if=lambda value: value == "write")

    @field_validator("alias")
    @classmethod
    def check_alias(cls, value: str) -> str:
        return validate_alias(value)


class WorkspaceGrant(BaseModel):
    model_config = ConfigDict(frozen=True)
    workspace_id: str
    name: str
    revision: str
    identity: str
    task_only: bool = Field(default=False, exclude_if=lambda v: not v)
    alias: str = Field(default="", exclude_if=lambda value: not value)
    mode: WorkspaceMode = Field(default="write", exclude_if=lambda value: value == "write")


def assign_mount_grants(
    grants: list[tuple[WorkspaceGrant, WorkspaceBinding]],
) -> list[WorkspaceGrant]:
    """Attach unique safe aliases and requested modes for bound workspaces."""
    if len(grants) == 1:
        grant, binding = grants[0]
        return [grant.model_copy(update={"alias": binding.alias, "mode": binding.mode})]
    used: set[str] = set()
    assigned: list[WorkspaceGrant] = []
    for grant, binding in grants:
        fallback = f"ws-{grant.workspace_id[-6:].lower()}"
        base = binding.alias or sanitize_workspace_alias(grant.name, fallback)
        candidate = base
        idx = 2
        while candidate.casefold() in used or candidate in SKIP_SEARCH_DIRS:
            suffix = f"-{idx}"
            candidate = f"{base[: 64 - len(suffix)]}{suffix}"
            idx += 1
        used.add(candidate.casefold())
        assigned.append(grant.model_copy(update={"alias": candidate, "mode": binding.mode}))
    return assigned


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
        # Rotate even without standing access so old task snapshots stay invalid.
        if repo.get(key) is None:
            row = get_code_source_row(db, owner, workspace_id)
            if row["created_by"] != owner or row["source_type"] != "local_dir":
                raise OctopError.localized(ErrorCode.FORBIDDEN)
        repo.set(key, "revoked:" + new_ulid())
        return False
    root = _root(db, owner, workspace_id)
    identity = _identity(root)
    if not (repo.get(key) or "").endswith(":" + identity):
        repo.set(key, f"{new_ulid()}:{identity}")
    return True


def _task_revision(owner: int, value: str | None) -> str:
    if value and not value.startswith("revoked:"):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return f"task:{owner}:{value or 'initial'}"


def authorized_root(db: DatabasePool, owner: int, grant: WorkspaceGrant) -> Path:
    value = SettingsRepo(db).get(_prefix(owner) + grant.workspace_id)
    if grant.task_only:
        if grant.revision != _task_revision(owner, value):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
    elif value != f"{grant.revision}:{grant.identity}":
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    root = _root(db, owner, grant.workspace_id)
    if _identity(root) != grant.identity:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return root


def workspace_grant(
    db: DatabasePool, owner: int, workspace_id: str, *, task_only: bool = False
) -> WorkspaceGrant:
    value = SettingsRepo(db).get(_prefix(owner) + workspace_id)
    if task_only:
        # Never store a one-task snapshot in the reusable delegation list.
        root = _root(db, owner, workspace_id)
        row = get_code_source_row(db, owner, workspace_id)
        return WorkspaceGrant(
            workspace_id=workspace_id,
            name=str(row["name"]),
            task_only=True,
            revision=_task_revision(owner, value),
            identity=_identity(root),
            mode="read",
        )
    if not value or value.startswith("revoked:"):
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
