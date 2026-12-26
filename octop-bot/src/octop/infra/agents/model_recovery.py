"""Host policy for resuming a failed model step through the native Harness protocol."""

from __future__ import annotations

import hashlib
import json
import random
from typing import TYPE_CHECKING, Any

from langgraph.errors import GraphRecursionError

from octop.infra.agents.providers.health import (
    ModelHealthRegistry,
    provider_status,
    transient_model_failure,
)
from octop.infra.agents.settings.runtime_limits import resolve_model_retry

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager


def model_scope(req: dict[str, Any]) -> str:
    # The signature is a guard, never a source of authority. Every request
    # is rebuilt with the current user's permissions and resource policies.
    scope = {
        k: req.get(k)
        for k in (
            "agent_id",
            "thread_id",
            "user",
            "allowed_tools",
            "skills",
            "mcp_servers",
            "conversation_mode",
        )
    }
    opts = req.get("configurable") or {}
    scope["knowledge_base_ids"] = opts.get("knowledge_base_ids")
    scope["octop_bot_browser"] = bool(opts.get("octop_bot_browser"))
    scope["visible_knowledge"] = [item["id"] for item in opts.get("knowledge_base_catalog", [])]
    scope["user_is_admin"] = bool(opts.get("user_is_admin"))
    return hashlib.sha256(json.dumps(scope, sort_keys=True, default=str).encode()).hexdigest()


def recovery_options(
    manager: AgentManager,
    agent_id: str,
    req: dict[str, Any],
    state: dict[str, Any],
    health: ModelHealthRegistry,
) -> dict[str, Any]:
    manual = state.pop("resume_checkpoint", None)
    agent = manager.get_agent(agent_id)
    protocol = getattr(agent, "protocol", None)
    row = manager.get_row(agent_id)
    if (
        getattr(protocol, "supports_model_resume", False) is not True
        or manager.effective_managed_runner(row)
        or getattr(row, "kind", None) == "team"
    ):
        if manual:
            raise ValueError("Cannot resume this agent")
        return {}
    state["recursion_limit"] = req.get("recursion_limit") or 9999
    cfg = manager.get_config(agent_id)
    retry = resolve_model_retry(cfg)
    attempts = cfg.get("turn_resume_max_attempts")
    maximum = min(10, max(0, attempts)) if isinstance(attempts, int) else 0
    fingerprint = model_scope(req)
    opts = req.get("configurable") or {}
    state.update(scope=fingerprint, maximum=maximum)
    state.pop("checkpoint", None)
    if manual and state.pop("resume_scope", None) != fingerprint:
        raise ValueError("Turn resources changed, cannot resume")
    automatic = opts.get("octop_auto_route") is True
    ref = str(req.get("model") or opts.get("model") or "")

    def decide(exc: Exception, checkpoint: dict[str, Any]) -> float | None:
        transient = transient_model_failure(exc)
        if isinstance(exc, GraphRecursionError) or transient:
            state["checkpoint"] = checkpoint
        count = int(state.get("count", 0))
        if not transient or count >= maximum or state.get("sent_partial") or state.get("stopped"):
            return None
        state["interruption"] = provider_status(exc) or type(exc).__name__
        delay = min(retry.max_delay, retry.initial_delay * 2**count) * random.uniform(0.8, 1.0)
        return float(max(delay, health.retry_after(ref) if automatic else 0.0))

    return {"on_model_failure": decide, "resume_checkpoint": manual}
