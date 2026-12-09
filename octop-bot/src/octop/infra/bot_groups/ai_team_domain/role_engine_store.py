"""Leaf KV store and schema normalization for per-role and per-task AI Team execution engines.

Must depend only on ``common.py`` within ``ai_team_domain`` so ``isolation.py`` and
``pipeline_launch.py`` can both import it one-way without forming cycles.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Literal

from octop.infra.agents.settings.execution_engine import is_supported_external_agent
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo

from .common import DEFAULT_PIPELINE_ROLES, AiTeamInputError

RoleEngineMode = Literal["inherit", "external", "model"]
ROLE_ENGINE_MODES: tuple[RoleEngineMode, ...] = ("inherit", "external", "model")
ROLE_ENGINE_KEY_PREFIX = "ai_team:role_engine"

PRESET_ROLE_MAP: dict[str, dict[str, Any]] = {str(r["agent_id"]): r for r in DEFAULT_PIPELINE_ROLES}
PRESET_ROLE_DEFAULT_DESCS: dict[str, str] = {
    "ai-planner": "梳理任务目标、拆解交付大纲并识别需同事确认的问题",
    "ai-executor": "按规划与团队要求起草完整交付物正文",
    "ai-checker": "对照团队要求与验收标准核对遗漏和风险",
}


def preset_roles_setting_key(*, team_id: str | None, owner_user_id: int) -> str:
    clean_team = (team_id or "").strip()
    return (
        f"ai_team:preset_roles:{clean_team}"
        if clean_team
        else f"ai_team:preset_roles:user:{int(owner_user_id)}"
    )


def load_preset_role_overrides(
    db: DatabasePool, *, team_id: str | None, owner_user_id: int
) -> dict[str, dict[str, str]]:
    raw = SettingsRepo(db).get(
        preset_roles_setting_key(team_id=team_id, owner_user_id=owner_user_id)
    )
    if not raw:
        return {}
    try:
        parsed = json.loads(str(raw))
    except Exception:
        return {}
    if not isinstance(parsed, dict):
        return {}
    out: dict[str, dict[str, str]] = {}
    for aid, item in parsed.items():
        if aid not in PRESET_ROLE_MAP or not isinstance(item, dict):
            continue
        out[str(aid)] = {
            "name": str(item.get("name") or "").strip(),
            "description": str(item.get("description") or "").strip(),
            "system_prompt": str(item.get("system_prompt") or ""),
            "default_model": str(item.get("default_model") or "").strip(),
        }
    return out


def save_preset_role_override(
    db: DatabasePool,
    *,
    caller_user_id: int,
    agent_id: str,
    resolved_team: str | None,
    name: str | None = None,
    description: str | None = None,
    system_prompt: str | None = None,
    default_model: str | None = None,
) -> dict[str, Any]:
    cleaned_id = agent_id.strip()
    preset = PRESET_ROLE_MAP.get(cleaned_id)
    if preset is None:
        raise AiTeamInputError("仅内置默认 AI 成员支持在此更新团队分工说明")
    key = preset_roles_setting_key(team_id=resolved_team, owner_user_id=caller_user_id)
    overrides = load_preset_role_overrides(db, team_id=resolved_team, owner_user_id=caller_user_id)
    current = dict(overrides.get(cleaned_id) or {})
    if name is not None:
        current["name"] = name.strip() or str(preset["name"])
    elif not current.get("name"):
        current["name"] = str(preset["name"])
    if description is not None:
        current["description"] = description.strip()
    if system_prompt is not None:
        current["system_prompt"] = system_prompt
    if default_model is not None:
        current["default_model"] = default_model.strip()
    overrides[cleaned_id] = {
        "name": str(current.get("name") or preset["name"]),
        "description": str(
            current.get("description")
            if "description" in current
            else PRESET_ROLE_DEFAULT_DESCS.get(cleaned_id, "智能组织内置预设角色")
        ),
        "system_prompt": str(current.get("system_prompt") or ""),
        "default_model": str(current.get("default_model") or ""),
    }
    SettingsRepo(db).set(key, json.dumps(overrides, ensure_ascii=False))
    entry = overrides[cleaned_id]
    return {
        "agent_id": cleaned_id,
        "name": entry["name"],
        "description": entry["description"],
        "system_prompt": entry["system_prompt"],
        "default_model": entry["default_model"],
        "owner_user_id": caller_user_id,
        "is_shared": True,
        "is_preset": True,
        "kind": "preset",
        "managed_runner": "",
        "color": "",
        "icon_name": "",
    }


@dataclass(frozen=True)
class RoleEngineSpec:
    """Normalized execution-engine preference for one AI role (team default or task override)."""

    mode: RoleEngineMode = "inherit"
    runner: str = ""
    model: str = ""
    thought_level: str = ""

    def is_inherit(self) -> bool:
        return self.mode == "inherit"

    def to_dict(self) -> dict[str, str]:
        if self.mode == "external":
            return {
                "mode": "external",
                "runner": self.runner,
                "model": self.model,
                "thought_level": self.thought_level,
            }
        if self.mode == "model":
            return {
                "mode": "model",
                "runner": "",
                "model": self.model,
                "thought_level": "",
            }
        return {
            "mode": "inherit",
            "runner": "",
            "model": "",
            "thought_level": "",
        }


def normalize_role_engine_spec(raw: Any, *, strict: bool = False) -> RoleEngineSpec:
    """Parse and validate a raw role engine dict into a canonical :class:`RoleEngineSpec`."""
    if raw is None:
        return RoleEngineSpec()
    if isinstance(raw, RoleEngineSpec):
        return raw
    if not isinstance(raw, dict):
        if strict:
            raise AiTeamInputError("无效的角色执行引擎配置")
        return RoleEngineSpec()
    if not raw:
        return RoleEngineSpec()

    raw_mode = str(raw.get("mode") or "inherit").strip().lower()
    if raw_mode not in ROLE_ENGINE_MODES:
        if strict:
            raise AiTeamInputError(f"不支持的角色执行引擎模式：{raw_mode}")
        return RoleEngineSpec()
    if raw_mode == "inherit":
        return RoleEngineSpec()
    if raw_mode == "external":
        runner = str(raw.get("runner") or "").strip().lower()
        if not is_supported_external_agent(runner):
            if strict:
                raise AiTeamInputError("外部智能体仅支持 Antigravity 或 Codex")
            return RoleEngineSpec()
        model = str(raw.get("model") or "").strip()[:200]
        thought_level = str(raw.get("thought_level") or "").strip()[:60]
        return RoleEngineSpec(
            mode="external",
            runner=runner,
            model=model,
            thought_level=thought_level,
        )
    model = str(raw.get("model") or "").strip()[:200]
    return RoleEngineSpec(mode="model", model=model)


def parse_role_engines_map(
    raw: Any,
    *,
    allowed_agent_ids: set[str] | None = None,
    strict: bool = True,
) -> dict[str, RoleEngineSpec]:
    """Validate an incoming ``{agent_id: RoleEngineInput}`` mapping for task create/update."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        if strict:
            raise AiTeamInputError("角色引擎覆盖格式无效")
        return {}
    out: dict[str, RoleEngineSpec] = {}
    for raw_aid, item in raw.items():
        aid = str(raw_aid or "").strip()
        if not aid:
            continue
        if allowed_agent_ids is not None and aid not in allowed_agent_ids:
            if strict:
                raise AiTeamInputError(f"角色 {aid} 未在当前任务参与名单中，无法单独设置执行引擎")
            continue
        payload = item.model_dump() if hasattr(item, "model_dump") else item
        out[aid] = normalize_role_engine_spec(payload, strict=strict)
    return out


