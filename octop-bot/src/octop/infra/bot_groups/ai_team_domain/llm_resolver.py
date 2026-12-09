"""Pure chat API provider/model endpoint resolution for AI Team (free of external-engine pollution)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from octop.infra.crypto.sealed_repos import SealedProviderRepo
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.providers import ProviderRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.settings import SettingsRepo

from .common import LLM_CONFIG_KEY, AiTeamInputError, open_setting_secret

UNCONFIGURED_LLM_MESSAGE = "尚未连接可用模型，请先连接模型后再试"
LEGACY_LLM_PROVIDER = "__legacy_llm_config__"


@dataclass(frozen=True)
class ResolvedApiEndpoint:
    """Strictly validated chat API endpoint locked to a specific provider and model."""

    provider_name: str
    base_url: str
    api_key: str
    model_name: str


def read_raw_legacy_llm_config(db: DatabasePool) -> dict[str, Any]:
    """Read raw ``ai_team:llm_config`` JSON without external-agent display overrides."""
    raw_value = SettingsRepo(db).get(LLM_CONFIG_KEY)
    cfg: dict[str, Any] = {
        "provider_name": "DeepSeek / OpenAI 兼容",
        "base_url": "https://api.deepseek.com/v1",
        "api_key": "",
        "model": "deepseek-chat",
        "enabled": False,
    }
    if raw_value:
        try:
            loaded = json.loads(str(raw_value))
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except Exception:
            pass
    raw_stored = str(cfg.get("api_key") or "").strip()
    plain_key = open_setting_secret(db, raw_stored) if raw_stored else ""
    has_key = bool(plain_key.strip())
    cfg["api_key"] = plain_key
    cfg["has_api_key"] = has_key
    cfg["enabled"] = bool(cfg.get("enabled", False)) and has_key
    return cfg


def _load_decrypted_providers(db: DatabasePool) -> list[dict[str, Any]]:
    """Load enabled providers with Fernet-decrypted API keys via SealedProviderRepo."""
    try:
        sealed = SealedProviderRepo(ProviderRepo(db), SecretRepo(db))
        return [
            {
                "name": str(r.name or ""),
                "base_url": str(r.base_url or ""),
                "api_key": str(r.api_key or ""),
                "models_json": r.models_json,
                "extra_json": r.extra_json,
            }
            for r in sealed.list_all()
            if getattr(r, "enabled", 1)
        ]
    except Exception:
        try:
            with db.connect() as conn:
                raw_rows = conn.execute(
                    "SELECT name, base_url, api_key, models_json, extra_json "
                    "FROM providers WHERE COALESCE(enabled, 1) = 1"
                ).fetchall()
            return [
                {
                    "name": str(r["name"] or ""),
                    "base_url": str(r["base_url"] or ""),
                    "api_key": str(r["api_key"] or ""),
                    "models_json": r["models_json"],
                    "extra_json": r["extra_json"],
                }
                for r in raw_rows
            ]
        except Exception:
            return []


def _is_chat_provider(extra_json: Any) -> bool:
    if not extra_json:
        return True
    try:
        parsed = json.loads(str(extra_json)) if isinstance(extra_json, str) else extra_json
        if isinstance(parsed, dict):
            purpose = str(parsed.get("purpose") or "").strip().lower()
            if purpose and purpose != "chat":
                return False
    except Exception:
        pass
    return True


def _provider_models(raw: Any, *, enabled_only: bool = True) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(str(raw))
        if isinstance(parsed, list):
            out: list[str] = []
            for item in parsed:
                if isinstance(item, str) and item.strip():
                    out.append(item.strip())
                elif isinstance(item, dict) and item.get("id"):
                    if enabled_only and item.get("enabled") is False:
                        continue
                    out.append(str(item["id"]).strip())
            return out
    except Exception:
        pass
    return []


def _read_global_model_ref(db: DatabasePool) -> str:
    """Deterministically prefer ``active_model`` over ``default_model``."""
    try:
        with db.connect() as conn:
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key IN ('active_model', 'default_model')"
            ).fetchall()
        by_key = {str(r["key"]): str(r["value"] or "").strip() for r in rows}
        return by_key.get("active_model") or by_key.get("default_model") or ""
    except Exception:
        return ""


def _legacy_endpoint(db: DatabasePool) -> ResolvedApiEndpoint | None:
    raw = read_raw_legacy_llm_config(db)
    if raw.get("enabled") and all(
        str(raw.get(k) or "").strip() for k in ("base_url", "api_key", "model")
    ):
        return ResolvedApiEndpoint(
            provider_name=LEGACY_LLM_PROVIDER,
            base_url=str(raw["base_url"]).strip(),
            api_key=str(raw["api_key"]).strip(),
            model_name=str(raw["model"]).strip(),
        )
    return None


def _match_chat_provider_ref(
    chat_providers: list[dict[str, Any]], ref: str
) -> ResolvedApiEndpoint | None:
    cleaned = ref.strip()
    if not cleaned:
        return None
    prov_hint, sep, model_name = cleaned.partition("/")
    for p in chat_providers:
        pname = str(p["name"] or "")
        enabled_models = _provider_models(p["models_json"], enabled_only=True)
        if sep:
            if pname == prov_hint and model_name and model_name in enabled_models:
                return ResolvedApiEndpoint(pname, p["base_url"], p["api_key"], model_name)
        elif cleaned in enabled_models:
            return ResolvedApiEndpoint(pname, p["base_url"], p["api_key"], cleaned)
    return None


def resolve_strict_api_model(
    db: DatabasePool,
    *,
    preferred_model: str | None = None,
    pinned_provider: str | None = None,
    explicit_model: bool = False,
) -> ResolvedApiEndpoint:
    """Strictly resolve and validate a built-in chat API endpoint without external-engine pollution."""
    chat_providers = [
        {
            **p,
            "base_url": str(p["base_url"] or "").strip(),
            "api_key": str(p["api_key"] or "").strip(),
        }
        for p in _load_decrypted_providers(db)
        if _is_chat_provider(p.get("extra_json"))
        and str(p["base_url"] or "").strip()
        and str(p["api_key"] or "").strip()
    ]
    clean_pref = (preferred_model or "").strip()
    clean_pin = (pinned_provider or "").strip()

    if clean_pin:
        if clean_pin == LEGACY_LLM_PROVIDER:
            leg = _legacy_endpoint(db)
            if leg is None:
                raise AiTeamInputError("内置 API 模型配置已禁用或缺少密钥，请检查模型配置")
            if clean_pref and clean_pref != leg.model_name:
                raise AiTeamInputError(f"模型「{clean_pref}」与当前内置模型配置不匹配")
            return leg
        target = next((p for p in chat_providers if p["name"] == clean_pin), None)
        if target is None:
            raise AiTeamInputError(f"模型供应商「{clean_pin}」不可用、未启用或缺少 API Key")
        enabled_models = _provider_models(target["models_json"], enabled_only=True)
        _, sep, model_part = clean_pref.partition("/")
        want_model = model_part if (sep and clean_pref.startswith(f"{clean_pin}/")) else clean_pref
        if want_model:
            if want_model not in enabled_models:
                raise AiTeamInputError(
                    f"模型「{want_model}」在供应商「{clean_pin}」中不存在或已禁用"
                )
            return ResolvedApiEndpoint(clean_pin, target["base_url"], target["api_key"], want_model)
        if not enabled_models:
            raise AiTeamInputError(f"模型供应商「{clean_pin}」暂无已启用的对话模型")
        return ResolvedApiEndpoint(
            clean_pin, target["base_url"], target["api_key"], enabled_models[0]
        )

    if clean_pref:
        hit = _match_chat_provider_ref(chat_providers, clean_pref)
        if hit is not None:
            return hit
        leg = _legacy_endpoint(db)
        if leg is not None and "/" not in clean_pref and leg.model_name == clean_pref:
            return leg
        if explicit_model:
            prov_hint, sep, _ = clean_pref.partition("/")
            if sep and not any(p["name"] == prov_hint for p in chat_providers):
                raise AiTeamInputError(f"模型供应商「{prov_hint}」不存在、未启用或缺少 API Key")
            raise AiTeamInputError(f"内置 API 模型「{clean_pref}」不存在或已禁用，请检查模型设置")

    global_ref = _read_global_model_ref(db)
    if global_ref:
        hit = _match_chat_provider_ref(chat_providers, global_ref)
        if hit is not None:
            return hit

    leg = _legacy_endpoint(db)
    if leg is not None:
        return leg

    for p in chat_providers:
        enabled_models = _provider_models(p["models_json"], enabled_only=True)
        if enabled_models:
            return ResolvedApiEndpoint(p["name"], p["base_url"], p["api_key"], enabled_models[0])

    raise AiTeamInputError(UNCONFIGURED_LLM_MESSAGE)


def resolve_provider_endpoint(
    db: DatabasePool,
    *,
    preferred_model: str | None = None,
    pinned_provider: str | None = None,
) -> tuple[str, str, str] | None:
    """Resolve ``(base_url, api_key, model)`` following the strict non-polluted priority chain."""
    try:
        ep = resolve_strict_api_model(
            db,
            preferred_model=preferred_model,
            pinned_provider=pinned_provider,
            explicit_model=bool(pinned_provider),
        )
        return ep.base_url, ep.api_key, ep.model_name
    except AiTeamInputError:
        return None


__all__ = [
    "LEGACY_LLM_PROVIDER",
    "UNCONFIGURED_LLM_MESSAGE",
    "ResolvedApiEndpoint",
    "read_raw_legacy_llm_config",
    "resolve_provider_endpoint",
    "resolve_strict_api_model",
]
