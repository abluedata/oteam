"""Multi-user, multi-team isolation and custom role resolution helpers."""

from __future__ import annotations

import contextlib
import json
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .common import DEFAULT_PIPELINE_ROLES
from .role_engine_store import (
    PRESET_ROLE_DEFAULT_DESCS,
    RoleEngineSpec,
    extract_managed_runner,
    load_preset_role_overrides,
    load_scope_role_engines,
    normalize_role_engine_spec,
    normalize_stored_role_entry,
    save_preset_role_override,
    save_scope_role_engine,
)

_DEMO_JOB_TITLES = {
    "xiaoli": "产品负责人",
    "xiaozhang_demo": "后端负责人",
    "chenmin_demo": "质量负责人",
    "wang_external": "外部团队成员",
}
_DEMO_AVATAR_CLASSES = {
    "xiaoli": "ava-li",
    "xiaozhang_demo": "ava-zhang",
    "wang_external": "ava-ext",
}


def _job_title(username: str, role: str) -> str:
    if username in _DEMO_JOB_TITLES:
        return _DEMO_JOB_TITLES[username]
    return "管理员" if role == "admin" else "团队成员"


def _initial(name: str) -> str:
    return "L" if "李" in name else ("Z" if "张" in name else (name[:1].upper() or "?"))


def list_my_teams(db: DatabasePool, user_id: int) -> list[dict[str, Any]]:
    """Enabled user groups the caller belongs to (readable by any signed-in member)."""
    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT g.user_group_id, g.name, g.description,
                   (SELECT COUNT(*) FROM user_group_member mm WHERE mm.user_group_id = g.user_group_id) AS member_count
            FROM user_group_member m
            JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
            WHERE m.user_id = ?
            ORDER BY g.name ASC
            """,
            (user_id,),
        ).fetchall()
    return [
        {
            "team_id": str(r["user_group_id"]),
            "name": str(r["name"]),
            "description": str(r["description"] or ""),
            "member_count": int(r["member_count"] or 0),
        }
        for r in rows
    ]


def same_team_user_ids(db: DatabasePool, user_id: int, team_id: str | None = None) -> set[int]:
    """Return user IDs sharing an enabled user_group with ``user_id``."""
    with db.connect() as conn:
        if team_id:
            member = conn.execute(
                """
                SELECT 1 FROM user_group_member m
                JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
                WHERE m.user_id = ? AND m.user_group_id = ?
                """,
                (user_id, team_id),
            ).fetchone()
            if member is None:
                raise OctopError(ErrorCode.FORBIDDEN, "无权访问该团队")
            rows = conn.execute(
                "SELECT user_id FROM user_group_member WHERE user_group_id = ?",
                (team_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT DISTINCT m2.user_id
                FROM user_group_member m1
                JOIN user_group g ON g.user_group_id = m1.user_group_id AND COALESCE(g.enabled, 1) = 1
                JOIN user_group_member m2 ON m2.user_group_id = m1.user_group_id
                WHERE m1.user_id = ?
                """,
                (user_id,),
            ).fetchall()
    team_ids = {
        int(r["user_id"] if isinstance(r, dict) or hasattr(r, "keys") else r[0]) for r in rows
    }
    team_ids.add(int(user_id))
    return team_ids


def _assert_team_member(db: DatabasePool, caller_user_id: int, team_id: str) -> set[int]:
    """Verify ``caller_user_id`` belongs to enabled ``team_id`` and return its members."""
    return same_team_user_ids(db, int(caller_user_id), team_id=team_id)


def _assert_group_team_access(db: DatabasePool, caller_user_id: int, g_row: Any) -> str | None:
    """Enforce exact team access when a task carries ``user_group_id`` (no multi-team bridge)."""
    row_keys = set(g_row.keys()) if hasattr(g_row, "keys") else set()
    g_team_id = str(g_row["user_group_id"] or "") if "user_group_id" in row_keys else ""
    if "control_scope" in row_keys and not task_scope_visible(caller_user_id, g_row):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    if g_team_id:
        _assert_team_member(db, caller_user_id, g_team_id)
        return g_team_id
    if int(g_row["user_id"]) not in same_team_user_ids(db, caller_user_id):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return None


