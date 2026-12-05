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
from octop.infra.errors import ErrorCode, OctopError

logger = logging.getLogger(__name__)

ACTIVE_EXECUTION_ENGINE_KEY = "active_execution_engine"
MULTI_USER_EXTERNAL_AGENTS_KEY = "external_agents_multi_user_allowed"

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
            "model": self.model if self.kind == "model" else "",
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
    updated = ActiveExecutionEngine(
        version=1,
        kind="external_agent",
        runner=clean,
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
    ):
        return "quota_limited", "quota_limited"
    if "connection closed" in lower or "broken pipe" in lower or "eof" in lower:
        return "protocol_error", "protocol_error"
    if (
        "timed out" in lower
        or "timeout" in lower
        or "connection refused" in lower
        or "connection reset" in lower
        or "network" in lower
        or "econnrefused" in lower
        or "dns" in lower
    ):
        return "network_error", "network_error"
    return "protocol_error", "protocol_error"


def _extract_session_models(session: Any) -> list[str]:
    models: list[str] = []
    raw_models = getattr(session, "models", None)
    available = getattr(raw_models, "available_models", None) or getattr(
        raw_models, "availableModels", None
    )
    if isinstance(available, list):
        for item in available:
            mid = getattr(item, "model_id", None) or getattr(item, "modelId", None)
            if isinstance(item, dict):
                mid = item.get("modelId") or item.get("model_id") or item.get("id")
            if isinstance(mid, str) and mid.strip() and mid.strip() not in models:
                models.append(mid.strip())
    if not models:
        options = getattr(session, "config_options", None) or getattr(
            session, "configOptions", None
        )
        if isinstance(options, list):
            for opt in options:
                category = (
                    opt.get("category") if isinstance(opt, dict) else getattr(opt, "category", None)
                )
                if category != "model":
                    continue
                entries = (
                    opt.get("options") if isinstance(opt, dict) else getattr(opt, "options", None)
                )
                if isinstance(entries, list):
                    for entry in entries:
                        val = (
                            entry.get("value")
                            if isinstance(entry, dict)
                            else getattr(entry, "value", None)
                        )
                        if isinstance(val, str) and val.strip() and val.strip() not in models:
                            models.append(val.strip())
    return models[:20]


async def _probe_account_session(
    command: str,
    args: list[str],
    env: dict[str, str],
) -> tuple[bool, list[str], str]:
    """Run a clean read-only ACP session + minimal prompt inside an empty temp directory."""
    from acp import PROTOCOL_VERSION, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    client = _ProbeClient()
    launch, launch_args = host_runner_argv(command, args, env)
    with tempfile.TemporaryDirectory(prefix="octop-ext-probe-") as probe_dir:
        try:
            async with asyncio.timeout(_ACCOUNT_PROBE_TIMEOUT_S):
                async with spawn_agent_process(
                    cast(Any, client),
                    launch,
                    *launch_args,
                    cwd=probe_dir,
                    env=env,
                ) as (conn, process):
                    try:
                        initialized = await conn.initialize(
                            protocol_version=PROTOCOL_VERSION,
                            capabilities=ClientCapabilities(),
                            client_info=Implementation(name="octop-ext-probe", version="0.1.0"),
                        )
                        version = getattr(initialized, "protocol_version", None)
                        if version != PROTOCOL_VERSION:
                            return False, [], f"protocol {version}"
                        session = await conn.new_session(cwd=probe_dir)
                        advertised = _extract_session_models(session)
                        await conn.prompt(
                            session_id=session.session_id,
                            prompt=[TextContentBlock(type="text", text=_ACCOUNT_PROBE_PROMPT)],
                        )
                    finally:
                        pid = getattr(process, "pid", None)
                        if isinstance(pid, int) and getattr(process, "returncode", None) is None:
                            with contextlib.suppress(Exception):
                                _kill_process(pid)
            if client.text.strip():
                return True, advertised, ""
            return False, advertised, "empty reply"
        except TimeoutError:
            if client.text.strip():
                return True, [], ""
            return False, [], "timed out waiting for reply"
        except Exception as exc:
            code = getattr(exc, "code", None)
            prefix = f"[code {code}] " if code is not None else ""
            return False, [], f"{prefix}{type(exc).__name__}: {exc}"[:300]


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
            available_models=list(prev.get("available_models") or []) if prev else [],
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
    ok, advertised_models, err_text = await _probe_account_session(launch, launch_args, host_env)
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
            available_models=advertised_models,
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
        available_models=advertised_models,
        reason=reason,
        summary=_summary_for(err_status, label=label, locale=locale),
        login_steps=login_steps,
        install_script=install_script,
        docs_url=docs_url,
        checked_at=now_ts,
    )
    _PROBE_CACHE[clean] = res.to_dict()
    return res


def quick_external_agent_snapshot(runner: str, *, locale: str = "zh") -> dict[str, Any]:
    """Non-blocking status snapshot for GET /api/execution-engine (no subprocess spawned)."""
    clean = runner.strip()
    cached = get_cached_probe(clean)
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
        reason="binary_detected" if binary_found else (missing or "command_missing"),
        summary=_summary_for(status, label=label, locale=locale),
        login_steps=external_agent_login_steps(clean, locale=locale),
        install_script=_host_script(spec, plat),
        docs_url="" if spec is None else spec.docs_url,
        checked_at=0,
    ).to_dict()


__all__ = [
    "ACTIVE_EXECUTION_ENGINE_KEY",
    "MULTI_USER_EXTERNAL_AGENTS_KEY",
    "SUPPORTED_EXTERNAL_AGENTS",
    "ActiveExecutionEngine",
    "ExternalAgentId",
    "ExternalAgentProbeResult",
    "active_external_runner",
    "clear_probe_cache",
    "external_agent_label",
    "external_agent_login_steps",
    "external_agent_policy_allowed",
    "external_runner_config_for",
    "get_cached_probe",
    "get_execution_engine",
    "is_multi_user_external_agents_allowed",
    "is_multi_user_server",
    "is_supported_external_agent",
    "probe_external_agent",
    "quick_external_agent_snapshot",
    "regular_model_available",
    "set_external_execution_engine",
    "set_model_execution_engine",
    "set_multi_user_external_agents_allowed",
]
