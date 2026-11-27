"""Encrypted LLM configuration, usage ledger integration, and unified AppRuntime/HTTP execution."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import ssl
import time
import urllib.error
import urllib.request
from typing import Any

from octop.infra.crypto.fernet import PURPOSE_SETTINGS, open_text, seal_text
from octop.infra.crypto.sealed_repos import SealedProviderRepo
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.providers import ProviderRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.usage import UsageRepo

from .common import LLM_CONFIG_KEY
from .events import task_event_hub

logger = logging.getLogger(__name__)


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
        row = conn.execute(
            "SELECT value FROM settings WHERE key = ?", (LLM_CONFIG_KEY,)
        ).fetchone()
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
    if cfg.get("enabled") and cfg.get("api_key"):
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


def _compute_token_cost_cents(usage: dict[str, Any]) -> tuple[int, dict[str, int]]:
    prompt_tokens = int(usage.get("prompt_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or 0)
    total_tokens = int(usage.get("total_tokens") or (prompt_tokens + completion_tokens))
    norm_usage = {
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
    }
    if total_tokens <= 0:
        return 0, norm_usage
    if prompt_tokens > 0 or completion_tokens > 0:
        cents = max(1, round((prompt_tokens * 0.2 + completion_tokens * 0.6) / 1000))
    else:
        cents = max(1, round(total_tokens * 0.0003))
    return cents, norm_usage


def _record_ai_team_usage(
    db: DatabasePool,
    *,
    agent_id: str,
    user_id: int,
    group_id: str,
    model: str,
    usage: dict[str, int],
) -> None:
    if usage.get("total_tokens", 0) <= 0:
        return
    with contextlib.suppress(Exception):
        UsageRepo(db).record(
            agent_id=agent_id,
            user_id=user_id,
            input_tokens=int(usage.get("prompt_tokens") or 0),
            output_tokens=int(usage.get("completion_tokens") or 0),
            model=model,
            thread_id=f"ai_team:{group_id}" if group_id else "ai_team",
            source="ai_team",
        )


def _parse_sse_lines(lines: Any) -> tuple[str, dict[str, Any]]:
    """Parse OpenAI-compatible SSE lines into ``(content, usage)``."""
    parts: list[str] = []
    usage: dict[str, Any] = {}
    for raw_line in lines:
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
) -> tuple[str | None, int, str | None, dict[str, int]]:
    """Call the resolved OpenAI-compatible chat completions endpoint with explicit error reporting."""
    eff_timeout = timeout if timeout is not None else _llm_timeout_seconds()
    empty_usage = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    resolved = _resolve_provider_endpoint(db, preferred_model=preferred_model)
    if resolved is None:
        return None, 0, None, empty_usage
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
            "stream": True,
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
            headers = getattr(resp, "headers", None)
            ctype = str(headers.get("Content-Type") or "").lower() if headers else ""
            if "text/event-stream" in ctype:
                content, usage = _parse_sse_lines(resp)
            else:
                raw_text = resp.read().decode("utf-8", errors="ignore")
                if raw_text.lstrip().startswith("data:"):
                    content, usage = _parse_sse_lines(raw_text.splitlines())
                else:
                    data = json.loads(raw_text)
                    choices = data.get("choices") or []
                    if not choices:
                        err = f"模型 {model_name} 未返回有效结果（choices 为空）"
                        logger.warning("ai_team LLM empty choices from %s", url)
                        return None, 0, err, empty_usage
                    content = str(choices[0].get("message", {}).get("content") or "").strip()
                    usage = data.get("usage") or {}
        if not content:
            err = f"模型 {model_name} 返回内容为空"
            logger.warning("ai_team LLM empty content from %s", url)
            return None, 0, err, empty_usage
        if not usage:
            prompt_chars = sum(len(str(m.get("content") or "")) for m in messages)
            usage = {
                "prompt_tokens": max(1, prompt_chars // 3),
                "completion_tokens": max(1, len(content) // 3),
                "total_tokens": max(2, (prompt_chars + len(content)) // 3),
            }
        cost_cents, norm_usage = _compute_token_cost_cents(usage)
        if record_usage is not None:
            _record_ai_team_usage(
                db,
                agent_id=str(record_usage.get("agent_id") or "ai-team"),
                user_id=int(record_usage.get("user_id") or 1),
                group_id=str(record_usage.get("group_id") or ""),
                model=model_name,
                usage=norm_usage,
            )
        return content, cost_cents, None, norm_usage
    except urllib.error.HTTPError as e:
        detail = ""
        with contextlib.suppress(Exception):
            detail = e.read().decode("utf-8", errors="ignore")[:180].strip()
        err = f"模型 {model_name} 调用失败（HTTP {e.code}）：{detail or e.reason}"
        logger.warning("ai_team LLM HTTP error (%s): %s", model_name, err)
        return None, 0, err, empty_usage
    except Exception as exc:
        err = f"模型 {model_name} 调用异常：{exc}"
        logger.warning("ai_team LLM request failed (%s): %s", model_name, exc)
        return None, 0, err, empty_usage


def call_llm_chat(
    db: DatabasePool,
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.4,
    max_tokens: int = 1600,
    timeout: int | None = None,
    preferred_model: str | None = None,
) -> tuple[str | None, int]:
    """Backward-compatible wrapper returning ``(reply_text, cost_cents)``."""
    content, cost_cents, _err, _usage = call_llm_chat_detailed(
        db,
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=timeout,
        preferred_model=preferred_model,
    )
    return content, cost_cents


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


async def execute_role_turn_async(
    db: DatabasePool,
    *,
    runtime: Any | None,
    caller_user: Any | None,
    caller_user_id: int,
    group_id: str,
    agent_id: str,
    role_name: str,
    system_prompt: str,
    user_prompt: str,
    preferred_model: str | None = None,
    max_tokens: int = 1600,
    temperature: float = 0.4,
) -> tuple[str | None, int, str | None, dict[str, int]]:
    """Execute one role turn via native ``AppRuntime`` (octop-harness) when available,
    falling back to OpenAI-compatible HTTP client and deterministic local fallback."""
    empty_usage = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}

    gateway = getattr(runtime, "gateway", None) if runtime is not None else None
    processor = getattr(gateway, "processor", None) if gateway is not None else None
    thread_registry = getattr(gateway, "thread_registry", None) if gateway is not None else None

    if (
        runtime is not None
        and caller_user is not None
        and processor is not None
        and thread_registry is not None
        and await asyncio.to_thread(_agent_exists, db, agent_id)
    ):
        try:
            from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

            channel_type = "ai_team"
            session_key = f"ai_team:{group_id}:{agent_id}:{caller_user.id}"
            thread_id = await thread_registry.get_or_create_by_key(
                session_key=session_key,
                agent_id=agent_id,
                user_id=caller_user.id,
                channel_type=channel_type,
                channel_channel_id="ai-team",
            )
            combined_prompt = f"{system_prompt}\n\n---\n\n{user_prompt}" if system_prompt else user_prompt
            inbound = InboundMessage(
                channel_id="ai-team",
                channel_type=channel_type,
                tenant_id=agent_id,
                channel_subject=ChannelSubject(subject_id=str(caller_user.id)),
                channel_session_id=session_key,
                content=[TextContent(text=combined_prompt)],
                metadata={
                    "thread_id": thread_id,
                    "session_key": session_key,
                    "user_is_admin": bool(getattr(caller_user, "is_admin", False)),
                },
            )
            pieces: list[str] = []
            stream_err: str | None = None
            last_emit = 0.0
            since_ts = int(time.time()) - 1
            async for chunk in processor.iter_turn_chunks(inbound):
                kind = chunk.get("type")
                if kind in {"token", "delta"}:
                    piece = str(chunk.get("content") or chunk.get("text") or "")
                    if piece:
                        pieces.append(piece)
                        now_m = time.monotonic()
                        if now_m - last_emit >= 0.45:
                            task_event_hub.publish(
                                group_id,
                                "draft_delta",
                                {"agent_id": agent_id, "role_name": role_name, "delta_len": len("".join(pieces))},
                            )
                            last_emit = now_m
                elif kind == "error":
                    stream_err = str(chunk.get("message") or "模型执行异常")
            content = "".join(pieces).strip()
            if content and not stream_err:
                usage_row = None
                with contextlib.suppress(Exception), db.connect() as conn:
                    usage_row = conn.execute(
                        "SELECT COALESCE(SUM(input_tokens), 0) AS inp, COALESCE(SUM(output_tokens), 0) AS outp "
                        "FROM usage_log WHERE thread_id = ? AND ts >= ?",
                        (thread_id, since_ts),
                    ).fetchone()
                inp = int(usage_row["inp"] or 0) if usage_row else max(1, len(combined_prompt) // 3)
                outp = int(usage_row["outp"] or 0) if usage_row else max(1, len(content) // 3)
                usage = {
                    "prompt_tokens": inp,
                    "completion_tokens": outp,
                    "total_tokens": inp + outp,
                }
                cost_cents, norm_usage = _compute_token_cost_cents(usage)
                return content, cost_cents, None, norm_usage
            # If runtime failed because provider is unconfigured or errored, try ai_team:llm_config shortcut if configured
            cfg = await asyncio.to_thread(get_llm_config, db, mask_key=False)
            if not cfg.get("enabled"):
                return None, 0, stream_err, empty_usage
        except Exception as exc:
            logger.warning("ai_team native runtime turn failed for %s: %s", agent_id, exc)
            cfg = await asyncio.to_thread(get_llm_config, db, mask_key=False)
            if not cfg.get("enabled"):
                return None, 0, str(exc), empty_usage

    return await asyncio.to_thread(
        call_llm_chat_detailed,
        db,
        [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=temperature,
        max_tokens=max_tokens,
        preferred_model=preferred_model,
        record_usage={"agent_id": agent_id, "user_id": caller_user_id, "group_id": group_id},
    )


def execute_role_turn(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    agent_id: str,
    system_prompt: str,
    user_prompt: str,
    preferred_model: str | None = None,
    max_tokens: int = 1600,
    temperature: float = 0.4,
) -> tuple[str | None, int, str | None, dict[str, int]]:
    """Synchronous role turn helper using ``call_llm_chat_detailed`` and ``usage_log``."""
    return call_llm_chat_detailed(
        db,
        [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=temperature,
        max_tokens=max_tokens,
        preferred_model=preferred_model,
        record_usage={"agent_id": agent_id, "user_id": caller_user_id, "group_id": group_id},
    )