def _team_scope(
    db: DatabasePool,
    caller_user_id: int,
    team_id: str | None,
    team_column: str,
    owner_column: str,
) -> tuple[str, list[Any]]:
    owners = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    placeholders = ",".join("?" for _ in owners)
    params: list[Any]
    if team_id:
        team_filter, params = f"{team_column} = ?", [team_id]
    else:
        team_filter = f"""
            {team_column} IN (
                SELECT m.user_group_id FROM user_group_member m JOIN user_group g
                  ON g.user_group_id = m.user_group_id AND g.enabled = 1 WHERE m.user_id = ?
            )
        """
        params = [caller_user_id]
    return (
        f"(({team_filter}) OR ({team_column} IS NULL AND {owner_column} IN ({placeholders})))",
        [*params, *owners],
    )


def list_demo_users(
    db: DatabasePool,
    *,
    caller_user_id: int | None = None,
    team_id: str | None = None,
) -> list[dict[str, Any]]:
    """List enabled-team members with their duties and outstanding work."""
    allowed = (
        same_team_user_ids(db, caller_user_id, team_id=team_id)
        if caller_user_id is not None
        else None
    )
    display_team = team_id or (
        _resolve_active_team_id(db, caller_user_id) if caller_user_id is not None else None
    )
    team_filter = "AND m.user_group_id = ?" if display_team else ""
    params: list[Any] = [display_team] if display_team else []
    scope = "1 = 1"
    scope_params: list[Any] = []
    if caller_user_id is not None:
        scope, scope_params = _team_scope(
            db, caller_user_id, team_id, "g.user_group_id", "g.user_id"
        )
    with db.connect() as conn:
        rows = conn.execute(
            f"""
            SELECT u.id, u.username, u.display_name, u.role, m.role_title, m.responsibility,
                   COALESCE(g.name, '独立用户') AS team_name
            FROM users u
            LEFT JOIN user_group_member m ON m.user_id = u.id {team_filter}
            LEFT JOIN user_group g ON g.user_group_id = m.user_group_id AND g.enabled = 1
            ORDER BY u.id, g.name, m.user_group_id
            """,
            tuple(params),
        ).fetchall()
        pending_rows = conn.execute(
            f"""
            WITH visible AS (
                SELECT g.* FROM bot_groups g
                WHERE g.group_kind = 'task' AND g.archived_at IS NULL AND {scope}
            ), pending AS (
                SELECT r.target_user_id AS user_id FROM task_human_requests r
                JOIN visible g ON g.group_id = r.group_id WHERE r.status = 'pending'
                UNION ALL
                SELECT c.user_id FROM task_collaborators c JOIN visible g ON g.group_id = c.group_id
                WHERE c.status <> 'confirmed' AND g.pipeline_stage = 'awaiting_human'
                UNION ALL
                SELECT g.approver_user_id FROM visible g
                WHERE g.pipeline_stage IN ('need_info', 'error', 'exec_stopped') OR (
                    g.pipeline_stage = 'awaiting_human' AND g.conflict_json IS NULL
                    AND NOT EXISTS (SELECT 1 FROM task_collaborators c WHERE c.group_id = g.group_id AND c.status <> 'confirmed')
                    AND NOT EXISTS (SELECT 1 FROM task_human_requests r WHERE r.group_id = g.group_id AND r.status = 'pending')
                )
            )
            SELECT user_id, COUNT(*) AS pending_count FROM pending GROUP BY user_id
            """,
            tuple(scope_params),
        ).fetchall()
    counts = {r["user_id"]: int(r["pending_count"]) for r in pending_rows}
    out: list[dict[str, Any]] = []
    seen: set[int] = set()
    for r in rows:
        uid = int(r["id"])
        if uid in seen or (allowed is not None and uid not in allowed):
            continue
        seen.add(uid)
        name = str(r["display_name"] or r["username"])
        username = str(r["username"])
        title = str(r["role_title"] or "").strip() or _job_title(username, str(r["role"] or ""))
        fallback = {
            "产品负责人": "确认业务规则与验收范围",
            "后端负责人": "确认接口、数据一致性与实现边界",
            "质量负责人": "核对测试覆盖与回归风险",
        }.get(title, "核对本人负责的范围与团队协作事项")
        out.append(
            {
                "id": uid,
                "username": username,
                "display_name": name,
                "job_title": title,
                "role_title": title,
                "responsibility": str(r["responsibility"] or "").strip() or fallback,
                "team_name": str(r["team_name"]),
                "initial": _initial(name),
                "avatar_class": _DEMO_AVATAR_CLASSES.get(username, "ava-ext"),
                "pending_count": counts.get(uid, 0),
            }
        )
    return out


