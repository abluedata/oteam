"""Exercise origin-chat receipts through the real dashboard gateway and socket hub."""

import asyncio
import logging
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.thread_messages import ThreadMessageInput, ThreadMessageRepo
from octop.infra.db.services import RepoBundle
from octop.infra.gateway.gateway import Gateway
from octop.infra.organization.expert_sessions import ExpertSessions
from octop.infra.organization.goals import Goals, NewGoal
from octop.infra.organization.routing import Intent

THREAD = "chief-thread"


@pytest.fixture
def handoff(tmp_path):
    with closing(SqlitePool(tmp_path / "handoff.db")) as db:
        run_migrations(db)
        repos = RepoBundle.from_pool(db)
        owner = repos.user_repo.create(username="owner", role="user", permissions=["octop_bot"])
        repos.agent_repo.create(agent_id="my-chief", name="Personal assistant", user_id=owner)
        repos.settings_repo.set(chief_key(owner), "my-chief")
        repos.thread_repo.insert(
            thread_id=THREAD,
            agent_id="my-chief",
            user_id=owner,
            channel_type="dashboard",
            session_key="local",
        )
        request = NewGoal(command_id="review", intent=Intent(goal="Review", visibility="private"))
        goal = Goals(db).create(owner, request, personal_chat=True)
        with db.transaction() as conn:
            conn.execute(
                """INSERT INTO organization_message_links
                   (group_id, source_kind, source_id, agent_id, created_by, created_at)
                   VALUES (?, 'chat_thread', ?, 'my-chief', ?, 1)""",
                (goal.group_id, THREAD, owner),
            )
        snap = SimpleNamespace(run_id="review", generation=1, requirements_version=1)

        async def append(chief, tid, key, text, authorize):
            await asyncio.to_thread(authorize)
            message = ThreadMessageInput(key, "ai", "{}", 1)
            await asyncio.to_thread(ThreadMessageRepo(db).replace_all, tid, [message])

        registry = SimpleNamespace(get_row=repos.agent_repo.get, append_background_message=append)
        gateway = Gateway(agent_manager=registry, repos=repos)
        yield ExpertSessions(gateway, registry), db, goal, snap


@pytest.mark.parametrize(
    ("online", "broken", "expected"),
    [
        (False, False, "appended"),
        (True, False, "appended"),
        (False, True, "push_failed"),
        (True, True, "push_failed"),
    ],
)
async def test_socket_callbacks_never_confirm_client_receipt(
    handoff, caplog, online, broken, expected
):
    sessions, db, goal, snap = handoff
    caplog.set_level(logging.INFO, logger=ExpertSessions.__module__)
    hub = sessions.gateway.ws_hub
    capture = AsyncMock(return_value=None)
    if online:
        hub.register("active", capture, user_id=goal.owner_id)
    if broken:
        hub.register("broken", AsyncMock(side_effect=OSError("closed")), user_id=goal.owner_id)

    await sessions.report(db, goal, snap, "private result")

    assert sessions.delivery_status(db, THREAD, snap) == expected
    assert "delivered" not in caplog.text and "private result" not in caplog.text
    if online:
        capture.assert_awaited_once_with(
            {
                "type": "dashboard_push",
                "thread_id": THREAD,
                "agent_id": "my-chief",
                "agent_name": "Personal assistant",
                "text": "private result",
                "message_id": sessions.receipt_key(snap),
            }
        )
    if broken:
        assert "ws hub: push failed for broken" in caplog.messages
    restarted = ExpertSessions(sessions.gateway, sessions.registry)
    assert restarted.delivery_status(db, THREAD, snap) == "appended"
    assert restarted.delivery_status(db, "other-thread", snap) == "unconfirmed"


async def test_dashboard_push_reports_callback_outcomes_without_raising(handoff):
    sessions, _, goal, _ = handoff
    gateway = sessions.gateway
    thread = gateway.thread_registry.get_thread(THREAD)
    assert await gateway.notify_dashboard_push(thread, "my-chief", "notice") is None
    gateway.ws_hub.register("first", AsyncMock(return_value=None), user_id=goal.owner_id)
    assert await gateway.notify_dashboard_push(thread, "my-chief", "notice") is True
    gateway.ws_hub.register("second", AsyncMock(side_effect=OSError), user_id=goal.owner_id)
    assert await gateway.notify_dashboard_push(thread, "my-chief", "notice") is False


@pytest.mark.parametrize("failure", [None, "append_failed", "push_failed"])
async def test_legacy_notification_without_result_and_raised_errors(handoff, monkeypatch, failure):
    sessions, db, goal, snap = handoff
    push = AsyncMock(return_value=None)
    monkeypatch.setattr(sessions.gateway, "notify_dashboard_push", push)
    if failure == "append_failed":
        monkeypatch.setattr(
            sessions.registry, "append_background_message", AsyncMock(side_effect=OSError)
        )
    elif failure == "push_failed":
        push.side_effect = OSError

    await sessions.report(db, goal, snap, "result")

    assert sessions.delivery_status(db, THREAD, snap) == (failure or "appended")
    assert push.await_count == (0 if failure == "append_failed" else 1)
