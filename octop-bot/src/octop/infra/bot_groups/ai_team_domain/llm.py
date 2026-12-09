"""Encrypted LLM configuration, usage ledger integration, and unified AppRuntime/HTTP execution."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import ssl
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.usage import UsageRepo

from .common import (
    DEFAULT_PIPELINE_ROLES,
    LLM_CONFIG_KEY,
    AiTeamInputError,
    _now,
    seal_setting_secret,
)
from .llm_resolver import (
    LEGACY_LLM_PROVIDER,
    UNCONFIGURED_LLM_MESSAGE,
    ResolvedApiEndpoint,
    read_raw_legacy_llm_config,
    resolve_provider_endpoint,
    resolve_strict_api_model,
)

logger = logging.getLogger(__name__)

_UNCONFIGURED = UNCONFIGURED_LLM_MESSAGE
_resolve_provider_endpoint = resolve_provider_endpoint


@dataclass(frozen=True)
class LLMCallResult:
    text: str | None
    used_real_llm: bool
    mode: Literal["live", "unconfigured", "error"]
    error: str | None = None


def get_llm_config(db: DatabasePool, *, mask_key: bool = False) -> dict[str, Any]:
    cfg = read_raw_legacy_llm_config(db)
    plain_key = str(cfg.get("api_key") or "")
    has_key = bool(cfg.get("has_api_key"))
    try:
        from octop.infra.agents.settings.execution_engine import (
            external_agent_label,
            external_agent_policy_allowed,
            get_execution_engine,
            quick_external_agent_snapshot,
        )
        from octop.infra.db.repos.users import UserRepo

        settings_repo = SettingsRepo(db)
        engine = get_execution_engine(settings_repo)
        if engine.is_external:
            policy_ok = external_agent_policy_allowed(settings_repo, UserRepo(db))
            snap = quick_external_agent_snapshot(engine.runner)
            ext_ready = bool(policy_ok and snap.get("status") in {"ready", "installed"})
            label = external_agent_label(engine.runner)
            cfg["execution_engine"] = {
                "kind": "external_agent",
                "runner": engine.runner,
                "label": label,
                "ready": ext_ready,
                "policy_allowed": policy_ok,
                "status": snap.get("status") or "installed",
            }
            if ext_ready:
                cfg["enabled"] = True
                cfg["provider_name"] = label
                cfg["model"] = label
        else:
            cfg["execution_engine"] = {
                "kind": "model",
                "runner": "",
                "label": "",
                "ready": bool(cfg["enabled"]),
                "policy_allowed": True,
                "status": "ready" if cfg["enabled"] else "unconfigured",
            }
    except Exception:
        pass
    if mask_key and has_key:
        cfg["api_key_masked"] = (
            plain_key[:4] + "****" + plain_key[-4:] if len(plain_key) > 10 else "****"
        )
        cfg["api_key"] = ""
    return cfg


def save_llm_config(
    db: DatabasePool,
    *,
    base_url: str,
    model: str,
    api_key: str | None = None,
    provider_name: str = "DeepSeek / OpenAI 兼容",
    enabled: bool = True,
) -> dict[str, Any]:
    existing = read_raw_legacy_llm_config(db)
    final_key = (
        api_key.strip()
        if api_key is not None and api_key.strip()
        else str(existing.get("api_key") or "")
    )
    sealed_key = seal_setting_secret(db, final_key) if final_key else ""
    payload = {
        "provider_name": provider_name.strip() or "OpenAI 兼容模型",
        "base_url": base_url.strip().rstrip("/") or "https://api.deepseek.com/v1",
        "api_key": sealed_key,
        "model": model.strip() or "deepseek-chat",
        "enabled": bool(enabled) and bool(final_key),
    }
    SettingsRepo(db).set(LLM_CONFIG_KEY, json.dumps(payload, ensure_ascii=False))
    return get_llm_config(db, mask_key=True)


def _build_ssl_context() -> ssl.SSLContext:
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def _llm_timeout_seconds() -> int:
    raw = os.environ.get("OCTOP_AI_TEAM_LLM_TIMEOUT", "").strip()
    if raw:
        with contextlib.suppress(ValueError):
            return max(15, min(300, int(raw)))
    return 120


def _record_ai_team_usage(
    db: DatabasePool,
    *,
    agent_id: str,
    user_id: int,
    group_id: str,
    model: str,
    usage: dict[str, Any],
) -> None:
    input_tokens = int(usage.get("prompt_tokens") or 0)
    output_tokens = int(usage.get("completion_tokens") or 0)
    if input_tokens + output_tokens <= 0:
        return
    try:
        preset = next(
            (role for role in DEFAULT_PIPELINE_ROLES if role["agent_id"] == agent_id), None
        )
        if preset is not None:
            with db.transaction() as conn:
                now = _now()
                conn.execute(
                    "INSERT INTO agents(agent_id, name, enabled, created_at, updated_at) "
                    "VALUES (?, ?, 0, ?, ?) ON CONFLICT(agent_id) DO NOTHING",
                    (agent_id, preset["name"], now, now),
                )
        UsageRepo(db).record(
            agent_id=agent_id,
            user_id=user_id,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            model=model,
            thread_id=f"ai_team:{group_id}" if group_id else "ai_team",
            source="ai_team",
        )
    except Exception:
        logger.exception("Could not record model usage for AI team role %s", agent_id)


def _parse_sse_lines(
    lines: Any,
    on_delta: Callable[[str], None] | None = None,
    *,
    cancel_event: threading.Event | None = None,
) -> tuple[str, dict[str, Any]]:
    """Parse OpenAI-compatible SSE lines into ``(content, usage)``."""
    parts: list[str] = []
    usage: dict[str, Any] = {}
    for raw_line in lines:
        if cancel_event is not None and cancel_event.is_set():
            break
        line = (
            raw_line.decode("utf-8", errors="ignore")
            if isinstance(raw_line, (bytes, bytearray))
            else str(raw_line)
        ).strip()
        if not line or line.startswith(":") or not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if payload == "[DONE]":
            break
        try:
            evt = json.loads(payload)
        except Exception:
            continue
        if isinstance(evt, dict):
            if isinstance(evt.get("usage"), dict) and evt["usage"]:
                usage = evt["usage"]
            choices = evt.get("choices") or []
            if choices and isinstance(choices[0], dict):
                c0 = choices[0]
                delta = c0.get("delta") or {}
                piece = (
                    delta.get("content")
                    if isinstance(delta, dict) and delta.get("content") is not None
                    else (c0.get("message") or {}).get("content")
                )
                if isinstance(piece, str) and piece:
                    parts.append(piece)
                    if on_delta is not None and (cancel_event is None or not cancel_event.is_set()):
                        on_delta(piece)
    return "".join(parts).strip(), usage


def call_llm_chat_detailed(
    db: DatabasePool,
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.4,
    max_tokens: int = 1600,
    timeout: int | None = None,
    preferred_model: str | None = None,
    pinned_provider: str | None = None,
    record_usage: dict[str, Any] | None = None,
    on_delta: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
) -> LLMCallResult:
    """Call the resolved OpenAI-compatible chat completions endpoint with explicit error reporting."""
    if cancel_event is not None and cancel_event.is_set():
        return LLMCallResult(None, False, "error", "任务已暂停")
    eff_timeout = timeout if timeout is not None else _llm_timeout_seconds()
    try:
        ep = resolve_strict_api_model(
            db,
            preferred_model=preferred_model,
            pinned_provider=pinned_provider,
            explicit_model=bool(pinned_provider),
        )
    except AiTeamInputError as exc:
        if exc.message == _UNCONFIGURED:
            return LLMCallResult(None, False, "unconfigured", _UNCONFIGURED)
        return LLMCallResult(None, False, "error", exc.message)

    url = ep.base_url.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = url + "/chat/completions"
    model_name = ep.model_name
    req_body = json.dumps(
        {
            "model": model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": on_delta is not None,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=req_body,
        headers={
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json",
            "Authorization": f"Bearer {ep.api_key}",
            "User-Agent": "OctopBot-AiTeam/1.0",
        },
        method="POST",
    )
    try:
        content = ""
        usage: dict[str, Any] = {}
        with urllib.request.urlopen(req, timeout=eff_timeout, context=_build_ssl_context()) as resp:
            close_resp = getattr(resp, "close", None)
            remove_hook = (
                register_cancel_hook(close_resp)
                if callable(close_resp) and register_cancel_hook is not None
                else None
            )
            try:
                if cancel_event is not None and cancel_event.is_set():
                    return LLMCallResult(None, False, "error", "任务已暂停")
                headers = getattr(resp, "headers", None)
                ctype = str(headers.get("Content-Type") or "").lower() if headers else ""
                first = (
                    resp.readline()
                    if "text/event-stream" in ctype and hasattr(resp, "readline")
                    else b""
                )
                if (
                    first
                    and not first.lstrip().startswith(b"{")
                    and "application/json" not in ctype
                ):
                    from itertools import chain

                    content, usage = _parse_sse_lines(
                        chain((first,), resp), on_delta, cancel_event=cancel_event
                    )
                else:
                    raw_text = (first + resp.read()).decode("utf-8", errors="ignore")
                    if cancel_event is not None and cancel_event.is_set():
                        return LLMCallResult(None, False, "error", "任务已暂停")
                    if raw_text.lstrip().startswith(("data:", ":")):
                        content, usage = _parse_sse_lines(
                            raw_text.splitlines(), on_delta, cancel_event=cancel_event
                        )
                    else:
                        data = json.loads(raw_text)
                        choices = data.get("choices") or []
                        if not choices:
                            return LLMCallResult(
                                None, False, "error", "模型未返回有效结果，请检查模型配置后重试"
                            )
                        content = str(choices[0].get("message", {}).get("content") or "").strip()
                        usage = data.get("usage") or {}
                        if (
                            content
                            and on_delta is not None
                            and (cancel_event is None or not cancel_event.is_set())
                        ):
                            on_delta(content)
            finally:
                if remove_hook is not None:
                    remove_hook()
        if cancel_event is not None and cancel_event.is_set():
            return LLMCallResult(None, False, "error", "任务已暂停")
        if not content:
            logger.warning("ai_team LLM empty content from %s", url)
            return LLMCallResult(None, False, "error", f"模型 {model_name} 返回内容为空")
        if not usage:
            prompt_chars = sum(len(str(m.get("content") or "")) for m in messages)
            usage = {
                "prompt_tokens": max(1, prompt_chars // 3),
                "completion_tokens": max(1, len(content) // 3),
                "total_tokens": max(2, (prompt_chars + len(content)) // 3),
            }
        if record_usage is not None:
            _record_ai_team_usage(
                db,
                agent_id=str(record_usage.get("agent_id") or "ai-team"),
                user_id=int(record_usage.get("user_id") or 1),
                group_id=str(record_usage.get("group_id") or ""),
                model=model_name,
                usage=usage,
            )
        return LLMCallResult(content, True, "live")
    except urllib.error.HTTPError as exc:
        if cancel_event is not None and cancel_event.is_set():
            return LLMCallResult(None, False, "error", "任务已暂停")
        logger.warning("ai_team LLM HTTP error: %s", exc.code)
        return LLMCallResult(
            None, False, "error", f"模型请求失败（HTTP {exc.code}），请检查模型配置后重试"
        )
    except TimeoutError:
        if cancel_event is not None and cancel_event.is_set():
            return LLMCallResult(None, False, "error", "任务已暂停")
        return LLMCallResult(None, False, "error", "模型响应超时，请稍后重试")
    except Exception as exc:
        if cancel_event is not None and cancel_event.is_set():
            return LLMCallResult(None, False, "error", "任务已暂停")
        logger.warning("ai_team LLM request failed: %s", type(exc).__name__)
        return LLMCallResult(None, False, "error", "模型调用失败，请检查模型配置和网络后重试")


def test_llm_connection(
    db: DatabasePool,
    *,
    base_url: str | None = None,
    model: str | None = None,
    api_key: str | None = None,
) -> dict[str, Any]:
    cfg = read_raw_legacy_llm_config(db)
    use_key = (api_key or "").strip() or str(cfg.get("api_key") or "").strip()
    use_base = (base_url or "").strip() or str(cfg.get("base_url") or "https://api.deepseek.com/v1")
    use_model = (model or "").strip() or str(cfg.get("model") or "deepseek-chat")
    if not use_key:
        return {"ok": False, "message": "尚未填写 API Key"}
    url = use_base.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = url + "/chat/completions"
    req_body = json.dumps(
        {
            "model": use_model,
            "messages": [{"role": "user", "content": "请回复：连接成功"}],
            "max_tokens": 32,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=req_body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {use_key}",
            "User-Agent": "OctopBot-AiTeam/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20, context=_build_ssl_context()) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        text = str((data.get("choices") or [{}])[0].get("message", {}).get("content") or "").strip()
        if not text:
            return {"ok": False, "message": "模型返回内容为空，请检查当前模型配置"}
        return {"ok": True, "message": f"模型 {use_model} 连接成功：{text[:60]}"}
    except urllib.error.HTTPError as e:
        detail = ""
        with contextlib.suppress(Exception):
            detail = e.read().decode("utf-8", errors="ignore")[:200]
        return {"ok": False, "message": f"HTTP {e.code} 错误：{detail or e.reason}"}
    except Exception as exc:
        return {"ok": False, "message": f"连接失败：{exc}"}


def _agent_exists(db: DatabasePool, agent_id: str) -> bool:
    try:
        with db.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM agents WHERE agent_id = ? AND COALESCE(enabled, 1) = 1 LIMIT 1",
                (agent_id,),
            ).fetchone()
        return row is not None
    except Exception:
        return False


async def call_llm_chat_async(
    db: DatabasePool,
    messages: list[dict[str, str]],
    *,
    runtime: Any | None = None,
    caller_user: Any | None = None,
    caller_user_id: int | None = None,
    group_id: str = "",
    agent_id: str = "",
    preferred_model: str | None = None,
    pinned_provider: str | None = None,
    bypass_gateway: bool = False,
    max_tokens: int = 1600,
    temperature: float = 0.4,
    on_delta: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
) -> LLMCallResult:
    if cancel_event is not None and cancel_event.is_set():
        raise asyncio.CancelledError
    gateway = getattr(runtime, "gateway", None)
    processor = getattr(gateway, "processor", None)
    registry = getattr(gateway, "thread_registry", None)
    if (
        not bypass_gateway
        and pinned_provider is None
        and runtime is not None
        and caller_user_id is not None
        and processor is not None
        and registry is not None
        and await asyncio.to_thread(_agent_exists, db, agent_id)
    ):
        try:
            from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

            session_key = f"ai_team:{group_id}:{agent_id}:{caller_user_id}"
            thread_id = await registry.get_or_create_by_key(
                session_key=session_key,
                agent_id=agent_id,
                user_id=caller_user_id,
                channel_type="ai_team",
                channel_channel_id="ai-team",
            )
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError
            inbound = InboundMessage(
                channel_id="ai-team",
                channel_type="dashboard",
                tenant_id=agent_id,
                channel_subject=ChannelSubject(subject_id=str(caller_user_id)),
                channel_session_id=session_key,
                content=[TextContent(text="\n\n".join(m["content"] for m in messages))],
                metadata={
                    "thread_id": thread_id,
                    "session_key": session_key,
                    "user_is_admin": bool(getattr(caller_user, "is_admin", False)),
                    "mcp_servers": [],
                    "knowledge_base_ids": [],
                },
            )
            cancel_fn = getattr(processor, "cancel_agent_stream", None)
            remove_hook = (
                register_cancel_hook(lambda: cancel_fn(agent_id, thread_id))
                if callable(cancel_fn) and register_cancel_hook is not None
                else None
            )
            pieces: list[str] = []
            stream = processor.iter_turn_chunks(inbound)
            try:
                async for chunk in stream:
                    if cancel_event is not None and cancel_event.is_set():
                        break
                    if chunk.get("type") == "error":
                        return LLMCallResult(
                            None, False, "error", "模型执行失败，请检查模型配置后重试"
                        )
                    if chunk.get("type") in {"token", "delta"}:
                        piece = str(chunk.get("content") or chunk.get("text") or "")
                        if piece:
                            pieces.append(piece)
                            if on_delta is not None and (
                                cancel_event is None or not cancel_event.is_set()
                            ):
                                on_delta(piece)
            finally:
                if remove_hook is not None:
                    remove_hook()
                aclose = getattr(stream, "aclose", None)
                if callable(aclose):
                    with contextlib.suppress(Exception):
                        await aclose()
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError
            content = "".join(pieces).strip()
            if content:
                return LLMCallResult(content, True, "live")
            return LLMCallResult(None, False, "error", "模型返回内容为空，请重试")
        except asyncio.CancelledError:
            raise
        except Exception:
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError from None
            logger.exception("ai_team native runtime turn failed for %s", agent_id)
            return LLMCallResult(None, False, "error", "模型执行失败，请检查模型配置后重试")

    result = await asyncio.to_thread(
        call_llm_chat_detailed,
        db,
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        preferred_model=preferred_model,
        pinned_provider=pinned_provider,
        record_usage=(
            {"agent_id": agent_id, "user_id": caller_user_id, "group_id": group_id}
            if agent_id and caller_user_id is not None
            else None
        ),
        on_delta=on_delta,
        cancel_event=cancel_event,
        register_cancel_hook=register_cancel_hook,
    )
    if cancel_event is not None and cancel_event.is_set():
        raise asyncio.CancelledError
    return result


__all__ = [
    "LEGACY_LLM_PROVIDER",
    "LLMCallResult",
    "ResolvedApiEndpoint",
    "call_llm_chat_async",
    "call_llm_chat_detailed",
    "get_llm_config",
    "resolve_strict_api_model",
    "save_llm_config",
    "test_llm_connection",
]
