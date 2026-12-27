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
import hashlib
from contextvars import ContextVar
from typing import Any, Protocol, cast

_INSTALLED = False
_LOCK_ATTR = "_octop_permission_lock"
_CLEANUP_TASKS: dict[tuple[int, str, str], asyncio.Task[Any]] = {}


class _GuardedClient(Protocol):
    _octop_guarded: bool
    _octop_text_only: bool
    _octop_shared_roots: tuple[str, ...]


def _text_chat_cwd(actor: tuple[str, str], tid: str) -> str:
    # The runner trusts its working directory and persists a session index there.
    # Never point a text chat at the agent's workspace or a shared ACP directory.
    from octop.infra.utils.paths import PathLayout

    key = hashlib.sha256("\0".join((*actor, tid)).encode()).hexdigest()
    directory = PathLayout.from_env().root.resolve() / "acp" / "private-chat" / key
    if directory.resolve() != directory:
        raise ValueError("Unsafe private ACP working directory")
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    return str(directory)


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
            if loop is not None and not loop.is_closed() and (existing is None or existing.done()):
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

    from octop.infra.agents.acp import smart_approval
    from octop.infra.agents.acp.chief_mcp import active_chief_turn, text_chat_actor

    smart_turn: ContextVar[bool] = ContextVar("smart_turn", default=False)
    shared_roots_var: ContextVar[tuple[str, ...]] = ContextVar("shared_roots", default=())
    open_session = ACPService._open_conversation
    apply_mode = ACPService._apply_permission_mode

    async def open_scoped(self: Any, **kwargs: Any) -> Any:
        text_only = text_chat_actor(kwargs.get("thread_id", "")) is not None
        guarded = (smart_turn.get() or text_only) and kwargs["runner"] == "antigravity"
        if guarded:
            kwargs["runner_config"] = smart_approval.guarded_runner(
                kwargs["runner_config"], text_only=text_only
            )
        if kwargs["runner"] == "pi":
            from octop.infra.agents.settings.acp import pi_bridge_argv

            cfg = kwargs["runner_config"]
            guarded = (cfg.command, list(cfg.args)) == pi_bridge_argv()
        session = await open_session(self, **kwargs)
        # Octop adds this session flag to the upstream client at runtime.
        client = cast(_GuardedClient, session.client)
        client._octop_guarded = guarded
        client._octop_text_only = text_only
        client._octop_shared_roots = shared_roots_var.get()
        return session

    async def apply_smart_mode(self: Any, conversation: Any, mode: str, **kwargs: Any) -> None:
        client = conversation.client
        client._octop_smart = False
        client._octop_chief_approval = None
        if getattr(client, "_octop_text_only", False):
            active = active_chief_turn(conversation.thread_id)
            if active and (ctx := active[1].chief_context) and ctx.get("chief_scoped_yolo"):
                from octop.infra.agents.acp.chief_approval import ChiefApproval

                client._octop_chief_approval = ChiefApproval(
                    conversation.acp_session_id, active[1], ctx
                )
        await apply_mode(self, conversation, mode, **kwargs)
        if smart_turn.get():
            expected = "read-only" if conversation.runner == "codex" else "default"
            if mode != "ask" or conversation.current_mode_id != expected:
                raise RuntimeError("Cannot enforce smart approval mode")
            if conversation.runner in {"antigravity", "pi"}:
                if not getattr(client, "_octop_guarded", False):
                    raise RuntimeError("Missing smart approval profile")
                client._octop_smart = not getattr(client, "_octop_text_only", False)

    ACPService._open_conversation = open_scoped  # type: ignore[method-assign]
    ACPService._apply_permission_mode = apply_smart_mode  # type: ignore[method-assign]
    original_update = ACPHostedClient.session_update

    async def session_update(self: Any, session_id: str, update: Any, **kwargs: Any) -> None:
        chief = getattr(self, "_octop_chief_approval", None)
        if chief and chief.session_id == session_id:
            from acp.schema import ToolCallProgress, ToolCallStart

            if isinstance(update, (ToolCallStart, ToolCallProgress)) and update.tool_call_id:
                chief.observe(update.tool_call_id, update)
        await original_update(self, session_id, update, **kwargs)

    ACPHostedClient.session_update = session_update  # type: ignore[method-assign]
    original = ACPHostedClient.request_permission
    original_run_turn = ACPService.run_turn

    async def request_permission(
        self: Any,
        options: list[Any],
        session_id: str,
        tool_call: Any,
        **kwargs: Any,
    ) -> Any:
        from octop.infra.agents.acp.tool_names import permission_with_title

        named_call = permission_with_title(self, tool_call)
        lock = getattr(self, _LOCK_ATTR, None)
        if lock is None:
            lock = asyncio.Lock()
            setattr(self, _LOCK_ATTR, lock)
        async with lock:
            chief = getattr(self, "_octop_chief_approval", None)
            if chief and chief.consume(session_id, tool_call, kwargs.get("is_mcp_tool_approval")):
                adapter = self._permission_adapter
                if not adapter.is_hard_blocked(tool_call):
                    for option in options:
                        if option.kind == "allow_once":
                            return adapter.selected_response(
                                {"optionId": option.option_id, "kind": option.kind}
                            )
            if getattr(self, "_octop_smart", False):
                adapter = self._permission_adapter
                extra_roots = tuple(getattr(self, "_octop_shared_roots", ()) or ())
                if getattr(self, "runner_name", None) == "pi":
                    safe = await asyncio.to_thread(
                        smart_approval.pi_safe_read, tool_call, adapter.cwd
                    )
                else:
                    safe = smart_approval.safe_read(tool_call, adapter.cwd, extra_roots=extra_roots)
                if safe and not adapter.is_hard_blocked(tool_call):
                    suspended = adapter.build_suspended_permission(
                        runner=self.runner_name, tool_call=tool_call, options=options
                    )
                    for option in suspended.options:
                        if option.get("kind") == "allow_once":
                            return adapter.selected_response(option)
            return await original(self, options, session_id, named_call, **kwargs)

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
        enabled = smart_approval.consume(thread_id)
        roots = smart_approval.consume_shared_roots(thread_id)
        actor = text_chat_actor(thread_id)
        if actor:
            kwargs["cwd"] = await asyncio.to_thread(_text_chat_cwd, actor, thread_id)
            roots = ()
        previous = await self.get_session(thread_id, runner)
        if previous and (
            getattr(previous.client, "_octop_text_only", False) != bool(actor)
            or (
                runner == "antigravity"
                and getattr(previous.client, "_octop_guarded", False) != (enabled or bool(actor))
            )
        ):
            # Changing the permission adapter cwd does not re-root a warm runner.
            await self.close_thread_session(thread_id=thread_id, runner=runner)
        token = smart_turn.set(enabled)
        roots_token = shared_roots_var.set(roots)
        try:
            from octop.infra.agents.acp.dispatch_recovery import observe_dispatch

            recovery = observe_dispatch(thread_id, runner, kwargs) if actor else None
            result = await original_run_turn(
                self,
                thread_id=thread_id,
                runner=runner,
                restart=restart,
                **kwargs,
            )
            if recovery:
                await recovery.finish(result)
            return result
        finally:
            shared_roots_var.reset(roots_token)
            smart_turn.reset(token)

    ACPHostedClient.request_permission = request_permission  # type: ignore[method-assign]
    ACPService.run_turn = run_turn  # type: ignore[method-assign]
    _INSTALLED = True


__all__ = ["cancel_acp_thread", "install_acp_permission_queue"]
