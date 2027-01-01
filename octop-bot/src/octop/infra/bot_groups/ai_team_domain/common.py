"""Shared constants, domain error type, and pure leaf helpers for the AI Team domain.

Must NOT import any sibling ``ai_team_domain.*`` submodule so the internal
domain graph stays strictly acyclic.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime
from typing import Any

from octop.config import resolve_server_zoneinfo
from octop.infra.crypto.fernet import PURPOSE_SETTINGS, open_text, seal_text
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.users import UserRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.locale import Locale
from octop.infra.utils.paths import PathLayout
from octop.infra.utils.ulid import new_ulid

LLM_CONFIG_KEY = "ai_team:llm_config"

# Built-in default 3-role preset; custom 1~N role pipelines are stored per task
# in ``bot_groups.pipeline_roles_json`` using the same shape.
DEFAULT_PIPELINE_ROLES: list[dict[str, Any]] = [
    {"agent_id": "ai-planner", "name": "规划 AI", "role_slot": "planner", "order": 1},
    {"agent_id": "ai-executor", "name": "执行 AI", "role_slot": "executor", "order": 2},
    {"agent_id": "ai-checker", "name": "检查 AI", "role_slot": "checker", "order": 3},
]


class AiTeamInputError(OctopError, ValueError):
    """Canonical HTTP 400 validation error for Intelligent Organization operations.

    Subclasses both :class:`OctopError` (so FastAPI's global error handler maps it
    directly to a 400 JSON envelope without per-route boilerplate) and
    :class:`ValueError` (preserving Python-caller compatibility).
    """

    def __init__(self, message: str) -> None:
        super().__init__(ErrorCode.SLASH_BAD_ARGS, message, status=400)

    def localized_message(self, locale: str | Locale, **kwargs: object) -> str:
        return self.message


def demo_mode_enabled() -> bool:
    """True only when ``OCTOP_DEMO_MODE`` is explicitly enabled."""
    return os.environ.get("OCTOP_DEMO_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


def _now() -> int:
    return int(time.time())


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def server_zoneinfo() -> Any:
    return resolve_server_zoneinfo(PathLayout.from_env().config)


def _hhmm(ts: int | None = None, *, tz: Any | None = None) -> str:
    zone = tz if tz is not None else server_zoneinfo()
    return datetime.fromtimestamp(ts if ts is not None else _now(), tz=zone).strftime("%H:%M")


def _clean_title(text: str, fallback: str = "新任务") -> str:
    cleaned = re.sub(r"^[\s#>*\-\d.、]+", "", text.strip())
    cleaned = re.sub(r"^(?:请帮我|请|帮我)(?:撰写|编写|生成|整理)?\s*", "", cleaned)
    return (re.split(r"[\n。！？；]", cleaned, maxsplit=1)[0].strip() or fallback)[:22]


def _json_object(value: str | None) -> dict[str, Any]:
    try:
        parsed = json.loads(value or "null")
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _person_name(conn: Any, user_id: int) -> str:
    row = conn.execute(
        "SELECT display_name, username FROM users WHERE id = ?",
        (user_id,),
    ).fetchone()
    return str(row["display_name"] or row["username"]) if row else f"成员-{user_id}"


def batch_person_names(conn: Any, user_ids: set[int]) -> dict[int, str]:
    if not user_ids:
        return {}
    placeholders = ",".join("?" for _ in user_ids)
    rows = conn.execute(
        f"SELECT id, display_name, username FROM users WHERE id IN ({placeholders})",
        tuple(sorted(user_ids)),
    ).fetchall()
    return {int(r["id"]): str(r["display_name"] or r["username"]) for r in rows}


def _user_display_name(db: DatabasePool, user_id: int) -> str:
    with db.connect() as conn:
        return _person_name(conn, user_id)


def seal_setting_secret(db: DatabasePool, plain: str, *, strict: bool = False) -> str:
    cleaned = plain.strip()
    if not cleaned:
        return ""
    try:
        sealed = seal_text(SecretRepo(db), PURPOSE_SETTINGS, cleaned)
    except Exception as exc:
        if strict:
            raise AiTeamInputError("凭据加密存储失败，请检查服务端密钥配置") from exc
        return cleaned
    if strict and (not sealed or sealed == cleaned):
        raise AiTeamInputError("凭据加密存储失败，请检查服务端密钥配置")
    return sealed or ""


def open_setting_secret(db: DatabasePool, stored: str) -> str:
    cleaned = (stored or "").strip()
    if not cleaned:
        return ""
    try:
        return str(open_text(SecretRepo(db), PURPOSE_SETTINGS, cleaned) or "")
    except Exception:
        return cleaned


def task_scope_visible(user_id: int, row: Any) -> bool:
    # Call only after, or in conjunction with, the enabled-team query.
    scope = row["control_scope"]
    if not scope:
        return True
    if user_id == row["creator_user_id"]:
        return True
    if not row["user_group_id"]:
        return False
    return bool(scope == "workspace" or (scope == "task" and row["approver_user_id"] == user_id))


def task_module_user_ids(conn: Any, user_ids: set[int]) -> set[int]:
    """Resolve current task access in one query, including the admin bypass."""
    if not user_ids:
        return set()
    placeholders = ",".join("?" for _ in user_ids)
    rows = conn.execute(
        f"SELECT * FROM users WHERE disabled=0 AND id IN ({placeholders})", tuple(user_ids)
    ).fetchall()
    return {
        u.id
        for u in map(UserRow.from_row, rows)
        if user_has_permission(
            User(u.id, u.username, u.role, u.display_name, permissions=u.permissions), "octop_bot"
        )
    }


def task_module_allowed(conn: Any, user_id: int) -> bool:
    return user_id in task_module_user_ids(conn, {user_id})


def controlled_task_visible(conn: Any, user_id: int, row: Any) -> bool:
    if not task_scope_visible(user_id, row) or not task_module_allowed(conn, user_id):
        return False
    return (
        not row["user_group_id"]
        or conn.execute(
            """SELECT 1 FROM user_group_member m JOIN user_group t ON m.user_group_id=t.user_group_id
           WHERE t.enabled=1 AND m.user_id=? AND t.user_group_id=?""",
            (user_id, row["user_group_id"]),
        ).fetchone()
        is not None
    )


def assert_legacy_task(conn: Any, row: Any, caller_user_id: int | None = None) -> None:
    if row is None or (
        row["control_scope"]
        and caller_user_id is not None
        and not controlled_task_visible(conn, caller_user_id, row)
    ):
        raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
    if row["control_scope"]:
        raise OctopError(
            ErrorCode.THREAD_TURN_ACTIVE,
            "Controlled task",
            status=409,
            details={"reason": "controlled_task"},
        )


def _task_row(
    conn: Any,
    db: DatabasePool,
    group_id: str,
    caller_user_id: int | None = None,
    *,
    lock: bool = False,
) -> Any:
    suffix = " FOR UPDATE" if lock and db.dialect in ("postgres", "postgresql") else ""
    row = conn.execute(
        "SELECT * FROM bot_groups WHERE group_id = ? AND group_kind = 'task'" + suffix,
        (group_id,),
    ).fetchone()
    # Legacy preflights and read-only questions can dispatch engines before taking a write lock.
    assert_legacy_task(conn, row, caller_user_id)
    return row


def _insert_group_message(
    conn: Any,
    group_id: str,
    *,
    role: str,
    agent_id: str | None,
    slot: str,
    text: str,
    request_id: str | None = None,
    created_at: int | None = None,
) -> None:
    request_id = request_id or f"turn-{new_ulid().lower()}"
    conn.execute(
        "INSERT INTO bot_group_turns(group_id, request_id, input_json, lease_until, finished) "
        "VALUES (?, ?, '[]', 0, 1) ON CONFLICT(group_id, request_id) DO NOTHING",
        (group_id, request_id),
    )
    conn.execute(
        "INSERT INTO bot_group_messages(message_id, group_id, request_id, slot, role, agent_id, text, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(group_id, request_id, slot) DO NOTHING",
        (new_ulid(), group_id, request_id, slot, role, agent_id, text, created_at or _now()),
    )
