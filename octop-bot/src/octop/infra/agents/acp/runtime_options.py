"""Runtime ACP hooks for isolated Antigravity process cwd, resume-first, and model/thought options.

Installed once alongside ``install_acp_permission_queue`` so octop-harness
remains untouched while gaining:
1. Empty process cwd when launching ``agy acp --process-per-session`` (prevents
   parent workspace ``AGENTS.md`` leakage while keeping each session's own cwd).
2. ``session/resume`` preference over ``session/load`` when the runner supports
   resuming without replaying full conversation history.
3. Dynamic per-turn ``set_config_option`` delivery for external-agent ``model``
   and ``thought_level`` without restarting the running ACP process.
"""

from __future__ import annotations

import contextlib
import contextvars
import logging
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any

from octop.infra.agents.settings.antigravity_launch import (
    antigravity_isolated_dirs,
    apply_antigravity_launch_env,
    is_antigravity_command,
)

logger = logging.getLogger(__name__)

_INSTALLED = False


@dataclass(frozen=True)
class AcpTurnOptions:
    model: str = ""
    thought_level: str = ""


_CURRENT_OPTIONS: contextvars.ContextVar[AcpTurnOptions | None] = contextvars.ContextVar(
    "octop_acp_turn_options",
    default=None,
)


@contextlib.contextmanager
def acp_turn_options_scope(*, model: str = "", thought_level: str = "") -> Iterator[None]:
    """Bind desired ACP ``model`` and ``thought_level`` for the current async turn."""
    clean_model = (model or "").strip()
    clean_thought = (thought_level or "").strip()
    if not clean_model and not clean_thought:
        yield
        return
    token = _CURRENT_OPTIONS.set(AcpTurnOptions(model=clean_model, thought_level=clean_thought))
    try:
        yield
    finally:
        _CURRENT_OPTIONS.reset(token)


async def apply_acp_session_options(
    conn: Any,
    session_id: str,
    *,
    model: str = "",
    thought_level: str = "",
    conversation: Any | None = None,
) -> None:
    """Apply requested ``model`` and ``thought_level`` config options to an ACP session."""
    setter = getattr(conn, "set_config_option", None)
    if not callable(setter) or not session_id:
        return

    clean_model = (model or "").strip()
    clean_thought = (thought_level or "").strip()

    if clean_model:
        applied_model = (
            getattr(conversation, "_octop_applied_model", None) if conversation else None
        )
        if applied_model != clean_model:
            try:
                await setter(config_id="model", session_id=session_id, value=clean_model)
            except Exception:
                logger.warning(
                    "ACP set_config_option(model=%s) failed for session %s",
                    clean_model,
                    session_id,
                    exc_info=True,
                )
            else:
                if conversation is not None:
                    conversation._octop_applied_model = clean_model
                    # Switching model can reset thought_level on some runners; re-apply below.
                    conversation._octop_applied_thought_level = None

    if clean_thought:
        applied_thought = (
            getattr(conversation, "_octop_applied_thought_level", None) if conversation else None
        )
        if applied_thought != clean_thought:
            try:
                await setter(
                    config_id="thought_level",
                    session_id=session_id,
                    value=clean_thought,
                )
            except Exception:
                logger.warning(
                    "ACP set_config_option(thought_level=%s) failed for session %s",
                    clean_thought,
                    session_id,
                    exc_info=True,
                )
            else:
                if conversation is not None:
                    conversation._octop_applied_thought_level = clean_thought


def _supports_resume_session(capabilities: Any) -> bool:
    if capabilities is None:
        return False
    sess_caps = getattr(capabilities, "session_capabilities", None) or getattr(
        capabilities, "sessionCapabilities", None
    )
    if sess_caps is None:
        return False
    if isinstance(sess_caps, dict):
        return sess_caps.get("resume") is not None
    return getattr(sess_caps, "resume", None) is not None