def extract_managed_runner(kind: Any, config_json: Any) -> str:
    """Return ``'antigravity'`` or ``'codex'`` when an agent row is a supported managed assistant."""
    if str(kind or "").strip().lower() != "managed" and not config_json:
        return ""
    parsed: Any = config_json
    if isinstance(config_json, str) and config_json.strip():
        try:
            parsed = json.loads(config_json)
        except ValueError:
            return ""
    if not isinstance(parsed, dict):
        return ""
    runner = str(parsed.get("managed_runner") or "").strip().lower()
    return runner if is_supported_external_agent(runner) else ""


def role_engine_scope_prefix(*, team_id: str | None, owner_user_id: int) -> str:
    """Build exact settings prefix bound to ``team_id`` or fallback task ``owner_user_id``."""
    clean_team = (team_id or "").strip()
    if clean_team:
        return f"{ROLE_ENGINE_KEY_PREFIX}:team:{clean_team}:"
    return f"{ROLE_ENGINE_KEY_PREFIX}:user:{int(owner_user_id)}:"


def role_engine_setting_key(*, agent_id: str, team_id: str | None, owner_user_id: int) -> str:
    clean_aid = agent_id.strip()
    if not clean_aid or ":" in clean_aid:
        raise AiTeamInputError("无效的角色编号")
    return f"{role_engine_scope_prefix(team_id=team_id, owner_user_id=owner_user_id)}{clean_aid}"


