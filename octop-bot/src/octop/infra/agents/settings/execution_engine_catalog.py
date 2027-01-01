"""Models, catalog extraction/persistence, and error heuristics for external execution engines."""

from __future__ import annotations

import contextlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Literal, get_args

ACTIVE_EXECUTION_ENGINE_KEY = "active_execution_engine"
MULTI_USER_EXTERNAL_AGENTS_KEY = "external_agents_multi_user_allowed"
EXTERNAL_AGENT_CATALOG_KEY_PREFIX = "external_agent_catalog:"

ExecutionEngineKind = Literal["model", "external_agent"]
ExternalAgentId = Literal["codex", "antigravity", "pi"]
ProbeStatus = Literal[
    "ready",
    "installed",
    "auth_required",
    "quota_limited",
    "binary_missing",
    "node_missing",
    "adapter_timeout",
    "account_timeout",
    "protocol_error",
    "network_error",
]
AccountErrorStatus = Literal[
    "adapter_timeout",
    "account_timeout",
    "auth_required",
    "quota_limited",
    "network_error",
    "protocol_error",
]

SUPPORTED_EXTERNAL_AGENTS: tuple[ExternalAgentId, ...] = get_args(ExternalAgentId)
_SUPPORTED_SET = frozenset(SUPPORTED_EXTERNAL_AGENTS)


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
    status: ProbeStatus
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
    account_verified_at: int = 0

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
            "account_verified_at": self.account_verified_at,
        }


def is_supported_external_agent(runner: str | None) -> bool:
    return isinstance(runner, str) and runner.strip() in _SUPPORTED_SET


def external_agent_label(runner: str) -> str:
    return {"codex": "Codex", "antigravity": "Antigravity", "pi": "Pi"}.get(
        runner.strip(), runner.strip()
    )


def external_agent_login_steps(runner: str, *, locale: str = "zh") -> list[str]:
    en = locale.lower().startswith("en")
    key = runner.strip()
    if key == "pi":
        if en:
            return [
                "Run `pi` on the machine hosting Oteam and use `/login` to connect a provider.",
                "Choose a model with `/model`, then return here and check availability.",
            ]
        return [
            "在运行 Oteam 的机器上启动 `pi`，输入 `/login` 登录模型供应商。",
            "通过 `/model` 选择可用模型，返回这里检测是否可用。",
        ]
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
    "user location is not supported for the api use",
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
    "failed_precondition (code 400): user location is not supported",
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
    if cleaned.lower().rstrip(".") == "connection closed":
        return cleaned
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
            for sig in (
                "i/o timeout",
                "timed out",
                "deadline exceeded",
                "connection refused",
                "eof",
            )
        ):
            return compact[:240]
    return None


def classify_account_error(raw_error: str) -> tuple[AccountErrorStatus, str]:
    lower = (raw_error or "").lower()
    if lower == "timed out waiting for acp":
        return "adapter_timeout", "adapter_timeout"
    if lower == "timed out waiting for reply":
        return "account_timeout", "account_timeout"
    if (
        "-32000" in lower
        or "authentication required" in lower
        or "no api key found" in lower
        or "invalid api key" in lower
        or "no models available" in lower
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


def extract_option_items(raw_options: Any) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    if not isinstance(raw_options, list):
        return out
    for entry in raw_options:
        nested = (
            entry.get("options") if isinstance(entry, dict) else getattr(entry, "options", None)
        )
        if isinstance(nested, list):
            for sub in extract_option_items(nested):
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


def _model_limit(runner: str) -> int:
    # A single Pi CLI can expose models from several configured providers.
    return 1024 if runner == "pi" else 20


def extract_session_catalog(session: Any) -> dict[str, Any]:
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
            items = extract_option_items(raw_entries)
            if category == "model" or opt_id == "model":
                if isinstance(cur_val, str) and cur_val.strip() and not default_model:
                    default_model = cur_val.strip()
                if not model_options and items:
                    model_options = items
            elif category == "thought_level" or opt_id == "thought_level":
                if isinstance(opt_id, str) and opt_id.strip() and not thought_level_config_id:
                    thought_level_config_id = opt_id.strip()
                if isinstance(cur_val, str) and cur_val.strip() and not default_thought_level:
                    default_thought_level = cur_val.strip()
                if not thought_level_options and items:
                    thought_level_options = items[:10]

    metadata = getattr(session, "field_meta", None)
    limit = _model_limit(metadata.get("oteamRunner", "") if isinstance(metadata, dict) else "")
    if len(model_options) > limit:
        current = next(
            (item for item in model_options[limit:] if item["id"] == default_model), None
        )
        model_options = [*model_options[: limit - 1], current] if current else model_options[:limit]
    return {
        "available_models": [item["id"] for item in model_options],
        "model_options": model_options,
        "thought_level_options": thought_level_options,
        "default_model": default_model,
        "default_thought_level": default_thought_level,
        "thought_level_config_id": thought_level_config_id,
    }


def extract_session_models(session: Any) -> list[str]:
    return list(extract_session_catalog(session)["available_models"])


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
    limit = _model_limit(clean)
    payload = {
        "available_models": list(catalog.get("available_models") or [])[:limit],
        "model_options": [
            {"id": str(item["id"]), "name": str(item.get("name") or item["id"])}
            for item in (catalog.get("model_options") or [])
            if isinstance(item, dict) and item.get("id")
        ][:limit],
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
    limit = _model_limit(clean)
    model_options = [
        {"id": str(item["id"]), "name": str(item.get("name") or item["id"])}
        for item in (parsed.get("model_options") or [])
        if isinstance(item, dict) and item.get("id")
    ][:limit]
    available = [str(m) for m in (parsed.get("available_models") or []) if isinstance(m, str)][
        :limit
    ]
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


def probe_status_summary(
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
        "adapter_timeout": f"{label} 适配器安装或启动超时。请检查主机上的适配器是否已安装，再重新检测。",
        "account_timeout": f"{label} 已启动，但账号验证超时。请稍后重新检测。",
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
        "adapter_timeout": f"{label} adapter installation or startup timed out. Check the adapter installation on the host and retry.",
        "account_timeout": f"{label} started, but account verification timed out. Try again later.",
        "protocol_error": f"Could not start {label}. Update to the latest version and check again.",
    }
    return (en_map if en else zh_map).get(status, "")


__all__ = [
    "ACTIVE_EXECUTION_ENGINE_KEY",
    "EXTERNAL_AGENT_CATALOG_KEY_PREFIX",
    "MULTI_USER_EXTERNAL_AGENTS_KEY",
    "SUPPORTED_EXTERNAL_AGENTS",
    "AccountErrorStatus",
    "ActiveExecutionEngine",
    "ExecutionEngineKind",
    "ExternalAgentId",
    "ExternalAgentProbeResult",
    "ProbeStatus",
    "classify_account_error",
    "detect_external_error_reply",
    "external_agent_label",
    "external_agent_login_steps",
    "extract_option_items",
    "extract_session_catalog",
    "extract_session_models",
    "is_supported_external_agent",
    "load_external_agent_catalog",
    "probe_status_summary",
    "save_external_agent_catalog",
]