def _is_private_agent_config(config_json: Any) -> bool:
    if not config_json:
        return False
    try:
        parsed = json.loads(str(config_json))
        ob = parsed.get("octop_bot") if isinstance(parsed, dict) else None
        return isinstance(ob, dict) and ob.get("private") is True
    except Exception:
        return False


def _load_preset_role_overrides(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
) -> dict[str, dict[str, str]]:
    resolved_team = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    return load_preset_role_overrides(db, team_id=resolved_team, owner_user_id=caller_user_id)


def update_preset_role(
    db: DatabasePool,
    *,
    caller_user_id: int,
    agent_id: str,
    name: str | None = None,
    description: str | None = None,
    system_prompt: str | None = None,
    default_model: str | None = None,
    team_id: str | None = None,
) -> dict[str, Any]:
    """Persist team-scoped instructions/metadata overrides for a built-in preset AI role."""
    resolved_team = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    return save_preset_role_override(
        db,
        caller_user_id=caller_user_id,
        agent_id=agent_id,
        resolved_team=resolved_team,
        name=name,
        description=description,
        system_prompt=system_prompt,
        default_model=default_model,
    )


def list_available_roles(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    exact_scope_owner_id: int | None = None,
) -> list[dict[str, Any]]:
    """Return all enabled custom AI roles eligible for task orchestration."""
    team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    preset_overrides = _load_preset_role_overrides(db, caller_user_id, team_id=team_id)
    scope_team = (
        (team_id or "").strip() or None
        if exact_scope_owner_id is not None
        else _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    )
    scope_owner = exact_scope_owner_id if exact_scope_owner_id is not None else caller_user_id
    role_engines = load_scope_role_engines(db, team_id=scope_team, owner_user_id=scope_owner)
    with db.connect() as conn:
        if team_id:
            group_ids = [team_id]
        else:
            ug_rows = conn.execute(
                """
                SELECT m.user_group_id
                FROM user_group_member m
                JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
                WHERE m.user_id = ?
                """,
                (caller_user_id,),
            ).fetchall()
            group_ids = [str(r["user_group_id"]) for r in ug_rows]

        granted_agent_ids: set[str] = set()
        if group_ids:
            g_ph = ",".join("?" for _ in group_ids)
            try:
                g_rows = conn.execute(
                    f"""
                    SELECT resource_id FROM resource_group_grant
                    WHERE resource_type IN ('expert', 'agent') AND user_group_id IN ({g_ph})
                    """,
                    tuple(group_ids),
                ).fetchall()
                granted_agent_ids = {str(r["resource_id"]) for r in g_rows}
            except Exception:
                granted_agent_ids = set()

        rows = conn.execute(
            """
            SELECT agent_id, user_id, name, description, system_prompt, default_model,
                   enabled, config_json, kind, is_shared, color, icon_name
            FROM agents
            WHERE COALESCE(enabled, 1) = 1
              AND COALESCE(kind, 'expert') <> 'team'
            ORDER BY id ASC
            """
        ).fetchall()

    preset_ids = {r["agent_id"] for r in DEFAULT_PIPELINE_ROLES}
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for r in rows:
        aid = str(r["agent_id"])
        if aid in seen or _is_private_agent_config(r["config_json"]):
            continue
        owner_uid = int(r["user_id"]) if r["user_id"] is not None else -1
        is_shared = bool(r["is_shared"])
        eligible = (
            owner_uid == caller_user_id
            or (is_shared and owner_uid in team_users)
            or aid in granted_agent_ids
            or (aid in preset_ids and owner_uid in team_users)
        )
        if not eligible:
            continue
        seen.add(aid)
        override = preset_overrides.get(aid) if aid in preset_ids else None
        out.append(
            {
                "agent_id": aid,
                "name": (override.get("name") if override else "") or str(r["name"] or aid),
                "description": (
                    override["description"]
                    if override and "description" in override
                    else str(r["description"] or "")
                ),
                "system_prompt": (
                    override["system_prompt"]
                    if override and "system_prompt" in override
                    else str(r["system_prompt"] or "")
                ),
                "default_model": (
                    override["default_model"]
                    if override and "default_model" in override
                    else str(r["default_model"] or "")
                ),
                "owner_user_id": owner_uid,
                "is_shared": is_shared,
                "is_preset": aid in preset_ids,
                "kind": str(r["kind"] or "expert"),
                "managed_runner": extract_managed_runner(r["kind"], r["config_json"]),
                "team_engine": (role_engines.get(aid) or RoleEngineSpec()).to_dict(),
                "color": str(r["color"] or ""),
                "icon_name": str(r["icon_name"] or ""),
            }
        )
    for preset in DEFAULT_PIPELINE_ROLES:
        aid = str(preset["agent_id"])
        if aid not in seen:
            override = preset_overrides.get(aid) or {}
            out.append(
                {
                    "agent_id": aid,
                    "name": override.get("name") or preset["name"],
                    "description": (
                        override["description"]
                        if "description" in override
                        else PRESET_ROLE_DEFAULT_DESCS.get(aid, "智能组织内置预设角色")
                    ),
                    "system_prompt": override.get("system_prompt", ""),
                    "default_model": override.get("default_model", ""),
                    "owner_user_id": caller_user_id,
                    "is_shared": True,
                    "is_preset": True,
                    "kind": "preset",
                    "managed_runner": "",
                    "team_engine": (role_engines.get(aid) or RoleEngineSpec()).to_dict(),
                    "color": "",
                    "icon_name": "",
                }
            )
    return out


