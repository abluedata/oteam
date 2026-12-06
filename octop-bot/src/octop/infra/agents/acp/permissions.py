"""Serialize ACP permission requests and recover cancelled or stale waiters.

Cursor can ask for several approvals in one turn (two WebSearch calls, for
example). ``ACPHostedClient`` keeps a single future and a single pending
permission. A second ``request_permission`` replaces that future, the resume
resolves the replacement, and the first request waits forever. The agent then
never finishes the turn, so the chat stops on the preamble.

Additionally, cancelling a chat turn in Octop stops the outer LangGraph stream
without resolving an active ``request_permission`` waiter in ``ACPService``,
leaving every follow-up message in that thread stuck with
``Session ... is waiting for permission``.
"""

from __future__ import annotations

import asyncio
import contextlib
from typing import Any

_INSTALLED = False
_LOCK_ATTR = "_octop_permission_lock"
_CLEANUP_TASKS: dict[tuple[int, str, str], asyncio.Task[Any]] = {}


def _is_conversation_busy(conversation: Any) -> bool:
    """True when an ACP conversation still has an active prompt or pending permission."""
    prompt_task = getattr(conversation, "prompt_task", None)
    if prompt_task is not None and not prompt_task.done():
        return True
    client = getattr(conversation, "client", None)
    return client is not None and getattr(client, "pending_permission", None) is not None


def _abort_pending_permission(client: Any) -> bool:
    """Resolve an active ACP permission future with a cancelled outcome."""
    future = getattr(client, "_permission_future", None)
    if future is not None and not future.done():
        adapter = getattr(client, "_permission_adapter", None)
        if adapter is not None and hasattr(adapter, "cancelled_response"):
            future.set_result(adapter.cancelled_response())
        else:
            future.cancel()
        return True
    return getattr(client, "pending_permission", None) is not None


async def _reset_busy_session(service: Any, thread_id: str, runner: str) -> None:
    """Abort any pending permission or stuck prompt turn for *(thread_id, runner)*."""
    conversation = await service.get_session(thread_id, runner)
    if conversation is None or not _is_conversation_busy(conversation):
        return
    client = getattr(conversation, "client", None)
    if client is not None and _abort_pending_permission(client):
        await asyncio.sleep(0)
    prompt_task = getattr(conversation, "prompt_task", None)
    if prompt_task is not None and not prompt_task.done():
        with contextlib.suppress(Exception):
            await service.cancel_turn(thread_id=thread_id, runner=runner)
    if _is_conversation_busy(conversation):
        prompt_task = getattr(conversation, "prompt_task", None)
        if prompt_task is not None and not prompt_task.done():
            prompt_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await prompt_task
        with contextlib.suppress(Exception):
            await service.close_thread_session(thread_id=thread_id, runner=runner)


def _cleanup_key(service: Any, thread_id: str, runner: str) -> tuple[int, str, str]:
    return (id(service), thread_id, runner)


def _on_cleanup_done(key: tuple[int, str, str], done: asyncio.Task[Any]) -> None:
    if _CLEANUP_TASKS.get(key) is done:
        _CLEANUP_TASKS.pop(key, None)


def cancel_acp_thread(thread_id: str) -> None:
    """Unblock and cancel any active ACP session turn for *thread_id*."""
    if not thread_id:
        return
    from octop_harness.acp import service as acp_service

    services = list(getattr(acp_service, "_services", {}).values())
    if not services:
        return
    try:
        loop: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    for svc in services:
        for (tid, runner), conversation in list(getattr(svc, "_sessions", {}).items()):
            if tid != thread_id or not _is_conversation_busy(conversation):
                continue
            client = getattr(conversation, "client", None)
            if client is not None:
                _abort_pending_permission(client)
            key = _cleanup_key(svc, tid, runner)
            existing = _CLEANUP_TASKS.get(key)
            if (
                loop is not None
                and not loop.is_closed()
                and (existing is None or existing.done())
            ):
                task = loop.create_task(_reset_busy_session(svc, tid, runner))
                _CLEANUP_TASKS[key] = task

                def _clear(done: asyncio.Task[Any], k: tuple[int, str, str] = key) -> None:
                    _on_cleanup_done(k, done)

                task.add_done_callback(_clear)


def install_acp_permission_queue() -> None:
    """Serialize overlapping ``request_permission`` calls and reset stale waiters on new turns."""
    global _INSTALLED
    if _INSTALLED:
        return
    from octop_harness.acp.client import ACPHostedClient
    from octop_harness.acp.service import ACPService

    original = ACPHostedClient.request_permission
    original_run_turn = ACPService.run_turn

    async def request_permission(
        self: Any,
        options: list[Any],
        session_id: str,
        tool_call: Any,
        **kwargs: Any,
    ) -> Any:
        lock = getattr(self, _LOCK_ATTR, None)
        if lock is None:
            lock = asyncio.Lock()
            setattr(self, _LOCK_ATTR, lock)
        async with lock:
            return await original(self, options, session_id, tool_call, **kwargs)

    async def run_turn(
        self: Any,
        *,
        thread_id: str,
        runner: str,
        restart: bool = False,
        **kwargs: Any,
    ) -> dict[str, Any]:
        pending_cleanup = _CLEANUP_TASKS.get(_cleanup_key(self, thread_id, runner))
        if pending_cleanup is not None and not pending_cleanup.done():
            with contextlib.suppress(Exception):
                await pending_cleanup
        if not restart:
            await _reset_busy_session(self, thread_id, runner)
        return await original_run_turn(
            self,
            thread_id=thread_id,
            runner=runner,
            restart=restart,
            **kwargs,
        )

    ACPHostedClient.request_permission = request_permission  # type: ignore[method-assign]
    ACPService.run_turn = run_turn  # type: ignore[method-assign]
    _INSTALLED = True


__all__ = ["cancel_acp_thread", "install_acp_permission_queue"]