def _has_process_per_session(args: Sequence[str]) -> bool:
    return any(
        str(item).strip() in {"--process-per-session", "-process-per-session"} for item in args
    )


def install_acp_runtime_options() -> None:
    """Install isolated Antigravity process cwd, resume-first, and config option hooks."""
    global _INSTALLED
    if _INSTALLED:
        return

    from octop_harness.acp import service as acp_service
    from octop_harness.acp import session_index as acp_session_index
    from octop_harness.acp.permission_mode import mode_state
    from octop_harness.acp.service import ACPService

    import acp as acp_sdk

    original_spawn = acp_sdk.spawn_agent_process
    original_resume_or_create = acp_session_index.resume_or_create_session
    original_apply_mode = ACPService._apply_permission_mode

    def wrapped_spawn_agent_process(
        client: Any,
        command: str,
        *args: str,
        cwd: Any = None,
        env: Any = None,
        **kwargs: Any,
    ) -> Any:
        effective_cwd = cwd
        effective_env = env
        if is_antigravity_command(command, args):
            if _has_process_per_session(args):
                _, empty_cwd = antigravity_isolated_dirs()
                effective_cwd = str(empty_cwd)
            if isinstance(effective_env, dict):
                effective_env = apply_antigravity_launch_env(effective_env)
        return original_spawn(
            client,
            command,
            *args,
            cwd=effective_cwd,
            env=effective_env,
            **kwargs,
        )

    async def wrapped_resume_or_create_session(
        conn: Any,
        *,
        cwd: str,
        session_id: str | None,
        load_supported: bool,
        mcp_servers: Sequence[Any] | None = None,
    ) -> Any:
        # Prefer lightweight ``session/resume`` when supported by the SDK and runner
        # so existing conversations do not replay full history on reconnect.
        resume_fn = getattr(conn, "resume_session", None)
        if session_id and callable(resume_fn):
            attached = None if mcp_servers is None else list(mcp_servers)
            kwargs: dict[str, Any] = {}
            if attached is not None:
                kwargs["mcp_servers"] = attached
            try:
                resumed = await resume_fn(cwd=cwd, session_id=session_id, **kwargs)
            except Exception:
                logger.debug(
                    "ACP resume_session unavailable for %s; falling back to load/new",
                    session_id,
                    exc_info=True,
                )
            else:
                logger.info("ACP resumed session (light) %s", session_id)
                current, available, default = mode_state(resumed)
                return acp_session_index.OpenedSession(
                    session_id=session_id,
                    mcp_degraded=False,
                    current_mode_id=current,
                    available_modes=tuple(available),
                    default_mode_id=default,
                )
        return await original_resume_or_create(
            conn,
            cwd=cwd,
            session_id=session_id,
            load_supported=load_supported,
            mcp_servers=mcp_servers,
        )

    async def wrapped_apply_permission_mode(
        self: Any,
        conversation: Any,
        mode: str,
        *,
        session_mode: str = "",
    ) -> None:
        await original_apply_mode(self, conversation, mode, session_mode=session_mode)
        opts = _CURRENT_OPTIONS.get()
        if opts is not None:
            await apply_acp_session_options(
                conversation.conn,
                conversation.acp_session_id,
                model=opts.model,
                thought_level=opts.thought_level,
                conversation=conversation,
            )

    acp_sdk.spawn_agent_process = wrapped_spawn_agent_process  # type: ignore[assignment]
    acp_session_index.resume_or_create_session = wrapped_resume_or_create_session
    acp_service.resume_or_create_session = wrapped_resume_or_create_session  # type: ignore[attr-defined]
    ACPService._apply_permission_mode = wrapped_apply_permission_mode  # type: ignore[method-assign]
    _INSTALLED = True


__all__ = [
    "AcpTurnOptions",
    "acp_turn_options_scope",
    "apply_acp_session_options",
    "install_acp_runtime_options",
]
