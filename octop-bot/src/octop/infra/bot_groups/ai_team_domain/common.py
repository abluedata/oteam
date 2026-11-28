"""Shared constants and pure helper utilities for the Intelligent Organization domain."""

from __future__ import annotations

import hashlib
import json
import time
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

LLM_CONFIG_KEY = "ai_team:llm_config"

# Built-in default 3-role preset; custom 1~N role pipelines are stored per task
# in ``bot_groups.pipeline_roles_json`` using the same shape.
DEFAULT_PIPELINE_ROLES: list[dict[str, Any]] = [
    {"agent_id": "ai-planner", "name": "规划 AI", "role_slot": "planner", "order": 1},
    {"agent_id": "ai-executor", "name": "执行 AI", "role_slot": "executor", "order": 2},
    {"agent_id": "ai-checker", "name": "检查 AI", "role_slot": "checker", "order": 3},
]


def _now() -> int:
    return int(time.time())


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _hhmm(ts: int | None = None) -> str:
    return time.strftime("%H:%M", time.localtime(ts or _now()))


def _json_object(value: str | None) -> dict[str, Any]:
    try:
        parsed = json.loads(value or "null")
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _task_row(conn: Any, db: DatabasePool, group_id: str, *, lock: bool = False) -> Any:
    suffix = " FOR UPDATE" if lock and db.dialect in ("postgres", "postgresql") else ""
    row = conn.execute(
        "SELECT * FROM bot_groups WHERE group_id = ? AND group_kind = 'task'" + suffix,
        (group_id,),
    ).fetchone()
    if row is None:
        raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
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


def _append_group_msg(
    db: DatabasePool,
    *,
    group_id: str,
    role: str,
    agent_id: str | None,
    slot: str,
    text: str,
    request_id: str | None = None,
    created_at: int | None = None,
) -> None:
    from .events import task_event_hub

    with db.transaction() as conn:
        _insert_group_message(
            conn,
            group_id,
            role=role,
            agent_id=agent_id,
            slot=slot,
            text=text,
            request_id=request_id,
            created_at=created_at,
        )
    task_event_hub.publish(group_id, "message_appended", {"slot": slot, "agent_id": agent_id})