def update_role_engine(
    db: DatabasePool,
    *,
    caller_user_id: int,
    agent_id: str,
    engine: dict[str, Any],
    team_id: str | None = None,
) -> dict[str, Any]:
    """Update team-scoped (or personal-scoped) default execution engine for an eligible AI role."""
    cleaned_id = agent_id.strip()
    resolved_team = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    roles = list_available_roles(db, caller_user_id, team_id=resolved_team)
    matched = next((r for r in roles if r["agent_id"] == cleaned_id), None)
    if matched is None:
        raise OctopError(ErrorCode.TEAM_MEMBER_INVALID, "该角色不在当前团队可用范围内")
    spec = normalize_role_engine_spec(engine, strict=True)
    save_scope_role_engine(
        db,
        agent_id=cleaned_id,
        spec=spec,
        team_id=resolved_team,
        owner_user_id=caller_user_id,
    )
    updated = dict(matched)
    updated["team_engine"] = spec.to_dict()
    return updated


def _refresh_pipeline_roles(
    db: DatabasePool,
    caller_user_id: int,
    stored_roles: list[dict[str, Any]],
    *,
    team_id: str | None = None,
    exact_scope_owner_id: int | None = None,
) -> list[dict[str, Any]]:
    """Refresh stored task role snapshots with latest team instructions and engine defaults."""
    try:
        available = {
            r["agent_id"]: r
            for r in list_available_roles(
                db, caller_user_id, team_id=team_id, exact_scope_owner_id=exact_scope_owner_id
            )
        }
    except OctopError:
        return stored_roles
    refreshed: list[dict[str, Any]] = []
    for role in stored_roles:
        live = available.get(str(role.get("agent_id") or ""))
        if live is None:
            refreshed.append(dict(role))
            continue
        merged = {
            **role,
            "name": str(live.get("name") or role.get("name") or role.get("agent_id")),
            "system_prompt": str(live.get("system_prompt") or ""),
            "default_model": str(live.get("default_model") or ""),
            "kind": str(live.get("kind") or role.get("kind") or "expert"),
            "managed_runner": str(live.get("managed_runner") or ""),
        }
        te = normalize_role_engine_spec(live.get("team_engine"), strict=False)
        if te.is_inherit():
            merged.pop("team_engine", None)
        else:
            merged["team_engine"] = te.to_dict()
        refreshed.append(merged)
    return refreshed


