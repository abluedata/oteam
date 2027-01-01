"""Local CLI binary inspection, live ACP account probing, and probe snapshot caching."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import subprocess
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any, Literal, cast

from octop.infra.agents.settings.acp import host_runner_argv, is_npx_launch, pi_bridge_argv
from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS, RunnerSpec
from octop.infra.agents.settings.acp_host import (
    _INSTALL_TIMEOUT_SEC,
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
from octop.infra.agents.settings.execution_engine_catalog import (
    ExternalAgentProbeResult,
    classify_account_error,
    detect_external_error_reply,
    external_agent_label,
    external_agent_login_steps,
    extract_session_catalog,
    is_supported_external_agent,
    load_external_agent_catalog,
    probe_status_summary,
    save_external_agent_catalog,
)
from octop.infra.errors import ErrorCode, OctopError

logger = logging.getLogger(__name__)

_VERSION_TIMEOUT_S = 5.0
_ACCOUNT_PROBE_TIMEOUT_S = 35.0
_ACCOUNT_PROBE_PROMPT = "Reply with OK only. Do not use any tools."

# In-process cache of the most recent probe result per runner.
_PROBE_CACHE: dict[str, dict[str, Any]] = {}
_INFLIGHT_PROBES: dict[
    tuple[asyncio.AbstractEventLoop, str], tuple[bool, asyncio.Task[ExternalAgentProbeResult]]
] = {}


def execution_runner_spec(runner: str) -> RunnerSpec | None:
    spec = ACP_RUNNERS.get(runner)
    if runner != "pi" or spec is None:
        return spec
    # The controlled engine uses the installed CLI. Do not require or download
    # the third-party pi-acp package from a user's independent ACP settings.
    return replace(
        spec,
        command=spec.cli,
        args=(),
        requires=(),
        scripts={k: replace(v, script=v.script.splitlines()[0]) for k, v in spec.scripts.items()},
    )


def read_cli_version(
    runner: str,
    env: dict[str, str],
    *,
    which_fn: Callable[[str, dict[str, str]], str | None] = _which,
) -> str:
    binary = ACP_RUNNERS[runner].cli
    resolved = which_fn(binary, env)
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


async def probe_account_session(
    command: str,
    args: list[str],
    env: dict[str, str],
    *,
    detect_error_fn: Callable[[str | None], str | None] = detect_external_error_reply,
) -> tuple[bool, list[str], str, dict[str, Any]]:
    """Run a clean read-only ACP session + minimal prompt inside an empty temp directory."""
    from acp import PROTOCOL_VERSION, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    client = _ProbeClient()
    launch, launch_args = await asyncio.to_thread(host_runner_argv, command, args, env)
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
    startup_timeout = (
        _INSTALL_TIMEOUT_SEC if is_npx_launch(launch, launch_args) else _ACCOUNT_PROBE_TIMEOUT_S
    )
    protocol_ok = False
    with tempfile.TemporaryDirectory(prefix="octop-ext-probe-") as probe_dir:
        try:
            async with asyncio.timeout(startup_timeout) as deadline:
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
                            client_capabilities=ClientCapabilities(),
                            client_info=Implementation(name="octop-ext-probe", version="0.1.0"),
                        )
                        version = getattr(initialized, "protocol_version", None)
                        if version != PROTOCOL_VERSION:
                            return False, [], f"protocol {version}", catalog
                        protocol_ok = True
                        deadline.reschedule(
                            asyncio.get_running_loop().time() + _ACCOUNT_PROBE_TIMEOUT_S
                        )
                        session = await conn.new_session(cwd=probe_dir)
                        catalog = extract_session_catalog(session)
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
                                await asyncio.to_thread(_kill_process, pid)
            reply_text = client.text.strip()
            if reply_text:
                err_reply = detect_error_fn(reply_text)
                if err_reply:
                    return False, advertised, err_reply, catalog
                return True, advertised, "", catalog
            return False, advertised, "empty reply", catalog
        except TimeoutError:
            if not protocol_ok:
                return False, [], "timed out waiting for ACP", catalog
            reply_text = client.text.strip()
            if reply_text:
                err_reply = detect_error_fn(reply_text)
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


@dataclass(frozen=True)
class ProbeHooks:
    """Injectable host/probe functions so facade-level monkeypatches remain honored."""

    platform_key: Callable[[], str] = _platform_key
    host_env: Callable[[dict[str, str] | None], dict[str, str]] = _host_env
    resolve_launch: Callable[..., tuple[str, list[str]]] = _resolve_launch
    host_script: Callable[..., str] = _host_script
    missing_binary: Callable[..., str | None] = _missing_binary
    read_cli_version: Callable[[str, dict[str, str]], str] = read_cli_version
    handshake: Callable[[str, list[str], dict[str, str]], Any] = _handshake
    probe_account_session: Callable[[str, list[str], dict[str, str]], Any] = probe_account_session


_DEFAULT_HOOKS = ProbeHooks()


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
    hooks: ProbeHooks = _DEFAULT_HOOKS,
) -> ExternalAgentProbeResult:
    """Share a live host probe across checks, engine switches and team preflight."""
    clean = runner.strip()
    if not is_supported_external_agent(clean):
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unsupported external agent: {runner!r}")
    key = (asyncio.get_running_loop(), clean)
    while (pending := _INFLIGHT_PROBES.get(key)) and not pending[1].done():
        full, task = pending
        result = await asyncio.shield(task)
        if full or not check_account:
            return replace(
                result,
                summary=probe_status_summary(result.status, label=result.label, locale=locale),
                login_steps=external_agent_login_steps(clean, locale=locale),
            )
        # An initialize-only check cannot satisfy a request to verify the account.
    task = asyncio.create_task(_probe_once(clean, check_account, locale, settings_repo, hooks))
    _INFLIGHT_PROBES[key] = (check_account, task)

    def clear(done: asyncio.Task[ExternalAgentProbeResult]) -> None:
        if _INFLIGHT_PROBES.get(key) == (check_account, done):
            del _INFLIGHT_PROBES[key]

    task.add_done_callback(clear)
    return await asyncio.shield(task)


async def _probe_once(
    clean: str, check_account: bool, locale: str, settings_repo: Any, hooks: ProbeHooks
) -> ExternalAgentProbeResult:
    spec = execution_runner_spec(clean)
    plat = hooks.platform_key()
    label = external_agent_label(clean)
    launch, launch_args = hooks.resolve_launch(spec, command="", args=None)
    host_env = hooks.host_env(None)
    install_script = hooks.host_script(spec, plat)
    docs_url = "" if spec is None else spec.docs_url
    login_steps = external_agent_login_steps(clean, locale=locale)
    now_ts = int(time.time())
    persisted_catalog = load_external_agent_catalog(settings_repo, clean)

    missing = hooks.missing_binary(command=launch, spec=spec, env=host_env)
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
            summary=probe_status_summary(status, label=label, locale=locale),
            login_steps=login_steps,
            install_script=install_script,
            docs_url=docs_url,
            checked_at=now_ts,
        )
        _PROBE_CACHE[clean] = res.to_dict()
        return res

    version = await asyncio.to_thread(hooks.read_cli_version, clean, host_env)
    adapter = launch
    if clean == "pi":
        adapter, launch_args = pi_bridge_argv()
        launch_args.extend(["--profile", "private"])
    if not check_account:
        # Fast non-billable check: verify binary + ACP initialize only.
        acp_ok, acp_detail = await hooks.handshake(adapter, launch_args, host_env)
        if not acp_ok:
            err_status, reason = classify_account_error(acp_detail)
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
                summary=probe_status_summary(err_status, label=label, locale=locale),
                login_steps=login_steps,
                install_script=install_script,
                docs_url=docs_url,
                checked_at=now_ts,
            )
            _PROBE_CACHE[clean] = res.to_dict()
            return res
        prev = _PROBE_CACHE.get(clean)
        prev_ready = bool(prev and prev.get("account_ok") and prev.get("status") == "ready")
        prev_verified_at = int((prev or {}).get("account_verified_at") or 0) if prev_ready else 0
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
            summary=probe_status_summary(final_status, label=label, locale=locale),
            login_steps=login_steps,
            install_script=install_script,
            docs_url=docs_url,
            checked_at=now_ts,
            account_verified_at=prev_verified_at,
        )
        _PROBE_CACHE[clean] = res.to_dict()
        return res

    # Full 4-level probe: verifies binary + ACP initialize + live account/login readiness.
    probe_raw: Any = await hooks.probe_account_session(adapter, launch_args, host_env)
    now_ts = int(time.time())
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
            summary=probe_status_summary("ready", label=label, locale=locale),
            login_steps=login_steps,
            install_script=install_script,
            docs_url=docs_url,
            checked_at=now_ts,
            account_verified_at=now_ts,
        )
        _PROBE_CACHE[clean] = res.to_dict()
        return res

    logger.info("External agent account probe failed runner=%s detail=%s", clean, err_text)
    err_status, reason = classify_account_error(err_text)
    res = ExternalAgentProbeResult(
        runner=clean,
        label=label,
        status=err_status,
        binary_found=True,
        protocol_ok=err_status in {"auth_required", "quota_limited", "account_timeout"},
        account_checked=err_status != "adapter_timeout",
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
        summary=probe_status_summary(err_status, label=label, locale=locale),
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
    hooks: ProbeHooks = _DEFAULT_HOOKS,
) -> dict[str, Any]:
    """Non-blocking status snapshot for GET /api/execution-engine (no subprocess spawned)."""
    clean = runner.strip()
    cached = get_cached_probe(clean)
    persisted_catalog = load_external_agent_catalog(settings_repo, clean)
    spec = execution_runner_spec(clean)
    plat = hooks.platform_key()
    label = external_agent_label(clean)
    launch, _ = hooks.resolve_launch(spec, command="", args=None)
    host_env = hooks.host_env(None)
    missing = hooks.missing_binary(command=launch, spec=spec, env=host_env)
    binary_found = missing is None and bool(launch)
    if cached is not None and cached.get("binary_found") == binary_found:
        # Refresh localized summary & login steps for current request locale.
        cached["summary"] = probe_status_summary(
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
    status: Literal["installed", "node_missing", "binary_missing"] = (
        "installed"
        if binary_found
        else ("node_missing" if missing == "node_missing" else "binary_missing")
    )
    return ExternalAgentProbeResult(
        runner=clean,
        label=label,
        status=status,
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
        summary=probe_status_summary(status, label=label, locale=locale),
        login_steps=external_agent_login_steps(clean, locale=locale),
        install_script=hooks.host_script(spec, plat),
        docs_url="" if spec is None else spec.docs_url,
        checked_at=0,
    ).to_dict()


__all__ = [
    "ProbeHooks",
    "clear_probe_cache",
    "get_cached_probe",
    "probe_account_session",
    "probe_external_agent",
    "quick_external_agent_snapshot",
    "read_cli_version",
]
