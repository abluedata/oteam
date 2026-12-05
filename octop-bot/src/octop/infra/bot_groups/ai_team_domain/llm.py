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

from octop.infra.crypto.fernet import PURPOSE_SETTINGS, open_text, seal_text
from octop.infra.crypto.sealed_repos import SealedProviderRepo
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.providers import ProviderRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.usage import UsageRepo

from .common import DEFAULT_PIPELINE_ROLES, LLM_CONFIG_KEY, _now

logger = logging.getLogger(__name__)


_UNCONFIGURED = "尚未连接可用模型，请先连接模型后再试"


@dataclass(frozen=True)
class LLMCallResult:
    text: str | None
    used_real_llm: bool
    mode: Literal["live", "unconfigured", "error"]
    error: str | None = None


def _seal_api_key(db: DatabasePool, plain_key: str) -> str:
    if not plain_key:
        return ""
    try:
        sealed = seal_text(SecretRepo(db), PURPOSE_SETTINGS, plain_key)
        return sealed or ""
    except Exception:
        return plain_key


def _open_api_key(db: DatabasePool, stored_key: str) -> str:
    if not stored_key:
        return ""
    try:
        opened = open_text(SecretRepo(db), PURPOSE_SETTINGS, stored_key)
        return str(opened or "")
    except Exception:
        return stored_key


def get_llm_config(db: DatabasePool, *, mask_key: bool = False) -> dict[str, Any]:
    with db.connect() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = ?", (LLM_CONFIG_KEY,)).fetchone()
    cfg: dict[str, Any] = {
        "provider_name": "DeepSeek / OpenAI 兼容",
        "base_url": "https://api.deepseek.com/v1",
        "api_key": "",
        "model": "deepseek-chat",
        "enabled": False,
    }
    if row and row["value"]:
        try:
            loaded = json.loads(str(row["value"]))
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except Exception:
            pass
    raw_stored = str(cfg.get("api_key") or "").strip()
    plain_key = _open_api_key(db, raw_stored) if raw_stored else ""
    has_key = bool(plain_key.strip())
    cfg["api_key"] = plain_key
    cfg["has_api_key"] = has_key
    cfg["enabled"] = bool(cfg.get("enabled", False)) and has_key
    try:
        from octop.infra.agents.settings.execution_engine import (
            external_agent_label,
            external_agent_policy_allowed,
            get_execution_engine,
            quick_external_agent_snapshot,
        )
        from octop.infra.db.repos.settings import SettingsRepo
        from octop.infra.db.repos.users import UserRepo

        settings_repo = SettingsRepo(db)
        user_repo = UserRepo(db)
        engine = get_execution_engine(settings_repo)
        if engine.is_external:
            policy_ok = external_agent_policy_allowed(settings_repo, user_repo)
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
    existing = get_llm_config(db, mask_key=False)
    final_key = (
        api_key.strip()
        if api_key is not None and api_key.strip()
        else str(existing.get("api_key") or "")
    )
    sealed_key = _seal_api_key(db, final_key) if final_key else ""
    payload = {
        "provider_name": provider_name.strip() or "OpenAI 兼容模型",
        "base_url": base_url.strip().rstrip("/") or "https://api.deepseek.com/v1",
        "api_key": sealed_key,
        "model": model.strip() or "deepseek-chat",
        "enabled": bool(enabled) and bool(final_key),
    }
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO settings(key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (LLM_CONFIG_KEY, json.dumps(payload, ensure_ascii=False)),
        )
    return get_llm_config(db, mask_key=True)


def _build_ssl_context() -> ssl.SSLContext:
    """Build an SSL context backed by certifi CA bundle when available."""
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def _llm_timeout_seconds() -> int:
    raw = os.environ.get("OCTOP_AI_TEAM_LLM_TIMEOUT", "").strip()
    if raw:
        try:
            return max(15, min(300, int(raw)))
        except ValueError:
            pass
    return 120


