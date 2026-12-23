"""Save the file changes produced by a chat turn under its final assistant message."""

from __future__ import annotations

import asyncio
import inspect
import logging
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from octop.infra.history.projection import TurnHistoryTracker

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager

logger = logging.getLogger(__name__)


def call_capture_api(fn: Any, thread_id: str) -> Any:
    """Call a harness capture hook, honoring its arity.

    The hook lives in the external harness package; inspect its signature
    instead of catching TypeError around the call, which would also trap
    unrelated TypeErrors and double-drain the buffer.
    """
    params: Mapping[str, inspect.Parameter] | None
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        params = None
    call_mode = "scopeless"
    if params is not None:
        for param in params.values():
            if param.kind is inspect.Parameter.VAR_POSITIONAL:
                call_mode = "positional"
                break
            if param.name == "thread_id" and param.kind is not inspect.Parameter.VAR_KEYWORD:
                call_mode = (
                    "keyword" if param.kind is inspect.Parameter.KEYWORD_ONLY else "positional"
                )
                break
    if call_mode == "positional":
        return fn(thread_id)
    if call_mode == "keyword":
        return fn(thread_id=thread_id)
    logger.debug(
        "harness capture hook has no thread_id parameter; calling scopeless for thread=%s",
        thread_id,
    )
    return fn()


async def record_file_checkpoints(
    agent_manager: AgentManager, agent_id: str, thread_id: str, tracker: TurnHistoryTracker
) -> None:
    """Drain harness write checkpoints and persist them for this turn.

    Best-effort: checkpoint capture must never fail a successful turn.
    """
    try:
        agent = agent_manager.get_agent(agent_id)
        pop = getattr(agent, "pop_file_changes", None)
        if pop is None:
            return
        changes = call_capture_api(pop, thread_id)
        if not changes:
            return
        # tracker.inputs yields ThreadMessageInput rows, not LangChain
        # messages; the key is the last assistant-role projection row id.
        message_id = None
        for m in reversed(tracker.inputs):
            role = getattr(m, "role", None)
            if role in ("human", "user"):
                # Reversed scan: past the user row is the previous turn.
                break
            if role in ("ai", "assistant") and getattr(m, "message_id", None):
                message_id = m.message_id
                break
        if not message_id:
            return
        from octop.infra.agents.file_checkpoints import save_checkpoints

        workspace = agent_manager.resolve_workspace_dir(agent_id)
        await asyncio.to_thread(
            save_checkpoints,
            workspace,
            thread_id,
            message_id,
            changes,
        )
    except Exception:
        logger.warning(
            "failed to persist file checkpoints for agent=%s thread=%s",
            agent_id,
            thread_id,
            exc_info=True,
        )
