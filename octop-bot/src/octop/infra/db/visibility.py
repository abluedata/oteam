"""Resource-group SQL visibility predicates shared by repositories and user-group domain."""

from __future__ import annotations

RESOURCE_SKILL_PACKAGE = "skill_package"
RESOURCE_KNOWLEDGE_BASE = "knowledge_base"
RESOURCE_CONNECTOR = "connector"
CONNECTOR_FEATURE_KEY = "feature"
RESOURCE_MODEL = "model"
RESOURCE_STORAGE_BACKEND = "storage_backend"
STORAGE_FEATURE_KEY = "feature"  # legacy feature-wide key; prefer backend name
RESOURCE_PLUGIN = "plugin"
RESOURCE_BRIDGE = "bridge"
RESOURCE_EXPERT = "expert"

RESOURCE_TYPES = frozenset(
    {
        RESOURCE_SKILL_PACKAGE,
        RESOURCE_KNOWLEDGE_BASE,
        RESOURCE_CONNECTOR,
        RESOURCE_MODEL,
        RESOURCE_STORAGE_BACKEND,
        RESOURCE_PLUGIN,
        RESOURCE_BRIDGE,
        RESOURCE_EXPERT,
    }
)


def group_visibility_sql(resource_type: str, key_expr: str) -> str:
    """SQL fragment: no grants, or the bound user belongs to a granted group.

    ``resource_type`` and ``key_expr`` are fixed by the caller, not request data.
    The user id placeholder is ``?``.
    """
    if resource_type not in RESOURCE_TYPES:
        raise ValueError(f"unknown resource type {resource_type!r}")
    return (
        "NOT EXISTS ("
        " SELECT 1 FROM resource_group_grant g"
        f" WHERE g.resource_type = '{resource_type}' AND g.resource_key = {key_expr}"
        ") OR EXISTS ("
        " SELECT 1 FROM resource_group_grant g"
        " JOIN user_group_member m ON m.user_group_id = g.user_group_id"
        " JOIN user_group ug ON ug.user_group_id = g.user_group_id AND ug.enabled = 1"
        f" WHERE g.resource_type = '{resource_type}' AND g.resource_key = {key_expr}"
        " AND m.user_id = ?"
        ")"
    )