def _load_decrypted_providers(db: DatabasePool) -> list[dict[str, Any]]:
    """Load enabled providers with Fernet-decrypted API keys via SealedProviderRepo."""
    try:
        sealed = SealedProviderRepo(ProviderRepo(db), SecretRepo(db))
        rows = sealed.list_all()
        out: list[dict[str, Any]] = []
        for r in rows:
            if not getattr(r, "enabled", 1):
                continue
            out.append(
                {
                    "name": str(r.name or ""),
                    "base_url": str(r.base_url or ""),
                    "api_key": str(r.api_key or ""),
                    "models_json": r.models_json,
                    "extra_json": r.extra_json,
                }
            )
        return out
    except Exception:
        try:
            with db.connect() as conn:
                raw_rows = conn.execute(
                    "SELECT name, base_url, api_key, models_json, extra_json, enabled "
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


def _resolve_provider_endpoint(
    db: DatabasePool, *, preferred_model: str | None = None
) -> tuple[str, str, str] | None:
    """Resolve ``(base_url, api_key, model)`` following the priority chain."""
    prov_rows = _load_decrypted_providers(db)
    try:
        with db.connect() as conn:
            active_row = conn.execute(
                "SELECT value FROM settings WHERE key IN ('active_model', 'default_model') LIMIT 1"
            ).fetchone()
    except Exception:
        active_row = None

    def _provider_models(raw: Any, *, enabled_only: bool = False) -> list[str]:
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

    def _match_model_ref(ref: str) -> tuple[str, str, str] | None:
        cleaned = ref.strip()
        if not cleaned:
            return None
        prov_hint, sep, model_name = cleaned.partition("/")
        for p in prov_rows:
            base = str(p["base_url"] or "").strip()
            key = str(p["api_key"] or "").strip()
            if not base or not key:
                continue
            pname = str(p["name"] or "")
            models = _provider_models(p["models_json"])
            if sep and pname == prov_hint and model_name:
                return base, key, model_name
            if cleaned in models:
                return base, key, cleaned
        return None

    if preferred_model:
        hit = _match_model_ref(preferred_model)
        if hit:
            return hit

    if active_row and active_row["value"]:
        hit = _match_model_ref(str(active_row["value"]))
        if hit:
            return hit

    cfg = get_llm_config(db, mask_key=False)
    if cfg.get("enabled") and all(
        str(cfg.get(key) or "").strip() for key in ("base_url", "api_key", "model")
    ):
        return str(cfg["base_url"]), str(cfg["api_key"]), str(cfg["model"])

    for p in prov_rows:
        if not _is_chat_provider(p.get("extra_json")):
            continue
        base = str(p["base_url"] or "").strip()
        key = str(p["api_key"] or "").strip()
        if not base or not key:
            continue
        enabled_models = _provider_models(p["models_json"], enabled_only=True)
        if not enabled_models:
            enabled_models = _provider_models(p["models_json"], enabled_only=False)
        if enabled_models:
            return base, key, enabled_models[0]

    return None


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
    record_usage: dict[str, Any] | None = None,
    on_delta: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
) -> LLMCallResult:
    """Call the resolved OpenAI-compatible chat completions endpoint with explicit error reporting."""
    if cancel_event is not None and cancel_event.is_set():
        return LLMCallResult(None, False, "error", "任务已暂停")
    eff_timeout = timeout if timeout is not None else _llm_timeout_seconds()
    resolved = _resolve_provider_endpoint(db, preferred_model=preferred_model)
    if resolved is None:
        return LLMCallResult(
            text=None, used_real_llm=False, mode="unconfigured", error=_UNCONFIGURED
        )
    raw_url, api_key, model_name = resolved
    url = raw_url.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = url + "/chat/completions"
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
            "Authorization": f"Bearer {api_key}",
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
            err = f"模型 {model_name} 返回内容为空"
            logger.warning("ai_team LLM empty content from %s", url)
            return LLMCallResult(None, False, "error", err)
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
    cfg = get_llm_config(db, mask_key=False)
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
        runtime is not None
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
