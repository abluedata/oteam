"""Run one AI Team pipeline stage directly through an unmodified local ACP external agent.

Enforces stage-scoped permission boundaries via ``external_stage_policy``:
- ``planning`` / ``checking``: strictly read-only tool allowlist (rejects unknown,
  mutating, or out-of-workspace tools regardless of ``set_session_mode`` support).
- ``executing``: auto-approves workspace-scoped reads, writes, and verification
  commands inside the isolated ``TaskWorkspace.work_dir``.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from octop.infra.agents.settings.acp_host import _kill_process
from octop.infra.agents.settings.execution_engine import (
    _classify_account_error,
    detect_external_error_reply,
    external_agent_label,
    external_runner_config_for,
)

from .external_stage_policy import (
    DENIED_FALLBACK_PROMPT,
    EXECUTE_SESSION_MODE,
    READONLY_SESSION_MODE,
    READONLY_STAGE_NOTE,
    StageKind,
    apply_stage_session_options,
    build_safe_stage_env,
    describe_tool_call,
    is_stage_tool_allowed,
    pick_permission_option,
)

logger = logging.getLogger(__name__)

_STAGE_TIMEOUT_S = 600.0


@dataclass(frozen=True)
class ExternalStageResult:
    text: str | None
    ok: bool
    error_code: str = ""
    error_message: str = ""
    session_id: str = ""
    tool_events: int = 0


def _extract_text(content: Any) -> str:
    if hasattr(content, "text") and isinstance(getattr(content, "text", None), str):
        return str(content.text)
    if isinstance(content, list):
        return "".join(_extract_text(item) for item in content)
    if isinstance(content, dict) and content.get("type") == "text":
        return str(content.get("text") or "")
    return ""


class _TeamStageAcpClient:
    """Minimal ACP client that enforces stage permissions and streams progress to AI Team SSE."""

    def __init__(
        self,
        *,
        stage: StageKind,
        workspace: Path,
        on_delta: Callable[[str], None] | None,
        on_event: Callable[[str, dict[str, Any]], None] | None,
    ) -> None:
        self._stage = stage
        self._workspace = workspace
        self._on_delta = on_delta
        self._on_event = on_event
        self.text = ""
        self.tool_events = 0
        self.denied_reasons: list[str] = []
        self._thought_buf = ""
        self._last_thought_emit = 0.0
        self._last_thought_len = 0

    def on_connect(self, conn: Any) -> None:
        _ = conn

    async def request_permission(self, *_args: Any, **kwargs: Any) -> Any:
        from acp.schema import AllowedOutcome, DeniedOutcome, RequestPermissionResponse

        tool_call = kwargs.get("tool_call") or (_args[1] if len(_args) >= 2 else None)
        options = kwargs.get("options") or (_args[2] if len(_args) >= 3 else None)
        title = str(getattr(tool_call, "title", None) or "")
        kind = str(getattr(tool_call, "kind", None) or "").lower()
        raw_input = getattr(tool_call, "raw_input", None) or getattr(tool_call, "rawInput", None)

        allowed, reason = is_stage_tool_allowed(
            self._stage, title, kind, raw_input, self._workspace
        )
        if not allowed:
            self.denied_reasons.append(reason)
            if reason == "outside_workspace" and self._on_event is not None:
                self._on_event(
                    "permission_blocked",
                    {"stage": self._stage, "title": title[:160]},
                )

        option_id = pick_permission_option(options, allow=allowed)
        if option_id:
            return RequestPermissionResponse(
                outcome=AllowedOutcome(outcome="selected", option_id=option_id)
            )
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))

    async def session_update(self, *_args: Any, **kwargs: Any) -> None:
        update = kwargs.get("update")
        if update is None and len(_args) >= 2:
            update = _args[1]
        if update is None:
            return
        type_name = type(update).__name__
        if type_name == "AgentMessageChunk":
            piece = _extract_text(getattr(update, "content", None))
            if piece:
                if not self.text or not piece.startswith(self.text):
                    self.text += piece
                    delta = piece
                else:
                    delta = piece[len(self.text) :]
                    self.text = piece
                if delta and not detect_external_error_reply(self.text):
                    if self._on_delta is not None:
                        self._on_delta(delta)
                    elif self._stage == "planning" and self._on_event is not None:
                        self._on_event(
                            "stage_delta",
                            {"stage": self._stage, "delta": delta},
                        )
            return
        if type_name == "AgentThoughtChunk":
            piece = _extract_text(getattr(update, "content", None))
            if piece:
                if not self._thought_buf or not piece.startswith(self._thought_buf):
                    self._thought_buf += piece
                else:
                    self._thought_buf = piece
                if len(self._thought_buf) > 1200:
                    self._thought_buf = self._thought_buf[-1200:]
                now = time.monotonic()
                if self._on_event is not None and (
                    self._last_thought_emit == 0.0
                    or now - self._last_thought_emit >= 0.35
                    or len(self._thought_buf) - self._last_thought_len >= 80
                ):
                    self._last_thought_emit = now
                    self._last_thought_len = len(self._thought_buf)
                    snippet = " ".join(self._thought_buf[-260:].split())
                    if snippet:
                        self._on_event(
                            "thinking_progress",
                            {"stage": self._stage, "text": snippet},
                        )
            return
        if type_name in {"ToolCallStart", "ToolCallProgress"} or hasattr(update, "tool_call_id"):
            self.tool_events += 1
            status = str(getattr(update, "status", None) or "running")
            title = describe_tool_call(update)
            event_name = "tool_finished" if status in {"completed", "failed"} else "tool_progress"
            if self._on_event is not None:
                self._on_event(
                    event_name,
                    {
                        "stage": self._stage,
                        "call_id": str(getattr(update, "tool_call_id", "") or ""),
                        "title": title,
                        "kind": str(getattr(update, "kind", None) or ""),
                        "status": status,
                    },
                )

    async def write_text_file(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    async def read_text_file(self, *_args: Any, **_kwargs: Any) -> dict[str, str]:
        return {"content": ""}

    async def create_terminal(self, *_args: Any, **_kwargs: Any) -> dict[str, str]:
        return {"terminalId": ""}

    async def terminal_output(self, *_args: Any, **_kwargs: Any) -> dict[str, str]:
        return {"output": "", "truncated": "false"}

    async def release_terminal(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    async def wait_for_terminal_exit(self, *_args: Any, **_kwargs: Any) -> dict[str, int]:
        return {"exitCode": 0}

    async def kill_terminal(self, *_args: Any, **_kwargs: Any) -> None:
        return None

    async def ext_method(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        _ = method, params
        return {}

    async def ext_notification(self, method: str, params: dict[str, Any]) -> None:
        _ = method, params


_MODEL_UNAVAILABLE_SIGNALS = (
    "plan model not specified",
    "must specify a valid model",
    "model not specified",
    "failed to get model config",
    "model not found",
    "invalid model",
)


def _classify_external_error_code(raw: str) -> str:
    lower = (raw or "").lower()
    if any(sig in lower for sig in _MODEL_UNAVAILABLE_SIGNALS):
        return "external_model_unavailable"
    status, _ = _classify_account_error(raw)
    return {
        "auth_required": "external_auth_required",
        "quota_limited": "external_quota_limited",
        "network_error": "external_network_error",
        "protocol_error": "external_execution_failed",
    }.get(status, "external_execution_failed")


def _friendly_external_error(runner: str, code: str, *, detail: str = "") -> str:
    label = external_agent_label(runner)
    mapping = {
        "external_binary_missing": f"本机未检测到 {label} 命令行，请先在「模型配置 → 本地 → 外部智能体」检查安装状态。",
        "external_auth_required": f"{label} 尚未在本机完成登录，请先在「模型配置 → 本地 → 外部智能体」查看登录指引并完成登录。",
        "external_quota_limited": f"{label} 当前账号额度受限或触发限流，请稍后重试或切换常规模型。",
        "external_network_error": f"{label} 网络连接异常或响应超时，请稍后重试。",
        "external_model_unavailable": f"{label} 未获取到可用模型，请检查网络或代理连接，或在角色引擎设置中更换模型后重试。",
        "external_policy_blocked": "当前多人服务器环境未开放全局外部智能体接管，请联系管理员确认后开启。",
    }
    base = mapping.get(
        code,
        f"{label} 执行失败，请在「模型配置 → 本地 → 外部智能体」检测状态后重试。",
    )
    clean_detail = " ".join((detail or "").split())[:160]
    if clean_detail:
        return f"{base.rstrip('。')}（原因：{clean_detail}）。"
    return base


async def run_external_agent_stage(
    *,
    runner: str,
    stage: StageKind,
    cwd: Path,
    prompt: str,
    model: str = "",
    thought_level: str = "",
    strict_options: bool = False,
    on_delta: Callable[[str], None] | None = None,
    on_event: Callable[[str, dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
    timeout_s: float = _STAGE_TIMEOUT_S,
) -> ExternalStageResult:
    """Execute one AI Team pipeline stage in *cwd* via the configured external ACP runner."""

    def _is_cancelled() -> bool:
        return cancel_event is not None and cancel_event.is_set()

    if _is_cancelled():
        raise asyncio.CancelledError

    try:
        cfg = external_runner_config_for(runner)
    except Exception:
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code="external_binary_missing",
            error_message=_friendly_external_error(runner, "external_binary_missing"),
        )

    from acp import PROTOCOL_VERSION, spawn_agent_process
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    from octop.infra.agents.settings.antigravity_launch import (
        antigravity_isolated_dirs,
        apply_antigravity_launch_env,
        is_antigravity_command,
    )

    client = _TeamStageAcpClient(
        stage=stage,
        workspace=cwd,
        on_delta=on_delta,
        on_event=on_event,
    )
    proc_env = await asyncio.to_thread(build_safe_stage_env, cfg.env)
    process_args = list(cfg.args)
    if runner == "pi":
        process_args.extend(["--profile", "team-write" if stage == "executing" else "team-read"])
    process_cwd = str(cwd)
    if runner == "antigravity" or is_antigravity_command(cfg.command, cfg.args):
        _, empty_cwd = antigravity_isolated_dirs()
        process_cwd = str(empty_cwd)
        proc_env = apply_antigravity_launch_env(proc_env)

    pid_box: list[int] = []
    remove_hook: Callable[[], None] | None = None

    def _cancel_proc() -> None:
        if pid_box:
            with contextlib.suppress(Exception):
                _kill_process(pid_box[0])

    if register_cancel_hook is not None:
        remove_hook = register_cancel_hook(_cancel_proc)

    session_id = ""
    try:
        if on_event is not None:
            label = external_agent_label(runner)
            engine_label = f"{label} ({model})" if model else label
            on_event(
                "engine_started",
                {
                    "runner": runner,
                    "engine_kind": "external",
                    "engine_label": engine_label,
                    "model": model,
                    "stage": stage,
                    "cwd": str(cwd),
                },
            )
        async with asyncio.timeout(timeout_s):
            async with spawn_agent_process(
                cast(Any, client),
                cfg.command,
                *process_args,
                cwd=process_cwd,
                env=proc_env,
            ) as (conn, process):
                pid = getattr(process, "pid", None)
                if isinstance(pid, int):
                    pid_box.append(pid)
                try:
                    initialized = await conn.initialize(
                        protocol_version=PROTOCOL_VERSION,
                        client_capabilities=ClientCapabilities(),
                        client_info=Implementation(name="octop-ai-team", version="0.1.0"),
                    )
                    if getattr(initialized, "protocol_version", None) != PROTOCOL_VERSION:
                        return ExternalStageResult(
                            text=None,
                            ok=False,
                            error_code="external_execution_failed",
                            error_message=_friendly_external_error(
                                runner, "external_execution_failed"
                            ),
                        )
                    session = await conn.new_session(cwd=str(cwd))
                    session_id = str(getattr(session, "session_id", "") or "")
                    if model or thought_level:
                        opt_err = await apply_stage_session_options(
                            conn,
                            session_id,
                            runner=runner,
                            model=model,
                            thought_level=thought_level,
                            session=session,
                            strict=strict_options,
                        )
                        if opt_err is not None:
                            return ExternalStageResult(
                                text=None,
                                ok=False,
                                error_code="external_model_unavailable",
                                error_message=_friendly_external_error(
                                    runner, "external_model_unavailable", detail=opt_err
                                ),
                                session_id=session_id,
                            )
                    readonly = stage in {"planning", "checking"}
                    mode_id = (
                        READONLY_SESSION_MODE.get(runner)
                        if readonly
                        else EXECUTE_SESSION_MODE.get(runner)
                    )
                    if mode_id and hasattr(conn, "set_session_mode"):
                        try:
                            await conn.set_session_mode(session_id=session_id, mode_id=mode_id)
                        except Exception as exc:
                            logger.debug(
                                "ACP set_session_mode(%s) unsupported/failed on %s (client guard remains active): %s",
                                mode_id,
                                runner,
                                exc,
                            )
                    effective_prompt = f"{READONLY_STAGE_NOTE}\n\n{prompt}" if readonly else prompt
                    await conn.prompt(
                        session_id=session_id,
                        prompt=[TextContentBlock(type="text", text=effective_prompt)],
                    )
                    if not client.text.strip() and client.denied_reasons and not _is_cancelled():
                        await conn.prompt(
                            session_id=session_id,
                            prompt=[TextContentBlock(type="text", text=DENIED_FALLBACK_PROMPT)],
                        )
                finally:
                    if pid_box and getattr(process, "returncode", None) is None:
                        with contextlib.suppress(Exception):
                            _kill_process(pid_box[0])

        if _is_cancelled():
            raise asyncio.CancelledError

        final_text = client.text.strip()
        detected_error = detect_external_error_reply(final_text)
        if detected_error is not None:
            err_code = _classify_external_error_code(detected_error)
            logger.warning(
                "AI Team external stage returned error text runner=%s stage=%s code=%s err=%s",
                runner,
                stage,
                err_code,
                detected_error[:240],
            )
            return ExternalStageResult(
                text=None,
                ok=False,
                error_code=err_code,
                error_message=_friendly_external_error(runner, err_code, detail=detected_error),
                session_id=session_id,
                tool_events=client.tool_events,
            )
        if not final_text and stage != "executing":
            logger.warning(
                "AI Team external stage returned empty output runner=%s stage=%s tools=%d denied=%s",
                runner,
                stage,
                client.tool_events,
                client.denied_reasons,
            )
            return ExternalStageResult(
                text=None,
                ok=False,
                error_code="external_execution_failed",
                error_message=_friendly_external_error(runner, "external_execution_failed"),
                session_id=session_id,
                tool_events=client.tool_events,
            )
        return ExternalStageResult(
            text=final_text or "已完成工作区执行。",
            ok=True,
            session_id=session_id,
            tool_events=client.tool_events,
        )
    except asyncio.CancelledError:
        _cancel_proc()
        raise
    except FileNotFoundError:
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code="external_binary_missing",
            error_message=_friendly_external_error(runner, "external_binary_missing"),
        )
    except TimeoutError:
        _cancel_proc()
        if _is_cancelled():
            raise asyncio.CancelledError from None
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code="external_network_error",
            error_message=_friendly_external_error(runner, "external_network_error"),
        )
    except Exception as exc:
        _cancel_proc()
        if _is_cancelled():
            raise asyncio.CancelledError from None
        code = getattr(exc, "code", None)
        raw = f"[code {code}] {exc}" if code is not None else str(exc)
        err_code = _classify_external_error_code(raw)
        logger.warning(
            "AI Team external stage failed runner=%s stage=%s err=%s", runner, stage, raw[:240]
        )
        return ExternalStageResult(
            text=None,
            ok=False,
            error_code=err_code,
            error_message=_friendly_external_error(runner, err_code, detail=raw),
            session_id=session_id,
            tool_events=client.tool_events,
        )
    finally:
        if remove_hook is not None:
            remove_hook()


__all__ = [
    "ExternalStageResult",
    "StageKind",
    "is_stage_tool_allowed",
    "run_external_agent_stage",
]
