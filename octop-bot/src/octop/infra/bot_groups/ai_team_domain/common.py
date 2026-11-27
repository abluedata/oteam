"""Shared constants and pure helper utilities for the Intelligent Organization domain."""

from __future__ import annotations

import hashlib
import time
from typing import Any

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