def _parse_pipeline_roles(group_row: Any) -> list[dict[str, Any]]:
    row_keys = set(group_row.keys()) if hasattr(group_row, "keys") else set()
    raw = group_row["pipeline_roles_json"] if "pipeline_roles_json" in row_keys else None
    if raw:
        with contextlib.suppress(Exception):
            parsed = json.loads(str(raw))
            if isinstance(parsed, list) and parsed:
                return [
                    normalize_stored_role_entry(item, idx)
                    for idx, item in enumerate(parsed)
                    if isinstance(item, dict) and item.get("agent_id")
                ]
    return [dict(r) for r in DEFAULT_PIPELINE_ROLES]


def _resolve_pipeline_roles(
    db: DatabasePool,
    caller_user_id: int,
    member_agent_ids: list[str] | None,
    *,
    team_id: str | None = None,
) -> list[dict[str, Any]]:
    available = {
        r["agent_id"]: r for r in list_available_roles(db, caller_user_id, team_id=team_id)
    }
    if not member_agent_ids:
        return [
            normalize_stored_role_entry(
                {
                    **(available.get(preset["agent_id"]) or preset),
                    "agent_id": preset["agent_id"],
                    "role_slot": preset["role_slot"],
                    "order": idx + 1,
                },
                idx,
            )
            for idx, preset in enumerate(DEFAULT_PIPELINE_ROLES)
        ]
    deduped = list(dict.fromkeys(aid.strip() for aid in member_agent_ids if aid and aid.strip()))
    if not deduped:
        return _resolve_pipeline_roles(db, caller_user_id, None, team_id=team_id)
    resolved: list[dict[str, Any]] = []
    for idx, aid in enumerate(deduped):
        info = available.get(aid)
        if info is None:
            raise OctopError(
                ErrorCode.TEAM_MEMBER_INVALID,
                f"角色 {aid} 不可用于该任务（不存在、已禁用、私密或无团队权限）",
            )
        slot = (
            "executor"
            if len(deduped) == 1
            else (
                "planner"
                if idx == 0
                else ("checker" if len(deduped) >= 3 and idx == len(deduped) - 1 else "executor")
            )
        )
        resolved.append(
            normalize_stored_role_entry({**info, "role_slot": slot, "order": idx + 1}, idx)
        )
    return resolved


assert_group_team_access = _assert_group_team_access
parse_pipeline_roles = _parse_pipeline_roles
refresh_pipeline_roles = _refresh_pipeline_roles
resolve_pipeline_roles = _resolve_pipeline_roles


def _resolve_active_team_id(
    db: DatabasePool, caller_user_id: int, team_id: str | None = None
) -> str | None:
    if team_id:
        same_team_user_ids(db, caller_user_id, team_id=team_id)
        return team_id
    teams = list_my_teams(db, caller_user_id)
    return teams[0]["team_id"] if teams else None


def task_scope_visible(user_id: int, row: Any) -> bool:
    # Call only after, or in conjunction with, the enabled-team query.
    scope = row["control_scope"]
    if not scope:
        return True
    if user_id == row["creator_user_id"]:
        return True
    if not row["user_group_id"]:
        return False
    return scope == "workspace" or (scope == "task" and row["approver_user_id"] == user_id)


resolve_active_team_id = _resolve_active_team_id
