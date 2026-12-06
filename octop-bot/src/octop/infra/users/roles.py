"""User role template domain rules, assignment resolution, and grant guards."""

from __future__ import annotations

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.user_roles import (
    ADMIN_USER_ROLE_ID,
    BUILTIN_USER_ROLE_IDS,
    SEEDED_USER_ROLE_ID,
    UserRoleRepo,
    UserRoleRow,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import PERMISSIONS, expand_permission_grants

__all__ = [
    "ADMIN_USER_ROLE_ID",
    "BUILTIN_USER_ROLE_IDS",
    "SEEDED_USER_ROLE_ID",
    "UserRoleRow",
    "assert_can_assign_permissions",
    "resolve_role_template",
    "role_assignment_for",
    "seeded_user_role_assignment",
]


def filter_known_permissions(keys: list[str]) -> list[str]:
    """Filter stored role permission keys to those known by the running build."""
    return [key for key in keys if key in PERMISSIONS]


def role_assignment_for(
    db: DatabasePool,
    user_role_id: str,
) -> tuple[str, str | None, list[str], list[tuple[str, str]]] | None:
    """Defaults from one role template, or ``None`` when that template no longer exists."""
    role = UserRoleRepo(db).get(user_role_id)
    if role is None:
        return None
    return (
        role.user_role_id,
        role.user_role_name,
        filter_known_permissions(role.permissions),
        list(role.policies),
    )


def seeded_user_role_assignment(
    db: DatabasePool,
) -> tuple[str, str | None, list[str], list[tuple[str, str]]] | None:
    """Defaults from the preset ``user`` role when that role still exists."""
    return role_assignment_for(db, SEEDED_USER_ROLE_ID)


def resolve_role_template(
    role_repo: UserRoleRepo,
    role_id: str,
) -> tuple[str, str, list[str], list[tuple[str, str]]]:
    """Return ``(role_id, role_name, permissions, policies)`` or raise ``OctopError``."""
    cleaned = (role_id or "").strip()
    if not cleaned:
        raise OctopError(ErrorCode.FORBIDDEN, "role is required", status=400)
    role = role_repo.get(cleaned)
    if role is None:
        raise OctopError(ErrorCode.NOT_FOUND, "role not found")
    if role.is_admin:
        return role.user_role_id, role.user_role_name, [], []
    return (
        role.user_role_id,
        role.user_role_name,
        filter_known_permissions(role.permissions),
        list(role.policies),
    )


def assert_can_assign_permissions(actor: User, permissions: list[str]) -> None:
    """Non-admin actors may only grant permissions they themselves hold."""
    if actor.is_admin:
        return
    held = set(expand_permission_grants(list(actor.permissions or [])))
    missing = sorted(set(expand_permission_grants(permissions)) - held)
    if missing:
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "cannot grant permissions you do not hold",
            details={"missing": missing},
        )
