"""Overlapping ACP permission requests must not drop the earlier waiter."""

from __future__ import annotations

import asyncio

import pytest
from octop_harness.acp.client import ACPHostedClient
from octop_harness.acp.models import ACPRunnerConfig

from octop.infra.agents.acp.permissions import install_acp_permission_queue

_OPTIONS = [
    {"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
    {"optionId": "reject-once", "name": "Reject", "kind": "reject_once"},
]


def _client() -> ACPHostedClient:
    install_acp_permission_queue()
    client = ACPHostedClient(
        runner_name="cursor_cli",
        runner_config=ACPRunnerConfig(command="agent", args=["acp"]),
        cwd=".",
    )

    async def _on_message(_payload: dict[str, object], _is_last: bool) -> None:
        return None

    client.start_prompt(_on_message)
    return client


@pytest.mark.asyncio
async def test_second_permission_waits_until_the_first_is_answered() -> None:
    client = _client()
    first = asyncio.create_task(
        client.request_permission(
            _OPTIONS,
            "session",
            {"title": "Web search: one", "kind": "fetch"},
        )
    )
    await asyncio.sleep(0)
    assert client.pending_permission is not None
    assert client.pending_permission.summary == "Web search: one"

    second = asyncio.create_task(
        client.request_permission(
            _OPTIONS,
            "session",
            {"title": "Web search: two", "kind": "fetch"},
        )
    )
    await asyncio.sleep(0)
    assert client.pending_permission.summary == "Web search: one"
    assert not second.done()

    client.resolve_permission("allow-once")
    first_result = await asyncio.wait_for(first, timeout=1)
    assert getattr(first_result.outcome, "option_id", None) == "allow-once"

    await asyncio.sleep(0)
    assert not second.done()
    assert client.pending_permission is not None
    assert client.pending_permission.summary == "Web search: two"

    client.resolve_permission("allow-once")
    second_result = await asyncio.wait_for(second, timeout=1)
    assert getattr(second_result.outcome, "option_id", None) == "allow-once"


class _FakeStuckConn:
    def __init__(self) -> None:
        self.cancelled_ids: list[str] = []
        self.closed_ids: list[str] = []
        self.prompts = 0

    async def cancel(self, *, session_id: str) -> None:
        self.cancelled_ids.append(session_id)

    async def close_session(self, *, session_id: str) -> None:
        self.closed_ids.append(session_id)

    async def set_session_mode(self, *, session_id: str, mode_id: str) -> None:
        _ = session_id, mode_id

    async def prompt(self, *, session_id: str, prompt: list[object]) -> None:
        _ = session_id, prompt
        self.prompts += 1


async def _make_stuck_session(
    thread_id: str,
    session_id: str,
    *,
    hang_after_abort: bool = False,
):
    from contextlib import AsyncExitStack
    from types import SimpleNamespace

    from octop_harness.acp.models import ACPConfig
    from octop_harness.acp.service import ACPService, _Conversation

    install_acp_permission_queue()
    client = _client()
    waiter = asyncio.create_task(
        client.request_permission(
            _OPTIONS,
            session_id,
            {"title": "Edit file", "kind": "edit"},
        )
    )
    await asyncio.sleep(0)
    assert client.pending_permission is not None

    conn = _FakeStuckConn()

    async def _blocked_prompt() -> None:
        await waiter
        if hang_after_abort:
            await asyncio.sleep(60)

    svc = ACPService(
        config=ACPConfig(
            runners={"antigravity": ACPRunnerConfig(enabled=True, command="agy", args=["acp"])}
        )
    )
    conv = _Conversation(
        thread_id=thread_id,
        runner="antigravity",
        acp_session_id=session_id,
        cwd=".",
        conn=conn,
        process=SimpleNamespace(pid=999999, returncode=None),
        client=client,
        exit_stack=AsyncExitStack(),
        turn_lock=asyncio.Lock(),
        prompt_task=asyncio.create_task(_blocked_prompt()),
    )
    svc._sessions[(thread_id, "antigravity")] = conv
    return svc, client, conn, waiter


@pytest.mark.asyncio
async def test_cancel_acp_thread_unblocks_and_preserves_clean_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from octop_harness.acp import service as acp_service

    from octop.infra.agents.acp.permissions import cancel_acp_thread

    svc, client, conn, waiter = await _make_stuck_session("thr-stuck", "acp-sess-1")
    monkeypatch.setitem(acp_service._services, "test-cancel-cwd", svc)

    cancel_acp_thread("thr-stuck")
    outcome_resp = await asyncio.wait_for(waiter, timeout=1)
    assert getattr(outcome_resp.outcome, "outcome", None) == "cancelled"
    await asyncio.sleep(0.05)
    assert client.pending_permission is None
    # Clean exit after aborting permission must keep the warm session alive.
    assert conn.closed_ids == []
    assert ("thr-stuck", "antigravity") in svc._sessions


@pytest.mark.asyncio
async def test_cancel_then_immediate_run_turn_has_no_race(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from octop_harness.acp import service as acp_service

    from octop.infra.agents.acp.permissions import cancel_acp_thread

    svc, client, conn, _waiter = await _make_stuck_session("thr-race", "acp-sess-2")
    monkeypatch.setitem(acp_service._services, "test-race-cwd", svc)

    async def _noop(*_args: object, **_kwargs: object) -> None:
        return None

    cancel_acp_thread("thr-race")
    result = await svc.run_turn(
        thread_id="thr-race",
        runner="antigravity",
        prompt_blocks=[{"type": "text", "text": "你好"}],
        cwd=".",
        on_message=_noop,
    )
    assert result["status"] == "completed"
    assert conn.prompts == 1
    assert client.pending_permission is None


@pytest.mark.asyncio
async def test_run_turn_clears_stale_pending_permission_without_cancel() -> None:
    svc, client, conn, _waiter = await _make_stuck_session("thr-stale", "acp-sess-3")

    async def _noop(*_args: object, **_kwargs: object) -> None:
        return None

    result = await svc.run_turn(
        thread_id="thr-stale",
        runner="antigravity",
        prompt_blocks=[{"type": "text", "text": "你好"}],
        cwd=".",
        on_message=_noop,
    )
    assert result["status"] == "completed"
    assert conn.prompts == 1
    assert client.pending_permission is None


@pytest.mark.asyncio
async def test_cancel_acp_thread_closes_session_when_prompt_still_hangs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from octop_harness.acp import service as acp_service

    from octop.infra.agents.acp.permissions import _CLEANUP_TASKS, _cleanup_key, cancel_acp_thread

    svc, _client_obj, conn, _waiter = await _make_stuck_session(
        "thr-hang", "acp-sess-4", hang_after_abort=True
    )
    monkeypatch.setitem(acp_service._services, "test-hang-cwd", svc)

    cancel_acp_thread("thr-hang")
    cleanup_task = _CLEANUP_TASKS.get(_cleanup_key(svc, "thr-hang", "antigravity"))
    assert cleanup_task is not None
    await asyncio.wait_for(cleanup_task, timeout=2)
    assert conn.cancelled_ids == ["acp-sess-4"]
    assert conn.closed_ids == ["acp-sess-4"]
    assert ("thr-hang", "antigravity") not in svc._sessions
