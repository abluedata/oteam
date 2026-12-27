"""Recovery must preserve private dispatch identity and revalidate access."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from octop.infra.agents.model_recovery import model_scope, recovery_options
from octop.infra.gateway.process.turn import ChatTurn, ChatTurns, ResumeRejected, resumable_result


def _request():
    return {
        "agent_id": "chief",
        "thread_id": "thread",
        "user": 7,
        "skills": ["draft"],
        "allowed_tools": ["write_file"],
        "mcp_servers": ["docs"],
        "conversation_mode": "default",
        "configurable": {
            "knowledge_base_ids": ["base"],
            "knowledge_base_catalog": [{"id": "base"}],
            "user_is_admin": True,
            "octop_bot_browser": True,
        },
    }


def _failed_thread():
    request = _request()
    personal = {"message_id": "instruction", "text": "create a task"}
    request["configurable"]["personal_request"] = personal
    turn = ChatTurn("prior", "chief", "thread", 7, None)
    turn.bind_dashboard(
        request,
        {
            "_turn_id": "prior",
            "octop_bot_browser": True,
            "_needs_vision": True,
            "hitl_policy": "all",
            "conversation_mode": "default",
        },
        False,
    )
    turn.recovery.update(scope=model_scope(request), checkpoint={"id": "private"})
    turn.finish(TimeoutError())
    assert turn.result["_options"] == {"bot_browser": True}
    assert turn.result["_needs_vision"]
    assert "private" not in json.dumps(turn.event())
    assert "instruction" not in json.dumps(turn.event())
    return SimpleNamespace(agent_id="chief", user_id=7, last_turn_json=turn.encode())


@pytest.mark.parametrize(
    ("agent", "user", "expected"),
    [
        ("someone", 7, "prior"),
        ("chief", 9, "prior"),
        ("chief", 7, "stale"),
        ("chief", 7, ""),
    ],
)
def test_resume_identity(agent, user, expected):
    assert resumable_result(_failed_thread(), agent, user, expected) is None


@pytest.mark.parametrize(
    "key",
    [
        "skills",
        "allowed_tools",
        "mcp_servers",
        "conversation_mode",
        "knowledge_base_ids",
        "knowledge_base_catalog",
        "user_is_admin",
        "octop_bot_browser",
    ],
)
async def test_reject_changed_scope_before_consuming_checkpoint(key):
    registry = Mock()
    registry.get_thread.return_value = _failed_thread()
    turns = ChatTurns(registry, None, AsyncMock())
    request = _request()
    (request if key in request else request["configurable"]).pop(key)
    with pytest.raises(ResumeRejected):
        await turns.begin("chief", "thread", 7, resume="prior", request=request)
    registry.save_turn.assert_not_called()
    assert not turns.active


@pytest.mark.parametrize("field", ["owner_id", "chief_id", "thread_id"])
async def test_resume_rejects_private_snapshot_from_another_conversation(field):
    thread = _failed_thread()
    previous = json.loads(thread.last_turn_json)
    previous["_personal_request"].update(
        version=2, owner_id=7, chief_id="chief", thread_id="thread"
    )
    previous["_personal_request"][field] = "foreign"
    thread.last_turn_json = json.dumps(previous)
    registry = Mock()
    registry.get_thread.return_value = thread
    turns = ChatTurns(registry, None, AsyncMock())
    with pytest.raises(ResumeRejected):
        await turns.begin("chief", "thread", 7, resume="prior", request=_request())
    registry.save_turn.assert_not_called()
    assert not turns.active


async def test_resume_uses_original_delegation_key_and_no_new_message():
    registry = Mock()
    registry.get_thread.return_value = _failed_thread()
    turns = ChatTurns(registry, None, AsyncMock())
    request = _request()
    turn = await turns.begin("chief", "thread", 7, turn_id="new", resume="prior", request=request)
    turn.bind_dashboard(
        request, {"_turn_id": "new", "_resume_of": "prior", "octop_bot_browser": True}, False
    )
    assert request["messages"] == []
    assert request["configurable"]["personal_request"] == {
        "message_id": "instruction",
        "text": "create a task",
    }
    assert turn.recovery["resume_checkpoint"] == {"id": "private"}
    with pytest.raises(ResumeRejected):
        await turns.begin(
            "chief", "thread", 7, turn_id="duplicate", resume="prior", request=request
        )
    registry.save_turn.assert_called_once()


@pytest.mark.parametrize(
    ("team", "meta"),
    [(True, {"_turn_id": "t"}), (False, {"_turn_id": "t", "_bridge_peer": True}), (False, {})],
)
def test_no_manual_resume_for_non_dashboard_or_team_turn(team, meta):
    turn = ChatTurn("t", "chief", "thread", 7, None)
    turn.bind_dashboard(_request(), meta, team)
    turn.recovery["checkpoint"] = {"id": "private"}
    turn.finish(TimeoutError())
    assert not turn.result["can_resume"]
    assert "_checkpoint" not in turn.result


def _manager():
    manager = Mock()
    manager.get_agent.return_value.protocol.supports_model_resume = True
    manager.effective_managed_runner.return_value = None
    manager.get_config.return_value = {"turn_resume_max_attempts": 1}
    return manager


@pytest.mark.parametrize("invalid", ["team", "managed", "unsupported"])
def test_recovery_requires_native_model_protocol(invalid):
    manager = _manager()
    if invalid == "team":
        manager.get_row.return_value.kind = "team"
    elif invalid == "managed":
        manager.effective_managed_runner.return_value = "codex"
    else:
        manager.get_agent.return_value.protocol.supports_model_resume = False
    assert recovery_options(manager, "chief", _request(), {}, Mock()) == {}
    with pytest.raises(ValueError):
        recovery_options(manager, "chief", _request(), {"resume_checkpoint": {"id": "x"}}, Mock())


def test_no_automatic_retry_after_im_partial_or_cancellation():
    turn = ChatTurn("t", "chief", "thread", 7, None)
    decide = recovery_options(_manager(), "chief", _request(), turn.recovery, Mock())[
        "on_model_failure"
    ]
    checkpoint = {"id": "step"}
    assert decide(ValueError("input"), checkpoint) is None
    assert "checkpoint" not in turn.recovery
    turn.observe_im({"type": "token", "content": "already visible"})
    assert decide(TimeoutError(), checkpoint) is None
    turn.observe_im({"type": "state_update", "node": "model"})
    assert decide(TimeoutError(), checkpoint) > 0
    turn.recovery["stopped"] = True
    assert decide(TimeoutError(), checkpoint) is None


async def test_cancel_parked_approval_finishes_without_waiting_for_stream():
    threads = Mock()
    threads.get_thread.return_value = None
    turns = ChatTurns(threads, None, AsyncMock())
    turn = await turns.begin("chief", "thread", 7)
    await turns.finish("thread", turn.id, paused=True)
    await turns.mark_turn_stopped("thread")
    assert not turns.active
    assert turn.result["status"] == "aborted"
    assert turn.result["can_resume"] is False


async def test_active_turn_cannot_be_replaced_or_reused_by_another_user():
    threads = Mock()
    threads.get_thread.return_value = None
    turns = ChatTurns(threads, None, AsyncMock())
    initial = await turns.begin("chief", "thread", 7, turn_id="original")
    assert await turns.begin("chief", "thread", 7, turn_id="original") is initial
    with pytest.raises(ValueError):
        await turns.begin("chief", "thread", 8, turn_id="original")
    with pytest.raises(ValueError):
        await turns.begin("chief", "thread", 7, turn_id="other")
    assert turns.active["thread"] is initial
    threads.save_turn.assert_called_once()


async def test_stale_accounting_result_is_not_published():
    threads = Mock()
    threads.get_thread.return_value = None
    usage, observe = Mock(), AsyncMock()
    usage.record.return_value = 0
    turns = ChatTurns(threads, usage, observe)
    turn = await turns.begin("chief", "thread", 7)
    assert await turns.finish("thread", turn.id) is None
    observe.assert_not_called()
    threads.save_turn.assert_called_once()


async def test_preserve_recovery_when_usage_insert_fails():
    threads = Mock()
    threads.get_thread.return_value = None
    usage, observe = Mock(), AsyncMock()
    usage.record.side_effect = RuntimeError("accounting unavailable")
    turns = ChatTurns(threads, usage, observe)
    turn = await turns.begin("chief", "thread", 7)
    turn.recovery.update(manual_allowed=True, checkpoint={"id": "checkpoint"})
    expected = turn.expected
    result = await turns.finish("thread", turn.id, TimeoutError())
    assert result and result["can_resume"] and "_checkpoint" not in result
    assert threads.save_turn.call_count == 2
    _, _, saved, previous = threads.save_turn.call_args.args
    assert previous == expected
    assert json.loads(saved)["_checkpoint"] == {"id": "checkpoint"}
    observe.assert_awaited_once()


@pytest.mark.parametrize(
    "retry", [{"type": "turn.retrying", "phase": "waiting"}, {"type": "model.retry"}]
)
async def test_retry_drops_only_failed_step_from_live_draft(retry):
    from octop.infra.gateway.ws.ws_hub import WebSocketHub

    hub = WebSocketHub()
    hub.mark_turn_active("t")
    for frame in (
        {"type": "turn.started"},
        {"type": "user", "content": "question"},
        {"type": "token", "content": "first step. "},
        {"type": "tool_result"},
        {"type": "token", "content": "partial"},
        retry,
        {"type": "token", "content": "final"},
        {**retry, "turn_id": "stale"},
    ):
        await hub.push_to_thread("t", {"turn_id": "new", **frame})
    assert hub.public_draft("t") == ("new", "question", "first step. final")