def load_scope_role_engines(
    db: DatabasePool,
    *,
    team_id: str | None,
    owner_user_id: int,
    allowed_agent_ids: set[str] | None = None,
) -> dict[str, RoleEngineSpec]:
    """Load all non-inherit team/owner role engine specs with case-exact prefix filtering."""
    prefix = role_engine_scope_prefix(team_id=team_id, owner_user_id=owner_user_id)
    raw_entries = SettingsRepo(db).with_prefix(prefix)
    out: dict[str, RoleEngineSpec] = {}
    for key, raw_val in raw_entries.items():
        if not key.startswith(prefix):
            continue
        aid = key[len(prefix) :]
        if not aid or ":" in aid:
            continue
        if allowed_agent_ids is not None and aid not in allowed_agent_ids:
            continue
        try:
            parsed = json.loads(str(raw_val))
        except ValueError:
            continue
        spec = normalize_role_engine_spec(parsed, strict=False)
        if not spec.is_inherit():
            out[aid] = spec
    return out


def get_scope_role_engine(
    db: DatabasePool,
    *,
    agent_id: str,
    team_id: str | None,
    owner_user_id: int,
) -> RoleEngineSpec:
    """Read a single role's configured engine spec in the given team/owner scope."""
    key = role_engine_setting_key(agent_id=agent_id, team_id=team_id, owner_user_id=owner_user_id)
    raw_val = SettingsRepo(db).get(key)
    if not raw_val:
        return RoleEngineSpec()
    try:
        parsed = json.loads(str(raw_val))
    except ValueError:
        return RoleEngineSpec()
    return normalize_role_engine_spec(parsed, strict=False)


def save_scope_role_engine(
    db: DatabasePool,
    *,
    agent_id: str,
    spec: RoleEngineSpec,
    team_id: str | None,
    owner_user_id: int,
) -> RoleEngineSpec:
    """Persist (or delete when ``inherit``) a single role's engine spec with CAS retries."""
    key = role_engine_setting_key(agent_id=agent_id, team_id=team_id, owner_user_id=owner_user_id)
    repo = SettingsRepo(db)
    if spec.is_inherit():
        repo.delete(key)
        return spec
    payload = json.dumps(spec.to_dict(), ensure_ascii=False)
    for _ in range(3):
        current = repo.get(key)
        if current is None:
            repo.set(key, payload)
            return spec
        if current == payload or repo.replace_if_current(key, current, payload):
            return spec
    repo.set(key, payload)
    return spec


def apply_task_engine_overrides(
    roles: list[dict[str, Any]],
    overrides: dict[str, RoleEngineSpec] | None,
) -> list[dict[str, Any]]:
    """Attach or clear per-task ``task_engine`` dicts onto resolved role snapshots."""
    if not overrides:
        return roles
    out: list[dict[str, Any]] = []
    for role in roles:
        item = dict(role)
        aid = str(item.get("agent_id") or "")
        if aid in overrides:
            spec = overrides[aid]
            if spec.is_inherit():
                item.pop("task_engine", None)
            else:
                item["task_engine"] = spec.to_dict()
        out.append(item)
    return out


def normalize_stored_role_entry(item: dict[str, Any], idx: int) -> dict[str, Any]:
    """Normalize one ``bot_groups.pipeline_roles_json`` entry while preserving engine fields."""
    entry: dict[str, Any] = {
        "agent_id": str(item.get("agent_id") or ""),
        "name": str(item.get("name") or item.get("agent_id") or "工作 AI"),
        "role_slot": str(item.get("role_slot") or f"role-{idx + 1}"),
        "order": int(item.get("order") or (idx + 1)),
        "system_prompt": str(item.get("system_prompt") or ""),
        "default_model": str(item.get("default_model") or ""),
    }
    if item.get("kind"):
        entry["kind"] = str(item["kind"])
    if item.get("managed_runner"):
        entry["managed_runner"] = str(item["managed_runner"])
    if isinstance(item.get("team_engine"), dict):
        te = normalize_role_engine_spec(item["team_engine"], strict=False)
        if not te.is_inherit():
            entry["team_engine"] = te.to_dict()
    if isinstance(item.get("task_engine"), dict):
        ke = normalize_role_engine_spec(item["task_engine"], strict=False)
        if not ke.is_inherit():
            entry["task_engine"] = ke.to_dict()
    return entry


__all__ = [
    "PRESET_ROLE_DEFAULT_DESCS",
    "PRESET_ROLE_MAP",
    "ROLE_ENGINE_KEY_PREFIX",
    "ROLE_ENGINE_MODES",
    "RoleEngineMode",
    "RoleEngineSpec",
    "apply_task_engine_overrides",
    "extract_managed_runner",
    "get_scope_role_engine",
    "load_preset_role_overrides",
    "load_scope_role_engines",
    "normalize_role_engine_spec",
    "normalize_stored_role_entry",
    "parse_role_engines_map",
    "preset_roles_setting_key",
    "role_engine_scope_prefix",
    "role_engine_setting_key",
    "save_preset_role_override",
    "save_scope_role_engine",
]
