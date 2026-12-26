"""Dashboard HITL resume keeps the thread-history projection complete."""

from __future__ import annotations

import json
from unittest.mock import MagicMock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from octop.infra.agents.security.hitl_session import HitlSessionPolicy
from octop.infra.gateway.process.processor import GlobalProcessor
from octop.infra.gateway.slash.dispatcher import SlashDispatcher


@pytest.mark.asyncio
async def test_hitl_resume_records_final_answer_in_thread_history() -> None:
    messages = [
        HumanMessage(content="plan a trip", id="user-1"),
        AIMessage(
            content="",
            id="ask-1",
            tool_calls=[
                {
                    "name": "ask_user_question",
                    "args": {"questions": []},
                    "id": "call-1",
                    "type": "tool_call",
                }
            ],
        ),
        ToolMessage(content="nature, premium, mixed", tool_call_id="call-1", id="answer-1"),
        AIMessage(content="Here is the completed itinerary.", id="final-1"),
    ]

    async def _resume(*_args: object, **_kwargs: object):
        yield {"type": "state_snapshot", "data": {"messages": messages}}
        yield {
            "type": "usage",
            "usage": {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
        }

    agent_manager = MagicMock()
    agent_manager.resume_hitl = _resume
    thread_registry = MagicMock()
    history_repo = MagicMock()
    usage_repo = MagicMock()
    processor = GlobalProcessor(
        agent_manager=agent_manager,
        thread_registry=thread_registry,
        audit_repo=MagicMock(),
        agent_repo=MagicMock(),
        user_repo=MagicMock(),
        connector_repo=MagicMock(),
        dispatcher=SlashDispatcher(),
        usage_repo=usage_repo,
        thread_message_repo=history_repo,
        gateway=None,
    )

    chunks = [
        chunk
        async for chunk in processor.iter_hitl_resume_chunks(
            agent_id="agent-1",
            thread_id="thread-1",
            user_id=7,
            decisions=[{"type": "respond", "message": "nature, premium, mixed"}],
        )
    ]

    assert [chunk["type"] for chunk in chunks] == ["state_snapshot", "usage"]
    thread_registry.touch_last_active.assert_called_once_with("thread-1")
    history_repo.append_if_ready.assert_called_once()
    thread_id, projected = history_repo.append_if_ready.call_args.args
    assert thread_id == "thread-1"
    assert [item.message_id for item in projected] == [
        "user-1",
        "ask-1",
        "answer-1",
        "final-1",
    ]
    assert json.loads(projected[-1].message_json)["data"]["content"] == (
        "Here is the completed itinerary."
    )
    usage_repo.record.assert_called_once()


@pytest.mark.parametrize("has_checkpoint", [False, True])
async def test_auto_approved_turn_records_failure_and_only_an_available_checkpoint(
    has_checkpoint: bool,
) -> None:
    manager = MagicMock()
    threads = MagicMock()
    processor = GlobalProcessor(
        agent_manager=manager,
        thread_registry=threads,
        audit_repo=MagicMock(),
        agent_repo=MagicMock(),
        user_repo=MagicMock(),
        connector_repo=MagicMock(),
        dispatcher=SlashDispatcher(),
        gateway=None,
    )
    processor.hitl_coordinator.session_policies.set("t", HitlSessionPolicy(mode="allow_all"))
    turn = await processor.chat_turns.begin("a", "t", 7)
    turn.recovery["manual_allowed"] = True

    async def resume(_agent: str, _thread: str, decisions: list[dict[str, str]]):
        if decisions[0]["type"] == "respond":
            yield {"type": "hitl_required", "request": {"action_requests": [{"name": "execute"}]}}
            return
        assert decisions == [{"type": "approve"}]
        yield {"type": "token", "content": "partial"}
        if has_checkpoint:
            turn.recovery["checkpoint"] = "checkpoint-1"
        raise TimeoutError("model timeout")

    manager.resume_hitl = resume
    chunks = [
        chunk
        async for chunk in processor.iter_hitl_resume_chunks(
            agent_id="a", thread_id="t", user_id=7, decisions=[{"type": "respond", "message": "ok"}]
        )
    ]
    assert [chunk["type"] for chunk in chunks] == ["token", "error"]
    result = chunks[-1]["last_turn"]
    assert result["status"] == "failed"
    assert result["can_resume"] is has_checkpoint
    assert "_checkpoint" not in result
    saved = json.loads(threads.save_turn.call_args.args[2])
    assert saved.get("_checkpoint") == ("checkpoint-1" if has_checkpoint else None)
    assert "t" not in processor.chat_turns.active


@pytest.mark.parametrize("answer", [False, True])
async def test_followup_pause_is_not_a_completed_im_turn(answer):
    from octop_harness.slash import SlashCommand

    from octop.infra.gateway.hitl.coordinator import (
        HitlAnswerOutcome,
        HitlChannelCoordinator,
        HitlSlashOutcome,
    )

    coordinator = HitlChannelCoordinator()
    question = {"name": "ask_user_question", "args": {"questions": [{"question": "Which DB?"}]}}
    record = coordinator.store.register(
        thread_id="thread",
        agent_id="a",
        user_id=7,
        session_key="session",
        channel_type="feishu",
        action_requests=[question if answer else {"name": "execute", "args": {}}],
        review_configs=None,
    )

    async def resume(*args, **kwargs):
        yield {"type": "hitl_required", "request": {"action_requests": [question]}}

    manager = MagicMock(resume_hitl=resume)
    if answer:
        outcome = HitlAnswerOutcome()
        stream = coordinator.iter_answer_resolution(
            record, "SQLite", agent_manager=manager, locale="en", outcome=outcome
        )
    else:
        outcome = HitlSlashOutcome()
        ctx = MagicMock(session_key="session", agent_id="a", user_id=7, channel_type="feishu")
        stream = coordinator.iter_slash_resolution(
            SlashCommand(name="approve", args=""),
            ctx,
            agent_manager=manager,
            locale="en",
            outcome=outcome,
        )
    events = [event async for event in stream]
    assert events
    assert coordinator.store.resolve_for_session("session").pending_id != record.pending_id
    assert not outcome.completed_turn


@pytest.mark.parametrize(
    ("user_id", "allowed", "accepted"),
    [
        (8, ["approve", "reject"], False),
        (7, ["reject"], False),
        (7, [], False),
        (7, "reject", False),
        (7, ["approve", "reject"], True),
    ],
)
async def test_im_explicit_approval_checks_owner_and_review_before_delivery(
    user_id, allowed, accepted
):
    from octop_harness.slash import SlashCommand

    from octop.infra.gateway.hitl.coordinator import HitlChannelCoordinator

    coordinator = HitlChannelCoordinator()
    record = coordinator.store.register(
        thread_id="thread",
        agent_id="a",
        user_id=7,
        session_key="session",
        channel_type="feishu",
        action_requests=[{"name": "execute", "args": {}}],
        review_configs=[{"action_name": "execute", "allowed_decisions": allowed}],
        resume_agent_id="member",
    )
    manager, deliver = MagicMock(), MagicMock(return_value=True)
    ctx = MagicMock(session_key="session", agent_id="a", user_id=user_id, channel_type="feishu")
    stream = coordinator.iter_slash_resolution(
        SlashCommand(name="approve", args=record.pending_id),
        ctx,
        agent_manager=manager,
        locale="en",
        member_hitl=deliver,
    )
    assert [event async for event in stream]
    manager.resume_hitl.assert_not_called()
    if accepted:
        deliver.assert_called_once_with(record.pending_id, [{"type": "approve"}])
        assert record.status == "approved"
    else:
        deliver.assert_not_called()
        assert record.status == "pending"


def test_replayed_pause_cannot_reuse_another_owner_or_earlier_permissions():
    from octop.infra.gateway.hitl.coordinator import HitlChannelCoordinator

    store = HitlChannelCoordinator().store

    def register(user, decisions):
        return store.register(
            thread_id="thread",
            agent_id="a",
            user_id=user,
            session_key="session",
            channel_type="feishu",
            action_requests=[{"name": "execute", "args": {}}],
            review_configs=[{"action_name": "execute", "allowed_decisions": decisions}],
        )

    first = register(7, ["approve", "reject"])
    assert first is register(7, ["approve", "reject"])
    second = register(7, ["reject"])
    assert first.status == "expired" and second.pending_id != first.pending_id
    third = register(8, ["reject"])
    assert second.status == "expired" and third.user_id == 8
