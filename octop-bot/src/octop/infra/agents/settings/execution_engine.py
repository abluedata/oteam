"""Global execution engine policy, switching, and external-agent probing facade.

Tracks the single global source of truth ``active_execution_engine`` in the
``settings`` table while keeping ``active_model`` intact as the standard model
selection / background-assist fallback.

External agents run strictly through their unmodified official local CLIs over
ACP (never reading, exporting, or proxying third-party OAuth tokens).
"""

from __future__ import annotations

import json
import os
import shutil
import time
from typing import Any

from octop_harness.acp.models import ACPRunnerConfig

from octop.infra.agents.providers.resolved import list_resolved_models
from octop.infra.agents.settings.acp import host_runner_argv, pi_bridge_argv
from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS
from octop.infra.agents.settings.acp_host import (
    _handshake,
    _host_env,
    _host_script,
    _missing_binary,
    _platform_key,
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
from octop.infra.agents.settings.execution_engine_catalog import (
    ACTIVE_EXECUTION_ENGINE_KEY,
    EXTERNAL_AGENT_CATALOG_KEY_PREFIX,
    MULTI_USER_EXTERNAL_AGENTS_KEY,
    SUPPORTED_EXTERNAL_AGENTS,
    ActiveExecutionEngine,
    ExecutionEngineKind,
    ExternalAgentId,
    ExternalAgentProbeResult,
    classify_account_error,
    detect_external_error_reply,
    external_agent_label,
    external_agent_login_steps,
    extract_option_items,
    extract_session_catalog,
    extract_session_models,
    is_supported_external_agent,
    load_external_agent_catalog,
    probe_status_summary,
    save_external_agent_catalog,
)
from octop.infra.agents.settings.execution_engine_probe import (
    ProbeHooks,
    clear_probe_cache,
    get_cached_probe,
    probe_account_session,
    read_cli_version,
)
from octop.infra.agents.settings.execution_engine_probe import (
    probe_external_agent as _probe_external_agent_impl,
)
from octop.infra.agents.settings.execution_engine_probe import (
    quick_external_agent_snapshot as _quick_external_agent_snapshot_impl,
)
from octop.infra.errors import ErrorCode, OctopError

# Backward-compatible facade bindings for callers and unit-test monkeypatches.
_classify_account_error = classify_account_error
_extract_option_items = extract_option_items
_extract_session_catalog = extract_session_catalog
_extract_session_models = extract_session_models
_summary_for = probe_status_summary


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
                if is_supported_external_agent(runner):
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
    if not is_supported_external_agent(clean):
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
    if (
        same_runner
        and current.model == resolved_model
        and current.thought_level == resolved_thought
    ):
        return current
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
    if (
        not current.is_external
        and current.provider_name == clean_provider
        and current.model == clean_model
    ):
        return current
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


def external_agent_policy_allowed_strict(settings_repo: Any, user_repo: Any) -> bool:
    """Fail-closed variant for Team Task execution: requires valid user_repo unless explicit single-user mode."""
    if os.environ.get("OCTOP_DESKTOP_MODE", "").strip().lower() in {"1", "true", "yes"}:
        return True
    if os.environ.get("OCTOP_CLIENT_MODE", "").strip().lower() == "bot":
        return True
    if is_multi_user_external_agents_allowed(settings_repo):
        return True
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
    return len(enabled_users) <= 1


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
    if not is_supported_external_agent(clean):
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unsupported external agent: {runner!r}")
    spec = ACP_RUNNERS.get(clean)
    if spec is None:
        raise OctopError(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE, f"missing catalog for {clean!r}")
    host_env = _host_env(None)
    cmd, args = (
        pi_bridge_argv()
        if clean == "pi"
        else host_runner_argv(spec.command, list(spec.args), host_env)
    )
    # Keep discovery and per-user paths consistent without storing host credentials.
    safe_env: dict[str, str] = {}
    if host_env.get("PATH"):
        safe_env["PATH"] = host_env["PATH"]
    if clean == "pi":
        for key in ("PI_CODING_AGENT_DIR", "OCTOP_HOME"):
            if host_env.get(key):
                safe_env[key] = host_env[key]
    elif clean == "antigravity" or is_antigravity_command(cmd, args):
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
    which_fn = _which
    # Keep `shutil` referenced on this module for callers/tests patching `ee.shutil.which`.
    _ = shutil.which
    return read_cli_version(runner, env, which_fn=which_fn)


async def _probe_account_session(
    command: str,
    args: list[str],
    env: dict[str, str],
) -> tuple[bool, list[str], str, dict[str, Any]]:
    return await probe_account_session(
        command,
        args,
        env,
        detect_error_fn=detect_external_error_reply,
    )


def _current_probe_hooks() -> ProbeHooks:
    return ProbeHooks(
        platform_key=_platform_key,
        host_env=_host_env,
        resolve_launch=_resolve_launch,
        host_script=_host_script,
        missing_binary=_missing_binary,
        read_cli_version=_read_cli_version,
        handshake=_handshake,
        probe_account_session=_probe_account_session,
    )


async def probe_external_agent(
    runner: str,
    *,
    check_account: bool = False,
    locale: str = "zh",
    settings_repo: Any = None,
) -> ExternalAgentProbeResult:
    """Probe a fixed built-in external agent, honoring monkeypatches on this facade."""
    return await _probe_external_agent_impl(
        runner,
        check_account=check_account,
        locale=locale,
        settings_repo=settings_repo,
        hooks=_current_probe_hooks(),
    )


def quick_external_agent_snapshot(
    runner: str,
    *,
    locale: str = "zh",
    settings_repo: Any = None,
) -> dict[str, Any]:
    """Non-blocking status snapshot for GET /api/execution-engine (no subprocess spawned)."""
    return _quick_external_agent_snapshot_impl(
        runner,
        locale=locale,
        settings_repo=settings_repo,
        hooks=_current_probe_hooks(),
    )


__all__ = [
    "ACTIVE_EXECUTION_ENGINE_KEY",
    "EXTERNAL_AGENT_CATALOG_KEY_PREFIX",
    "MULTI_USER_EXTERNAL_AGENTS_KEY",
    "SUPPORTED_EXTERNAL_AGENTS",
    "ActiveExecutionEngine",
    "ExecutionEngineKind",
    "ExternalAgentId",
    "ExternalAgentProbeResult",
    "active_external_runner",
    "clear_probe_cache",
    "detect_external_error_reply",
    "external_agent_label",
    "external_agent_login_steps",
    "external_agent_policy_allowed",
    "external_agent_policy_allowed_strict",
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
