"""Dashboard HITL resume SSE must persist follow-up approvals in the pending store."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from octop.api.routers.chat.routes import iter_dashboard_hitl_resume_sse
from octop.infra.gateway.hitl.coordinator import HitlChannelCoordinator


@pytest.mark.parametrize("drop", ["disconnect", "write_error", "connected", "next_turn"])
async def test_approved_progress_finishes_once_on_refresh_and_only_invalidates_history(
    monkeypatch, drop
):
    from fastapi import Request

    from octop.api.routers.chat import history, routes
    from octop.api.routers.chat.models import HitlResumeBody
    from octop.infra.gateway.ws import ws_channel

    row = SimpleNamespace(contributed=False, user_id=9)
    monkeypatch.setattr(history, "_require_thread", lambda *_: row)
    drained = AsyncMock()
    monkeypatch.setattr(ws_channel, "resume_parked_steers", drained)
    hitl = HitlChannelCoordinator()
    record = hitl.store.register(
        thread_id="private",
        agent_id="expert",
        user_id=9,
        session_key="sk",
        channel_type="dashboard",
        action_requests=[{"name": "octop_bot_progress", "args": {}}],
        review_configs=None,
    )
    first = asyncio.Event()
    observed = asyncio.Event()
    steps = []

    async def resume(**kwargs):
        steps.append("approved")
        yield {"type": "tool_result", "output": "private choice"}
        await observed.wait()
        await asyncio.sleep(0)
        steps.append("saved")
        steer.get_state.return_value = (
            SimpleNamespace(turn_id="other") if drop == "next_turn" else None
        )
        yield {"type": "done"}

    notify = AsyncMock()
    end = AsyncMock()
    steer = MagicMock()
    steer.get_state.return_value = SimpleNamespace(
        turn_id="original", user_id=9, phase="hitl_paused", queue=[]
    )
    gateway = SimpleNamespace(
        processor=SimpleNamespace(hitl_coordinator=hitl, iter_hitl_resume_chunks=resume),
        ws_hub=SimpleNamespace(
            push_to_user=notify, push_to_thread=end, is_turn_active=lambda _: False
        ),
        steer=steer,
    )
    server = SimpleNamespace(app_runtime=SimpleNamespace(gateway=gateway))
    spec = "2.4" if drop == "write_error" else "2.3"
    scope = {"type": "http", "headers": [], "asgi": {"spec_version": spec}}

    async def receive():
        await first.wait()
        if drop in ("disconnect", "next_turn"):
            observed.set()
            return {"type": "http.disconnect"}
        await asyncio.Event().wait()

    async def send(message):
        if not message.get("body"):
            return
        first.set()
        if drop == "write_error":
            observed.set()
            raise OSError("client closed")
        if drop == "connected":
            observed.set()

    body = HitlResumeBody(
        thread_id="private", pending_id=record.pending_id, decisions=[{"type": "approve"}]
    )
    response = await routes.resume_hitl(
        "expert", body, Request(scope, receive=receive), user=SimpleNamespace(id=9), server=server
    )
    await asyncio.wait_for(response(scope, receive, send), 2)
    assert steps == ["approved", "saved"] and record.status == "approved"
    drained.assert_awaited_once()
    if drop in ("connected", "next_turn"):
        end.assert_not_awaited()
    else:
        end.assert_awaited_once_with("private", {"type": "turn.ended", "turn_id": "original"})
    if drop == "connected":
        notify.assert_not_awaited()
    else:
        notify.assert_awaited_once_with(
            9,
            {
                "type": "dashboard_push",
                "refresh_only": True,
                "agent_id": "expert",
                "thread_id": "private",
            },
        )


def _parse_sse_chunks(raw: str) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    for block in raw.split("\n\n"):
        if not block.strip():
            continue
        data_line = next(
            (line[6:] for line in block.split("\n") if line.startswith("data: ")),
            None,
        )
        if data_line is None:
            continue
        chunks.append(json.loads(data_line))
    return chunks


@pytest.mark.asyncio
async def test_dashboard_hitl_resume_registers_followup_hitl_required() -> None:
    async def _resume(*_args: object, **_kwargs: object):
        yield {"type": "token", "content": "ok"}
        yield {
            "type": "hitl_required",
            "request": {
                "action_requests": [
                    {"name": "execute", "args": {"command": "ls -la /private/etc"}},
                ],
                "review_configs": [
                    {"action_name": "execute", "allowed_decisions": ["approve", "reject"]},
                ],
            },
        }

    processor = MagicMock()
    processor.iter_hitl_resume_chunks = _resume
    hitl = HitlChannelCoordinator()
    first = hitl.store.register(
        thread_id="thr-follow",
        agent_id="agent-1",
        user_id=1,
        session_key="agent-1:dashboard:1:dm",
        channel_type="dashboard",
        action_requests=[{"name": "execute", "args": {"command": "ls -la /etc"}}],
        review_configs=None,
    )

    frames: list[str] = []
    async for frame in iter_dashboard_hitl_resume_sse(
        server=object(),
        processor=processor,
        hitl_coordinator=hitl,
        agent_id="agent-1",
        thread_id="thr-follow",
        user_id=1,
        decisions=[{"type": "approve"}],
        pending=first,
        session_key="agent-1:dashboard:1:dm",
        channel_type="dashboard",
        locale="zh",
        is_disconnected=AsyncMock(return_value=False),
    ):
        frames.append(frame)

    chunks = _parse_sse_chunks("".join(frames))
    hitl_chunks = [c for c in chunks if c.get("type") == "hitl_required"]
    assert hitl_chunks
    assert chunks[-1] == {"type": "done", "hitl_paused": True}

    followup = hitl.store.resolve_pending_for_thread(
        "thr-follow",
        agent_id="agent-1",
        user_id=1,
    )
    assert followup is not None
    assert hitl_chunks[0]["request"]["pending_id"] == followup.pending_id
    assert followup.pending_id != first.pending_id
    assert followup.action_requests[0]["args"]["command"] == "ls -la /private/etc"
    assert hitl.store.get(first.pending_id) is not None
    assert hitl.store.get(first.pending_id).status == "approved"  # type: ignore[union-attr]


@pytest.mark.asyncio
async def test_dashboard_hitl_resume_wakes_team_member_without_host_resume() -> None:
    from types import SimpleNamespace

    hitl = HitlChannelCoordinator()
    pending = hitl.store.register(
        thread_id="thr-room",
        agent_id="host",
        user_id=1,
        session_key="host:dashboard:1:dm",
        channel_type="dashboard",
        action_requests=[{"name": "execute", "args": {"command": "df"}}],
        review_configs=None,
    )
    pending.resume_agent_id = "member"
    pending.resume_thread_id = "thr-room~member"
    delivered: dict[str, object] = {}

    def deliver(pending_id: str, decisions: list[dict[str, str]]) -> bool:
        delivered["id"] = pending_id
        delivered["decisions"] = decisions
        return True

    processor = SimpleNamespace(teams=SimpleNamespace(deliver_member_hitl=deliver))
    frames: list[str] = []
    async for frame in iter_dashboard_hitl_resume_sse(
        server=object(),
        processor=processor,
        hitl_coordinator=hitl,
        agent_id="host",
        thread_id="thr-room",
        user_id=1,
        decisions=[{"type": "approve"}],
        pending=pending,
        session_key="host:dashboard:1:dm",
        channel_type="dashboard",
        locale="zh",
        is_disconnected=AsyncMock(return_value=False),
    ):
        frames.append(frame)

    chunks = _parse_sse_chunks("".join(frames))
    assert chunks == [{"type": "done", "team_member_continuing": True}]
    assert delivered == {"id": pending.pending_id, "decisions": [{"type": "approve"}]}
    assert hitl.store.get(pending.pending_id) is not None
    assert hitl.store.get(pending.pending_id).status == "approved"  # type: ignore[union-attr]


@pytest.mark.asyncio
async def test_dashboard_hitl_resume_expires_when_member_job_is_gone() -> None:
    from types import SimpleNamespace

    hitl = HitlChannelCoordinator()
    pending = hitl.store.register(
        thread_id="thr-room",
        agent_id="host",
        user_id=1,
        session_key="host:dashboard:1:dm",
        channel_type="dashboard",
        action_requests=[{"name": "execute", "args": {}}],
        review_configs=None,
    )
    pending.resume_agent_id = "member"
    pending.resume_thread_id = "thr-room~member"
    processor = SimpleNamespace(
        teams=SimpleNamespace(deliver_member_hitl=lambda *_args, **_kwargs: False)
    )
    frames: list[str] = []
    async for frame in iter_dashboard_hitl_resume_sse(
        server=object(),
        processor=processor,
        hitl_coordinator=hitl,
        agent_id="host",
        thread_id="thr-room",
        user_id=1,
        decisions=[{"type": "reject"}],
        pending=pending,
        session_key="host:dashboard:1:dm",
        channel_type="dashboard",
        locale="en",
        is_disconnected=AsyncMock(return_value=False),
    ):
        frames.append(frame)

    chunks = _parse_sse_chunks("".join(frames))
    assert chunks[0]["type"] == "error"
    assert "expired" in chunks[0]["message"].lower()
    assert hitl.store.get(pending.pending_id) is not None
    assert hitl.store.get(pending.pending_id).status == "expired"  # type: ignore[union-attr]


@pytest.mark.asyncio
async def test_dashboard_hitl_resume_registers_without_prior_pending() -> None:
    async def _resume(*_args: object, **_kwargs: object):
        yield {
            "type": "hitl_required",
            "request": {
                "action_requests": [{"name": "execute", "args": {"command": "echo hi"}}],
            },
        }

    processor = MagicMock()
    processor.iter_hitl_resume_chunks = _resume
    hitl = HitlChannelCoordinator()

    async for _ in iter_dashboard_hitl_resume_sse(
        server=object(),
        processor=processor,
        hitl_coordinator=hitl,
        agent_id="agent-1",
        thread_id="thr-orphan",
        user_id=9,
        decisions=[{"type": "approve"}],
        pending=None,
        session_key="sk-orphan",
        channel_type="dashboard",
        locale="en",
        is_disconnected=AsyncMock(return_value=False),
    ):
        pass

    pending = hitl.store.resolve_pending_for_thread(
        "thr-orphan",
        agent_id="agent-1",
        user_id=9,
    )
    assert pending is not None
    assert pending.action_requests[0]["args"]["command"] == "echo hi"


@pytest.mark.asyncio
async def test_dashboard_hitl_resume_finishes_after_client_disconnect() -> None:
    completed = False

    async def _resume(*_args: object, **_kwargs: object):
        nonlocal completed
        yield {"type": "token", "content": "hidden after disconnect"}
        completed = True

    processor = MagicMock()
    processor.iter_hitl_resume_chunks = _resume
    hitl = HitlChannelCoordinator()

    frames = [
        frame
        async for frame in iter_dashboard_hitl_resume_sse(
            server=object(),
            processor=processor,
            hitl_coordinator=hitl,
            agent_id="agent-1",
            thread_id="thr-disconnected",
            user_id=9,
            decisions=[{"type": "respond", "message": "answer"}],
            pending=None,
            session_key="sk-disconnected",
            channel_type="dashboard",
            locale="en",
            is_disconnected=AsyncMock(return_value=True),
        )
    ]

    assert completed is True
    assert frames == []


@pytest.mark.asyncio
async def test_dashboard_hitl_resume_marks_pending_resolved_when_stream_errors() -> None:
    async def _resume(*_args: object, **_kwargs: object):
        raise RuntimeError("stream died")
        yield {}  # pragma: no cover

    processor = MagicMock()
    processor.iter_hitl_resume_chunks = _resume
    hitl = HitlChannelCoordinator()
    first = hitl.store.register(
        thread_id="thr-err",
        agent_id="agent-1",
        user_id=1,
        session_key="sk-err",
        channel_type="dashboard",
        action_requests=[{"name": "ask_user_question", "args": {"questions": []}}],
        review_configs=None,
    )

    frames: list[str] = []
    async for frame in iter_dashboard_hitl_resume_sse(
        server=object(),
        processor=processor,
        hitl_coordinator=hitl,
        agent_id="agent-1",
        thread_id="thr-err",
        user_id=1,
        decisions=[{"type": "respond", "message": "ok"}],
        pending=first,
        session_key="sk-err",
        channel_type="dashboard",
        locale="zh",
        is_disconnected=AsyncMock(return_value=False),
    ):
        frames.append(frame)

    chunks = _parse_sse_chunks("".join(frames))
    assert any(c.get("type") == "error" for c in chunks)
    resolved = hitl.store.get(first.pending_id)
    assert resolved is not None
    assert resolved.status == "expired"
    assert hitl.store.resolve_pending_for_thread("thr-err", agent_id="agent-1", user_id=1) is None
