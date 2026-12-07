"""Global execution engine state and local external-agent probing (Codex / Antigravity).

Tracks the single global source of truth ``active_execution_engine`` in the
``settings`` table while keeping ``active_model`` intact as the standard model
selection / background-assist fallback.

External agents run strictly through their unmodified official local CLIs over
ACP (never reading, exporting, or proxying third-party OAuth tokens).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from octop_harness.acp.models import ACPRunnerConfig

from octop.infra.agents.providers.resolved import list_resolved_models
from octop.infra.agents.settings.acp import host_runner_argv
from octop.infra.agents.settings.acp_host import (
    _CATALOG,
    _handshake,
    _host_env,
    _host_script,
    _kill_process,
    _missing_binary,
    _platform_key,
    _ProbeClient,
    _resolve_launch,
    _which,
)
from octop.infra.agents.settings.antigravity_launch import (
    apply_antigravity_launch_args,
    apply_antigravity_launch_env,
    is_antigravity_command,
)
from octop.infra.agents.settings.codex_launch import (
    apply_codex_launch_env,
    is_codex_acp_command,
)
from octop.infra.errors import ErrorCode, OctopError

logger = logging.getLogger(__name__)

ACTIVE_EXECUTION_ENGINE_KEY = "active_execution_engine"
MULTI_USER_EXTERNAL_AGENTS_KEY = "external_agents_multi_user_allowed"
EXTERNAL_AGENT_CATALOG_KEY_PREFIX = "external_agent_catalog:"

ExecutionEngineKind = Literal["model", "external_agent"]
ExternalAgentId = Literal["codex", "antigravity"]

SUPPORTED_EXTERNAL_AGENTS: tuple[ExternalAgentId, ...] = ("codex", "antigravity")
_SUPPORTED_SET = frozenset(SUPPORTED_EXTERNAL_AGENTS)

_VERSION_TIMEOUT_S = 5.0
_ACCOUNT_PROBE_TIMEOUT_S = 35.0
_ACCOUNT_PROBE_PROMPT = "Reply with OK only. Do not use any tools."

# In-process cache of the most recent probe result per runner.
_PROBE_CACHE: dict[str, dict[str, Any]] = {}


@dataclass(frozen=True)
class ActiveExecutionEngine:
    version: int = 1
    kind: ExecutionEngineKind = "model"
    runner: str = ""
    provider_name: str = ""
    model: str = ""
    thought_level: str = ""
    activated_by: int | None = None
    activated_at: int | None = None
    revision: int = 1

    @property
    def is_external(self) -> bool:
        return self.kind == "external_agent" and self.runner in _SUPPORTED_SET

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "kind": self.kind,
            "runner": self.runner if self.is_external else "",
            "provider_name": self.provider_name if self.kind == "model" else "",
            "model": self.model,
            "thought_level": self.thought_level if self.is_external else "",
            "activated_by": self.activated_by,
            "activated_at": self.activated_at,
            "revision": self.revision,
        }


@dataclass(frozen=True)
class ExternalAgentProbeResult:
    runner: str
    label: str
    status: Literal[
        "ready",
        "installed",
        "auth_required",
        "quota_limited",
        "binary_missing",
        "node_missing",
        "protocol_error",
        "network_error",
    ]
    binary_found: bool
    protocol_ok: bool
    account_checked: bool
    account_ok: bool
    version: str = ""
    command: str = ""
    available_models: list[str] = field(default_factory=list)
    model_options: list[dict[str, str]] = field(default_factory=list)
    thought_level_options: list[dict[str, str]] = field(default_factory=list)
    default_model: str = ""
    default_thought_level: str = ""
    reason: str = ""
    summary: str = ""
    login_steps: list[str] = field(default_factory=list)
    install_script: str = ""
    docs_url: str = ""
    checked_at: int = 0

    @property
    def is_ready(self) -> bool:
        return self.status == "ready" or (
            self.status == "installed" and self.binary_found and self.protocol_ok
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "runner": self.runner,
            "label": self.label,
            "status": self.status,
            "ready": self.status == "ready",
            "binary_found": self.binary_found,
            "protocol_ok": self.protocol_ok,
            "account_checked": self.account_checked,
            "account_ok": self.account_ok,
            "version": self.version,
            "command": self.command,
            "available_models": list(self.available_models),
            "model_options": [dict(item) for item in self.model_options],
            "thought_level_options": [dict(item) for item in self.thought_level_options],
            "default_model": self.default_model,
            "default_thought_level": self.default_thought_level,
            "reason": self.reason,
            "summary": self.summary,
            "login_steps": list(self.login_steps),
            "install_script": self.install_script,
            "docs_url": self.docs_url,
            "checked_at": self.checked_at,
        }


def is_supported_external_agent(runner: str | None) -> bool:
    return isinstance(runner, str) and runner.strip() in _SUPPORTED_SET


def external_agent_label(runner: str) -> str:
    return {"codex": "Codex", "antigravity": "Antigravity"}.get(runner.strip(), runner.strip())


def external_agent_login_steps(runner: str, *, locale: str = "zh") -> list[str]:
    en = locale.lower().startswith("en")
    key = runner.strip()
    if key == "antigravity":
        if en:
            return [
                "Open a terminal on the computer or server running Oteam and run `agy`.",
                "Sign in to Google when prompted. If there is no browser on this machine, run `agy acp --login` instead.",
                "Return here and click Check Availability, or click Switch to Antigravity directly.",
            ]
        return [
            "在运行 Oteam 的电脑或服务器上打开终端，运行 `agy`。",
            "按提示登录 Google；如果当前环境没有浏览器，运行 `agy acp --login`。",
            "完成后返回本页，点「检测是否可用」或直接点「切换到 Antigravity」。",
        ]
    if en:
        return [
            "Open a terminal on the computer or server running Oteam and run `codex login`.",
            "Sign in to ChatGPT when prompted. Return here and click Check Availability, or click Switch to Codex directly.",
        ]
    return [
        "在运行 Oteam 的电脑或服务器上打开终端，运行 `codex login`。",
        "按提示登录 ChatGPT。完成后返回本页，点「检测是否可用」或直接点「切换到 Codex」。",
    ]


def get_execution_engine(settings_repo: Any) -> ActiveExecutionEngine:
    """Read the global execution engine, falling back to ``active_model`` when unset."""
    raw = settings_repo.get(ACTIVE_EXECUTION_ENGINE_KEY) if settings_repo is not None else None
    if isinstance(raw, str) and raw.strip():
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            data = None
        if isinstance(data, dict):
            kind = str(data.get("kind") or "model").strip()
            revision = int(data.get("revision") or 1)
            activated_by = data.get("activated_by")
            activated_at = data.get("activated_at")
            if kind == "external_agent":
                runner = str(data.get("runner") or "").strip()
                if runner in _SUPPORTED_SET:
                    return ActiveExecutionEngine(
                        version=int(data.get("version") or 1),
                        kind="external_agent",
                        runner=runner,
                        model=str(data.get("model") or "").strip(),
                        thought_level=str(data.get("thought_level") or "").strip(),
                        activated_by=int(activated_by) if isinstance(activated_by, int) else None,
                        activated_at=int(activated_at) if isinstance(activated_at, int) else None,
                        revision=max(1, revision),
                    )
            provider_name = str(data.get("provider_name") or "").strip()
            model = str(data.get("model") or "").strip()
            if not provider_name and settings_repo is not None:
                provider_name, model = settings_repo.get_active_model()
            return ActiveExecutionEngine(
                version=int(data.get("version") or 1),
                kind="model",
                provider_name=provider_name,
                model=model,
                activated_by=int(activated_by) if isinstance(activated_by, int) else None,
                activated_at=int(activated_at) if isinstance(activated_at, int) else None,
                revision=max(1, revision),
            )
    provider_name, model = (
        settings_repo.get_active_model() if settings_repo is not None else ("", "")
    )
    return ActiveExecutionEngine(
        version=1,
        kind="model",
        provider_name=provider_name,
        model=model,
        revision=1,
    )


def set_external_execution_engine(
    settings_repo: Any,
    runner: str,
    *,
    model: str | None = None,
    thought_level: str | None = None,
    activated_by: int | None = None,
) -> ActiveExecutionEngine:
    """Persist an external agent as the global execution engine without erasing ``active_model``."""
    clean = runner.strip()
    if clean not in _SUPPORTED_SET:
        raise OctopError(
            ErrorCode.SLASH_BAD_ARGS,
            f"unsupported external agent: {runner!r}",
        )
    current = get_execution_engine(settings_repo)
    same_runner = current.is_external and current.runner == clean
    resolved_model = model.strip() if model is not None else (current.model if same_runner else "")
    resolved_thought = (
        thought_level.strip()
        if thought_level is not None
        else (current.thought_level if same_runner else "")
    )
    updated = ActiveExecutionEngine(
        version=1,
        kind="external_agent",
        runner=clean,
        model=resolved_model,
        thought_level=resolved_thought,
        activated_by=activated_by,
        activated_at=int(time.time()),
        revision=current.revision + 1,
    )
    settings_repo.set(
        ACTIVE_EXECUTION_ENGINE_KEY,
        json.dumps(updated.to_dict(), ensure_ascii=False),
    )
    return updated


def set_model_execution_engine(
    settings_repo: Any,
    *,
    provider_name: str = "",
    model: str = "",
    activated_by: int | None = None,
) -> ActiveExecutionEngine:
    """Switch the global execution engine back to standard chat models."""
    current = get_execution_engine(settings_repo)
    clean_provider = provider_name.strip()
    clean_model = model.strip()
    if clean_provider and clean_model:
        settings_repo.set_active_model(clean_provider, clean_model)
    else:
        clean_provider, clean_model = settings_repo.get_active_model()
    updated = ActiveExecutionEngine(
        version=1,
        kind="model",
        provider_name=clean_provider,
        model=clean_model,
        activated_by=activated_by,
        activated_at=int(time.time()),
        revision=current.revision + 1,
    )
    settings_repo.set(
        ACTIVE_EXECUTION_ENGINE_KEY,
        json.dumps(updated.to_dict(), ensure_ascii=False),
    )
    return updated


def is_multi_user_server(user_repo: Any) -> bool:
    """True when running as a shared multi-user server rather than desktop/single-user."""
    if os.environ.get("OCTOP_DESKTOP_MODE", "").strip().lower() in {"1", "true", "yes"}:
        return False
    if os.environ.get("OCTOP_CLIENT_MODE", "").strip().lower() == "bot":
        return False
    if user_repo is None:
        return False
    try:
        if hasattr(user_repo, "list"):
            rows = user_repo.list(include_disabled=False)
        elif hasattr(user_repo, "list_all"):
            rows = user_repo.list_all()
        else:
            return False
    except Exception:
        return False
    enabled_users = [
        row
        for row in rows
        if not getattr(row, "disabled", False)
        and getattr(row, "enabled", True) is not False
        and getattr(row, "is_active", True) is not False
        and getattr(row, "deleted_at", None) is None
    ]
    return len(enabled_users) > 1


def is_multi_user_external_agents_allowed(settings_repo: Any) -> bool:
    if os.environ.get("OCTOP_ALLOW_MULTI_USER_EXTERNAL_AGENTS", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }:
        return True
    if settings_repo is None:
        return False
    return str(settings_repo.get(MULTI_USER_EXTERNAL_AGENTS_KEY) or "").strip() in {
        "1",
        "true",
        "yes",
    }


def set_multi_user_external_agents_allowed(settings_repo: Any, allowed: bool) -> None:
    settings_repo.set(MULTI_USER_EXTERNAL_AGENTS_KEY, "1" if allowed else "0")


def external_agent_policy_allowed(settings_repo: Any, user_repo: Any) -> bool:
    if not is_multi_user_server(user_repo):
        return True
    return is_multi_user_external_agents_allowed(settings_repo)


def active_external_runner(settings_repo: Any, user_repo: Any = None) -> str | None:
    """Return the active external runner id when enabled and permitted by host policy."""
    engine = get_execution_engine(settings_repo)
    if not engine.is_external:
        return None
    if user_repo is not None and not external_agent_policy_allowed(settings_repo, user_repo):
        return None
    return engine.runner


def regular_model_available(provider_repo: Any) -> bool:
    if provider_repo is None:
        return False
    try:
        return bool(list_resolved_models(provider_repo.list_all()))
    except Exception:
        return False


def external_runner_config_for(runner: str) -> ACPRunnerConfig:
    """Build a locked-down ACP runner config using fixed official commands (no arbitrary env)."""
    clean = runner.strip()
    if clean not in _SUPPORTED_SET:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unsupported external agent: {runner!r}")
    spec = _CATALOG.get(clean)
    if spec is None:
        raise OctopError(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE, f"missing catalog for {clean!r}")
    host_env = _host_env(None)
    cmd, args = host_runner_argv(spec.command, list(spec.args), host_env)
    # Pass only PATH so child lookup matches host discovery without copying secrets.
    safe_env: dict[str, str] = {}
    if host_env.get("PATH"):
        safe_env["PATH"] = host_env["PATH"]
    if clean == "antigravity" or is_antigravity_command(cmd, args):
        args = apply_antigravity_launch_args(args)
        safe_env = apply_antigravity_launch_env(safe_env)
    elif clean == "codex" or is_codex_acp_command(cmd, args):
        safe_env = apply_codex_launch_env(safe_env, search_env=host_env)
    tool_parse_mode = "call_detail" if clean == "codex" else "update_detail"
    return ACPRunnerConfig(
        enabled=True,
        command=cmd,
        args=args,
        env=safe_env,
        trusted=True,
        tool_parse_mode=tool_parse_mode,  # type: ignore[arg-type]
    )


def _read_cli_version(runner: str, env: dict[str, str]) -> str:
    binary = "agy" if runner == "antigravity" else "codex"
    resolved = _which(binary, env)
    if not resolved:
        return ""
    try:
        completed = subprocess.run(
            [resolved, "--version"],
            check=False,
            capture_output=True,
            text=True,
            timeout=_VERSION_TIMEOUT_S,
            env=env,
        )
    except (OSError, subprocess.TimeoutExpired):
        return ""
    raw = (completed.stdout or completed.stderr or "").strip().splitlines()
    return raw[0].strip()[:80] if raw else ""


_EXTERNAL_ERROR_PREFIXES = ("⚠", "⚠️", "❌")
_EXTERNAL_ERROR_MARKDOWN_HEADING_RE = re.compile(r"(?m)^#{1,6}\s")
_EXTERNAL_ERROR_ICON_SIGNALS = (
    "failed to ",
    "error",
    "exception",
    "timeout",
    "timed out",
    "deadline exceeded",
    "dial tcp",
    "not logged in",
    "login required",
    "authentication",
    "unauthenticated",
    "unauthorized",
    "quota",
    "rate limit",
    "rate_limit",
    "too many requests",
    "resource exhausted",
    "model not specified",
    "valid model",
    "model not found",
    "invalid model",
    "model config",
    "construct executor",
    "load code assist",
    "token source",
    "connection refused",
    "connection reset",
    "connection closed",
    "broken pipe",
    "service unavailable",
    "status code 4",
    "status code 5",
    "http 4",
    "http 5",
    "401",
    "403",
    "429",
    "500",
    "502",
    "503",
    "504",
    "rpc ",
    "acp ",
    "api key",
    "permission denied",
    "access denied",
    "eof",
)
_BARE_EXTERNAL_ERROR_PREFIXES = (
    "failed to construct executor",
    "plan model not specified",
    "you must specify a valid model",
    "error:",
    "api error:",
    "rpc error:",
    "acp error:",
    "fatal error:",
    "you are not logged into ",
    "authentication required",
    "rate limit exceeded",
    "quota exceeded",
    "insufficient quota",
)


def detect_external_error_reply(text: str | None) -> str | None:
    """Return the cleaned error reason if *text* is a raw error message from an external agent.

    Some ACP CLIs (e.g. Antigravity) surface runtime/executor/network failures as plain
    assistant text chunks such as ``⚠ failed to construct executor: ...`` instead of raising
    an ACP JSON-RPC error. Narrow heuristics avoid false positives on normal deliverables.
    """
    cleaned = (text or "").strip()
    if not cleaned or len(cleaned) > 600:
        return None
    if _EXTERNAL_ERROR_MARKDOWN_HEADING_RE.search(cleaned):
        return None
    lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip()]
    if not lines or len(lines) > 6:
        return None

    for prefix in _EXTERNAL_ERROR_PREFIXES:
        if cleaned.startswith(prefix):
            body = cleaned[len(prefix) :].lstrip("\ufe0f \t:-：")
            if not body:
                return None
            lower = body.lower()
            if any(sig in lower for sig in _EXTERNAL_ERROR_ICON_SIGNALS):
                compact = " ".join(body.split())
                return compact[:240]
            return None

    if len(lines) <= 3 and len(cleaned) <= 400:
        compact = " ".join(cleaned.split())
        lower = compact.lower()
        if any(lower.startswith(pref) for pref in _BARE_EXTERNAL_ERROR_PREFIXES):
            return compact[:240]
        if (lower.startswith('post "http') or lower.startswith('get "http')) and any(
            sig in lower
            for sig in ("i/o timeout", "timed out", "deadline exceeded", "connection refused", "eof")
        ):
            return compact[:240]
    return None


def _classify_account_error(
    raw_error: str,
) -> tuple[
    Literal["auth_required", "quota_limited", "network_error", "protocol_error"],
    str,
]:
    lower = (raw_error or "").lower()
    if (
        "-32000" in lower
        or "authentication required" in lower
        or "unauthenticated" in lower
        or "not logged in" in lower
        or "login required" in lower
        or "unauthorized" in lower
        or "401" in lower
    ):
        return "auth_required", "auth_required"
    if (
        "429" in lower
        or "rate limit" in lower
        or "rate_limit" in lower
        or "quota" in lower
        or "too many requests" in lower
        or "resource exhausted" in lower
    ):
        return "quota_limited", "quota_limited"
    if "connection closed" in lower or "broken pipe" in lower or "eof" in lower:
        return "protocol_error", "protocol_error"
    if (
        "timed out" in lower
        or "timeout" in lower
        or "deadline exceeded" in lower
        or "dial tcp" in lower
        or "tls handshake" in lower
        or "connection refused" in lower
        or "connection reset" in lower
        or "network" in lower
        or "econnrefused" in lower
        or "dns" in lower
    ):
        return "network_error", "network_error"
    return "protocol_error", "protocol_error"


def _extract_option_items(raw_options: Any) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    if not isinstance(raw_options, list):
        return out
    for entry in raw_options:
        nested = (
            entry.get("options") if isinstance(entry, dict) else getattr(entry, "options", None)
        )
        if isinstance(nested, list):
            for sub in _extract_option_items(nested):
                if sub["id"] not in seen:
                    seen.add(sub["id"])
                    out.append(sub)
            continue
        val = entry.get("value") if isinstance(entry, dict) else getattr(entry, "value", None)
        name = entry.get("name") if isinstance(entry, dict) else getattr(entry, "name", None)
        if isinstance(val, str) and val.strip() and val.strip() not in seen:
            clean_val = val.strip()
            clean_name = name.strip() if isinstance(name, str) and name.strip() else clean_val
            seen.add(clean_val)
            out.append({"id": clean_val, "name": clean_name})
    return out


def _extract_session_catalog(session: Any) -> dict[str, Any]:
    model_options: list[dict[str, str]] = []
    thought_level_options: list[dict[str, str]] = []
    default_model = ""
    default_thought_level = ""
    thought_level_config_id = ""
    seen_models: set[str] = set()

    raw_models = getattr(session, "models", None)
    cur_model = getattr(raw_models, "current_model_id", None) or getattr(
        raw_models, "currentModelId", None
    )
    if isinstance(cur_model, str) and cur_model.strip():
        default_model = cur_model.strip()
    available = getattr(raw_models, "available_models", None) or getattr(
        raw_models, "availableModels", None
    )
    if isinstance(available, list):
        for item in available:
            if isinstance(item, dict):
                mid = item.get("modelId") or item.get("model_id") or item.get("id")
                mname = item.get("name")
            else:
                mid = getattr(item, "model_id", None) or getattr(item, "modelId", None)
                mname = getattr(item, "name", None)
            if isinstance(mid, str) and mid.strip() and mid.strip() not in seen_models:
                clean_id = mid.strip()
                clean_name = mname.strip() if isinstance(mname, str) and mname.strip() else clean_id
                seen_models.add(clean_id)
                model_options.append({"id": clean_id, "name": clean_name})

    options = getattr(session, "config_options", None) or getattr(session, "configOptions", None)
    if isinstance(options, list):
        for opt in options:
            opt_id = opt.get("id") if isinstance(opt, dict) else getattr(opt, "id", None)
            category = (
                opt.get("category") if isinstance(opt, dict) else getattr(opt, "category", None)
            )
            cur_val = (
                opt.get("current_value")
                if isinstance(opt, dict)
                else getattr(opt, "current_value", None)
            ) or (
                opt.get("currentValue")
                if isinstance(opt, dict)
                else getattr(opt, "currentValue", None)
            )
            raw_entries = (
                opt.get("options") if isinstance(opt, dict) else getattr(opt, "options", None)
            )
            items = _extract_option_items(raw_entries)
            if category == "model" or opt_id == "model":
                if isinstance(cur_val, str) and cur_val.strip() and not default_model:
                    default_model = cur_val.strip()
                if not model_options and items:
                    model_options = items[:20]
            elif category == "thought_level" or opt_id == "thought_level":
                if isinstance(opt_id, str) and opt_id.strip() and not thought_level_config_id:
                    thought_level_config_id = opt_id.strip()
                if isinstance(cur_val, str) and cur_val.strip() and not default_thought_level:
                    default_thought_level = cur_val.strip()
                if not thought_level_options and items:
                    thought_level_options = items[:10]

    model_options = model_options[:20]
    return {
        "available_models": [item["id"] for item in model_options],
        "model_options": model_options,
        "thought_level_options": thought_level_options,
        "default_model": default_model,
        "default_thought_level": default_thought_level,
        "thought_level_config_id": thought_level_config_id,
    }


def _extract_session_models(session: Any) -> list[str]:
    return list(_extract_session_catalog(session)["available_models"])


def save_external_agent_catalog(
    settings_repo: Any,
    runner: str,
    catalog: dict[str, Any],
) -> None:
    """Persist advertised models & thought levels so dropdowns stay populated across restarts."""
    if settings_repo is None:
        return
    clean = runner.strip()
    if clean not in _SUPPORTED_SET:
        return
    payload = {
        "available_models": list(catalog.get("available_models") or [])[:20],
        "model_options": [
            {"id": str(item["id"]), "name": str(item.get("name") or item["id"])}
            for item in (catalog.get("model_options") or [])
            if isinstance(item, dict) and item.get("id")
        ][:20],
        "thought_level_options": [
            {"id": str(item["id"]), "name": str(item.get("name") or item["id"])}
            for item in (catalog.get("thought_level_options") or [])
            if isinstance(item, dict) and item.get("id")
        ][:10],
        "default_model": str(catalog.get("default_model") or "").strip(),
        "default_thought_level": str(catalog.get("default_thought_level") or "").strip(),
    }
    if not payload["available_models"] and not payload["thought_level_options"]:
        return
    with contextlib.suppress(Exception):
        settings_repo.set(
            f"{EXTERNAL_AGENT_CATALOG_KEY_PREFIX}{clean}",
            json.dumps(payload, ensure_ascii=False),
        )


def load_external_agent_catalog(settings_repo: Any, runner: str) -> dict[str, Any]:
    """Load persisted model & thought-level catalog for *runner*, or empty defaults."""
    empty: dict[str, Any] = {
        "available_models": [],
        "model_options": [],
        "thought_level_options": [],
        "default_model": "",
        "default_thought_level": "",
    }
    if settings_repo is None:
        return empty
    clean = runner.strip()
    raw = settings_repo.get(f"{EXTERNAL_AGENT_CATALOG_KEY_PREFIX}{clean}")
    if not isinstance(raw, str) or not raw.strip():
        return empty
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return empty
    if not isinstance(parsed, dict):
        return empty
    model_options = [
        {"id": str(item["id"]), "name": str(item.get("name") or item["id"])}
        for item in (parsed.get("model_options") or [])
        if isinstance(item, dict) and item.get("id")
    ][:20]
    available = [str(m) for m in (parsed.get("available_models") or []) if isinstance(m, str)][:20]
    if not available and model_options:
        available = [item["id"] for item in model_options]
    if not model_options and available:
        model_options = [{"id": m, "name": m} for m in available]
    thought_options = [
        {"id": str(item["id"]), "name": str(item.get("name") or item["id"])}
        for item in (parsed.get("thought_level_options") or [])
        if isinstance(item, dict) and item.get("id")
    ][:10]
    return {
        "available_models": available,
        "model_options": model_options,
        "thought_level_options": thought_options,
        "default_model": str(parsed.get("default_model") or "").strip(),
        "default_thought_level": str(parsed.get("default_thought_level") or "").strip(),
    }


async def _probe_account_session(
    command: str,
    args: list[str],
    env: dict[str, str],
) -> tuple[bool, list[str], str, dict[str, Any]]:
    """Run a clean read-only ACP session + minimal prompt inside an empty temp directory."""
    from acp import PROTOCOL_VERSION, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    client = _ProbeClient()
    launch, launch_args = host_runner_argv(command, args, env)
    launch_env = env
    is_agy = is_antigravity_command(launch, launch_args)
    if is_agy:
        launch_args = apply_antigravity_launch_args(launch_args, process_per_session=False)
        launch_env = apply_antigravity_launch_env(env)
    elif is_codex_acp_command(launch, launch_args):
        launch_env = apply_codex_launch_env(env)
    catalog: dict[str, Any] = {
        "available_models": [],
        "model_options": [],
        "thought_level_options": [],
        "default_model": "",
        "default_thought_level": "",
    }
    with tempfile.TemporaryDirectory(prefix="octop-ext-probe-") as probe_dir:
        try:
            async with asyncio.timeout(_ACCOUNT_PROBE_TIMEOUT_S):
                async with spawn_agent_process(
                    cast(Any, client),
                    launch,
                    *launch_args,
                    cwd=probe_dir,
                    env=launch_env,
                ) as (conn, process):
                    try:
                        initialized = await conn.initialize(
                            protocol_version=PROTOCOL_VERSION,
                            capabilities=ClientCapabilities(),
                            client_info=Implementation(name="octop-ext-probe", version="0.1.0"),
                        )
                        version = getattr(initialized, "protocol_version", None)
                        if version != PROTOCOL_VERSION:
                            return False, [], f"protocol {version}", catalog
                        session = await conn.new_session(cwd=probe_dir)
                        catalog = _extract_session_catalog(session)
                        advertised = list(catalog["available_models"])
                        # Use the lowest thought level for faster probe replies when available
                        # (e.g. Codex defaults to xhigh reasoning_effort, which can exceed timeout).
                        thought_ids = {
                            str(opt.get("id") or "") for opt in catalog["thought_level_options"]
                        }
                        fast_thought = next(
                            (level for level in ("low", "minimal") if level in thought_ids),
                            "",
                        )
                        if fast_thought:
                            setter = getattr(conn, "set_config_option", None)
                            if callable(setter):
                                thought_cfg_id = (
                                    str(catalog.get("thought_level_config_id") or "").strip()
                                    or "thought_level"
                                )
                                with contextlib.suppress(Exception):
                                    await setter(
                                        config_id=thought_cfg_id,
                                        session_id=session.session_id,
                                        value=fast_thought,
                                    )
                        await conn.prompt(
                            session_id=session.session_id,
                            prompt=[TextContentBlock(type="text", text=_ACCOUNT_PROBE_PROMPT)],
                        )
                    finally:
                        pid = getattr(process, "pid", None)
                        if isinstance(pid, int) and getattr(process, "returncode", None) is None:
                            with contextlib.suppress(Exception):
                                _kill_process(pid)
            reply_text = client.text.strip()
            if reply_text:
                err_reply = detect_external_error_reply(reply_text)
                if err_reply:
                    return False, advertised, err_reply, catalog
                return True, advertised, "", catalog
            return False, advertised, "empty reply", catalog
        except TimeoutError:
            reply_text = client.text.strip()
            if reply_text:
                err_reply = detect_external_error_reply(reply_text)
                if err_reply:
                    return False, list(catalog["available_models"]), err_reply, catalog
                return True, list(catalog["available_models"]), "", catalog
            return False, list(catalog["available_models"]), "timed out waiting for reply", catalog
        except Exception as exc:
            code = getattr(exc, "code", None)
            prefix = f"[code {code}] " if code is not None else ""
            return (
                False,
                list(catalog["available_models"]),
                f"{prefix}{type(exc).__name__}: {exc}"[:300],
                catalog,
            )


def _summary_for(
    status: str,
    *,
    label: str,
    locale: str,
) -> str:
    en = locale.lower().startswith("en")
    zh_map = {
        "ready": f"{label} 已可用。",
        "installed": f"已找到 {label}，但尚未确认登录。可先检测，也可直接切换。",
        "auth_required": f"{label} 尚未登录，请按下方说明完成登录。",
        "quota_limited": "当前账号额度或使用频率已达上限，请稍后再试。",
        "binary_missing": f"未找到 {label}，请先按下方说明安装并登录。",
        "node_missing": f"缺少运行 {label} 所需的组件（Node.js），请安装后再试。",
        "network_error": f"无法连接 {label}，请检查网络后重试。",
        "protocol_error": f"无法启动 {label}，请更新到最新版后重新检测。",
    }
    en_map = {
        "ready": f"{label} is ready to use.",
        "installed": f"{label} was found, but sign-in has not been verified yet. Check availability or switch directly.",
        "auth_required": f"{label} is not signed in. Follow the setup steps below.",
        "quota_limited": "Account quota or rate limit reached. Please try again later.",
        "binary_missing": f"{label} was not found on this machine. Install and sign in first.",
        "node_missing": f"A required runtime component (Node.js) for {label} is missing. Install it first.",
        "network_error": f"Could not reach {label}. Check your network connection and retry.",
        "protocol_error": f"Could not start {label}. Update to the latest version and check again.",
    }
    return (en_map if en else zh_map).get(status, "")


def get_cached_probe(runner: str) -> dict[str, Any] | None:
    cached = _PROBE_CACHE.get(runner.strip())
    return dict(cached) if isinstance(cached, dict) else None


def clear_probe_cache(runner: str | None = None) -> None:
    if runner is None:
        _PROBE_CACHE.clear()
    else:
        _PROBE_CACHE.pop(runner.strip(), None)


async def probe_external_agent(
    runner: str,
    *,
    check_account: bool = False,
    locale: str = "zh",
    settings_repo: Any = None,
) -> ExternalAgentProbeResult:
    """Probe a fixed built-in external agent (binary -> protocol -> optional account check)."""
    clean = runner.strip()
    if clean not in _SUPPORTED_SET:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unsupported external agent: {runner!r}")
    spec = _CATALOG.get(clean)
    plat = _platform_key()
    label = external_agent_label(clean)
    launch, launch_args = _resolve_launch(spec, command="", args=None)
    host_env = _host_env(None)
    install_script = _host_script(spec, plat)
    docs_url = "" if spec is None else spec.docs_url
    login_steps = external_agent_login_steps(clean, locale=locale)
    now_ts = int(time.time())
    persisted_catalog = load_external_agent_catalog(settings_repo, clean)

    missing = _missing_binary(command=launch, spec=spec, env=host_env)
    if missing is not None or not launch:
        status: Literal["binary_missing", "node_missing"] = (
            "node_missing" if missing == "node_missing" else "binary_missing"
        )
        res = ExternalAgentProbeResult(
            runner=clean,
            label=label,
            status=status,
            binary_found=False,
            protocol_ok=False,
            account_checked=False,
            account_ok=False,
            command=launch,
            reason=missing or "command_missing",
            summary=_summary_for(status, label=label, locale=locale),
            login_steps=login_steps,
            install_script=install_script,
            docs_url=docs_url,
            checked_at=now_ts,
        )
        _PROBE_CACHE[clean] = res.to_dict()
        return res

    version = await asyncio.to_thread(_read_cli_version, clean, host_env)
    if not check_account:
        # Fast non-billable check: verify binary + ACP initialize only.
        acp_ok, acp_detail = await _handshake(launch, launch_args, host_env)
        if not acp_ok:
            err_status, reason = _classify_account_error(acp_detail)
            res = ExternalAgentProbeResult(
                runner=clean,
                label=label,
                status=err_status,
                binary_found=True,
                protocol_ok=False,
                account_checked=False,
                account_ok=False,
                version=version,
                command=launch,
                reason=reason,
                summary=_summary_for(err_status, label=label, locale=locale),
                login_steps=login_steps,
                install_script=install_script,
                docs_url=docs_url,
                checked_at=now_ts,
            )
            _PROBE_CACHE[clean] = res.to_dict()
            return res
        prev = _PROBE_CACHE.get(clean)
        prev_ready = bool(prev and prev.get("account_ok") and prev.get("status") == "ready")
        final_status: Literal["ready", "installed"] = "ready" if prev_ready else "installed"
        cached_models = (
            list(prev.get("available_models") or [])
            if prev and prev.get("available_models")
            else list(persisted_catalog["available_models"])
        )
        cached_model_opts = (
            list(prev.get("model_options") or [])
            if prev and prev.get("model_options")
            else list(persisted_catalog["model_options"])
        )
        cached_thought_opts = (
            list(prev.get("thought_level_options") or [])
            if prev and prev.get("thought_level_options")
            else list(persisted_catalog["thought_level_options"])
        )
        res = ExternalAgentProbeResult(
            runner=clean,
            label=label,
            status=final_status,
            binary_found=True,
            protocol_ok=True,
            account_checked=prev_ready,
            account_ok=prev_ready,
            version=version,
            command=launch,
            available_models=cached_models,
            model_options=cached_model_opts,
            thought_level_options=cached_thought_opts,
            default_model=str(
                (prev or {}).get("default_model") or persisted_catalog["default_model"] or ""
            ),
            default_thought_level=str(
                (prev or {}).get("default_thought_level")
                or persisted_catalog["default_thought_level"]
                or ""
            ),
            reason="ok" if prev_ready else "protocol_ok",
            summary=_summary_for(final_status, label=label, locale=locale),
            login_steps=login_steps,
            install_script=install_script,
            docs_url=docs_url,
            checked_at=now_ts,
        )
        _PROBE_CACHE[clean] = res.to_dict()
        return res

    # Full 4-level probe: verifies binary + ACP initialize + live account/login readiness.
    probe_raw: Any = await _probe_account_session(launch, launch_args, host_env)
    if len(probe_raw) == 4:
        ok, advertised_models, err_text, probed_catalog = probe_raw
    else:
        ok, advertised_models, err_text = probe_raw
        probed_catalog = {
            "available_models": list(advertised_models or []),
            "model_options": [{"id": m, "name": m} for m in (advertised_models or [])],
            "thought_level_options": [],
            "default_model": "",
            "default_thought_level": "",
        }
    if probed_catalog.get("available_models") or probed_catalog.get("thought_level_options"):
        save_external_agent_catalog(settings_repo, clean, probed_catalog)
    model_options = list(probed_catalog.get("model_options") or persisted_catalog["model_options"])
    thought_options = list(
        probed_catalog.get("thought_level_options") or persisted_catalog["thought_level_options"]
    )
    final_models = list(advertised_models or persisted_catalog["available_models"])
    if ok:
        res = ExternalAgentProbeResult(
            runner=clean,
            label=label,
            status="ready",
            binary_found=True,
            protocol_ok=True,
            account_checked=True,
            account_ok=True,
            version=version,
            command=launch,
            available_models=final_models,
            model_options=model_options,
            thought_level_options=thought_options,
            default_model=str(
                probed_catalog.get("default_model") or persisted_catalog["default_model"] or ""
            ),
            default_thought_level=str(
                probed_catalog.get("default_thought_level")
                or persisted_catalog["default_thought_level"]
                or ""
            ),
            reason="ok",
            summary=_summary_for("ready", label=label, locale=locale),
            login_steps=login_steps,
            install_script=install_script,
            docs_url=docs_url,
            checked_at=now_ts,
        )
        _PROBE_CACHE[clean] = res.to_dict()
        return res

    logger.info("External agent account probe failed runner=%s detail=%s", clean, err_text)
    err_status, reason = _classify_account_error(err_text)
    res = ExternalAgentProbeResult(
        runner=clean,
        label=label,
        status=err_status,
        binary_found=True,
        protocol_ok=err_status in {"auth_required", "quota_limited"},
        account_checked=True,
        account_ok=False,
        version=version,
        command=launch,
        available_models=final_models,
        model_options=model_options,
        thought_level_options=thought_options,
        default_model=str(
            probed_catalog.get("default_model") or persisted_catalog["default_model"] or ""
        ),
        default_thought_level=str(
            probed_catalog.get("default_thought_level")
            or persisted_catalog["default_thought_level"]
            or ""
        ),
        reason=reason,
        summary=_summary_for(err_status, label=label, locale=locale),
        login_steps=login_steps,
        install_script=install_script,
        docs_url=docs_url,
        checked_at=now_ts,
    )
    _PROBE_CACHE[clean] = res.to_dict()
    return res


def quick_external_agent_snapshot(
    runner: str,
    *,
    locale: str = "zh",
    settings_repo: Any = None,
) -> dict[str, Any]:
    """Non-blocking status snapshot for GET /api/execution-engine (no subprocess spawned)."""
    clean = runner.strip()
    cached = get_cached_probe(clean)
    persisted_catalog = load_external_agent_catalog(settings_repo, clean)
    spec = _CATALOG.get(clean)
    plat = _platform_key()
    label = external_agent_label(clean)
    launch, _ = _resolve_launch(spec, command="", args=None)
    host_env = _host_env(None)
    missing = _missing_binary(command=launch, spec=spec, env=host_env)
    binary_found = missing is None and bool(launch)
    if cached is not None and cached.get("binary_found") == binary_found:
        # Refresh localized summary & login steps for current request locale.
        cached["summary"] = _summary_for(
            str(cached.get("status") or "installed"), label=label, locale=locale
        )
        cached["login_steps"] = external_agent_login_steps(clean, locale=locale)
        if not cached.get("model_options") and persisted_catalog["model_options"]:
            cached["model_options"] = persisted_catalog["model_options"]
        if not cached.get("available_models") and persisted_catalog["available_models"]:
            cached["available_models"] = persisted_catalog["available_models"]
        if not cached.get("thought_level_options") and persisted_catalog["thought_level_options"]:
            cached["thought_level_options"] = persisted_catalog["thought_level_options"]
        if not cached.get("default_model") and persisted_catalog["default_model"]:
            cached["default_model"] = persisted_catalog["default_model"]
        if not cached.get("default_thought_level") and persisted_catalog["default_thought_level"]:
            cached["default_thought_level"] = persisted_catalog["default_thought_level"]
        return cached
    status = (
        "installed"
        if binary_found
        else ("node_missing" if missing == "node_missing" else "binary_missing")
    )
    return ExternalAgentProbeResult(
        runner=clean,
        label=label,
        status=status,  # type: ignore[arg-type]
        binary_found=binary_found,
        protocol_ok=False,
        account_checked=False,
        account_ok=False,
        command=launch,
        available_models=list(persisted_catalog["available_models"]),
        model_options=list(persisted_catalog["model_options"]),
        thought_level_options=list(persisted_catalog["thought_level_options"]),
        default_model=str(persisted_catalog["default_model"]),
        default_thought_level=str(persisted_catalog["default_thought_level"]),
        reason="binary_detected" if binary_found else (missing or "command_missing"),
        summary=_summary_for(status, label=label, locale=locale),
        login_steps=external_agent_login_steps(clean, locale=locale),
        install_script=_host_script(spec, plat),
        docs_url="" if spec is None else spec.docs_url,
        checked_at=0,
    ).to_dict()


__all__ = [
    "ACTIVE_EXECUTION_ENGINE_KEY",
    "EXTERNAL_AGENT_CATALOG_KEY_PREFIX",
    "MULTI_USER_EXTERNAL_AGENTS_KEY",
    "SUPPORTED_EXTERNAL_AGENTS",
    "ActiveExecutionEngine",
    "ExternalAgentId",
    "ExternalAgentProbeResult",
    "active_external_runner",
    "clear_probe_cache",
    "detect_external_error_reply",
    "external_agent_label",
    "external_agent_login_steps",
    "external_agent_policy_allowed",
    "external_runner_config_for",
    "get_cached_probe",
    "get_execution_engine",
    "is_multi_user_external_agents_allowed",
    "is_multi_user_server",
    "is_supported_external_agent",
    "load_external_agent_catalog",
    "probe_external_agent",
    "quick_external_agent_snapshot",
    "regular_model_available",
    "save_external_agent_catalog",
    "set_external_execution_engine",
    "set_model_execution_engine",
    "set_multi_user_external_agents_allowed",
]
