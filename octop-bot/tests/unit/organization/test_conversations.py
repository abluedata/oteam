"""Paired read-only history uses owned, visible rows and authorized live turn text only."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.bot_groups import BotGroupRepo
from octop.infra.db.repos.thread_messages import ThreadMessageInput, ThreadMessageRepo
from octop.infra.db.repos.threads import ThreadRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.gateway.hitl.store import HitlPendingStore
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.run_control import ControlError


@pytest.fixture
def data(tmp_path):
    from octop.infra.organization.conversations import Conversations

    db = SqlitePool(tmp_path / "read.db")
    run_migrations(db)
    users = UserRepo(db)
    owner = users.create(username="owner", password_hash="hash", role="user")
    other = users.create(username="other", password_hash="hash", role="user")
    agents = AgentRepo(db)
    agents.create(agent_id="me", name="My assistant", user_id=owner)
    agents.create(agent_id="their", name="Private", user_id=other)
    agents.create(agent_id="team", name="Team", user_id=owner, kind="team")
    for thread, uid, aid, kind in (
        ("my", owner, "me", "dashboard"),
        ("theirs", other, "their", "dashboard"),
        ("borrowed", owner, "their", "dashboard"),
        ("team", owner, "team", "dashboard"),
        ("hidden", owner, "me", "octop_bot_group"),
    ):
        ThreadRepo(db).insert(
            thread_id=thread,
            user_id=uid,
            agent_id=aid,
            session_key=thread,
            channel_type=kind,
            title=thread,
        )
    rooms = BotGroupRepo(db)
    room = rooms.create(owner, "Mine", "me", ["me"], "admin_first")
    task = rooms.create(owner, "Task", "me", ["me"], "admin_first")
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET group_kind='task' WHERE group_id=?", (task,))
    rooms.create(other, "Secret", "their", ["their"], "admin_first")
    gateway = SimpleNamespace(
        ws_hub=WebSocketHub(),
        processor=SimpleNamespace(hitl_coordinator=SimpleNamespace(store=HitlPendingStore())),
    )
    service = Conversations(db, gateway=gateway)
    try:
        yield SimpleNamespace(
            db=db,
            svc=service,
            owner=owner,
            other=other,
            room=room,
            task=task,
            rooms=rooms,
            gateway=gateway,
            messages=ThreadMessageRepo(db),
        )
    finally:
        db.close()


def message(mid, role, content):
    return ThreadMessageInput(
        mid,
        role,
        json.dumps(
            {"data": {"content": content, "additional_kwargs": {"reasoning_content": "hidden"}}}
        ),
        1,
    )


def scope(data, kind):
    target = next(item for item in data.svc.targets(data.owner) if item["target_type"] == kind)
    return data.owner, kind, target["target_id"], target["run_id"]


def test_scopes_exclude_tasks_and_other_users_even_after_pairing(data):
    owned = data.svc.targets(data.owner)
    assert {t["target_id"] for t in owned} == {"my", data.room}
    assert all(t["capabilities"] == ["pair"] for t in owned)
    for kind in ("thread", "group"):
        args = scope(data, kind)
        assert data.svc.authorize(*args)
        assert not data.svc.authorize(*args[:3], "invalid")
        assert not data.svc.authorize(data.other, *args[1:])
        assert not data.svc.authorize(data.owner, kind, data.task, args[-1])
        with pytest.raises(ControlError, match="forbidden"):
            data.svc.snapshot(data.other, *args[1:])
        with pytest.raises(ControlError, match="forbidden"):
            data.svc.events(data.other, *args[1:], 0)
    UserRepo(data.db).set_disabled(data.owner, True)
    assert not data.svc.authorize(*args)
    assert not data.svc.targets(data.owner)


def test_projected_dialogue_only_and_cursor_invalidates_on_rebuild(data):
    args = scope(data, "thread")
    data.messages.append_if_ready(
        "my",
        [
            message("1", "human", "问题"),
            message("tool", "tool", "hidden"),
            message(
                "2",
                "ai",
                [
                    {"type": "thinking", "thinking": "hidden"},
                    {"type": "tool_use", "text": "hidden"},
                    {"type": "text", "text": "<think>hidden</think>回应"},
                ],
            ),
        ],
    )
    snap = data.svc.snapshot(*args)
    assert [m["text"] for m in snap["messages"]] == ["问题", "回应"]
    assert "hidden" not in json.dumps(snap)
    data.messages.append_if_ready("my", [message("3", "human", "新问题"), message("4", "ai", "答")])
    events = data.svc.events(*args, snap["through_seq"], snap["epoch"])
    assert [e["delta"] for e in events] == ["新问题", "答"]
    assert [e["seq"] for e in events] == [snap["through_seq"] + 1, snap["through_seq"] + 2]
    assert data.svc.events(*args, events[-1]["seq"], snap["epoch"]) == []
    data.messages.replace_all("my", [message(str(i), "ai", "rebuilt") for i in range(4)])
    with pytest.raises(ControlError, match="snapshot_required"):
        data.svc.events(*args, snap["through_seq"], snap["epoch"])


def test_group_reply_replaces_draft_pass_is_never_exposed(data):
    args = scope(data, "group")
    groups = data.rooms
    groups.claim(data.room, "r", "[]", "question", "lease")
    groups.reply(data.room, "r", "lease", "skip", "pass", "me", "hidden", None)
    groups.draft(data.room, "r", "lease", "text", "me", "<think>hidden</think>draft")
    snap = data.svc.snapshot(*args)
    assert snap["status"] == "running"
    assert [m["text"] for m in snap["messages"]] == ["question", "draft"]
    groups.reply(data.room, "r", "lease", "text", "assistant", "me", "answer", None)
    groups.lease(data.room, "r", "lease", finished=True)
    with pytest.raises(ControlError, match="snapshot_required"):
        data.svc.events(*args, snap["through_seq"], snap["epoch"])
    new = data.svc.snapshot(*args)
    assert [m["text"] for m in new["messages"]] == ["question", "answer"]
    assert new["status"] == "completed"


async def test_hub_bounds_and_separates_turns_even_without_active_subscribers():
    hub = WebSocketHub()
    hub.mark_turn_active("my")
    await hub.push_to_thread("my", {"type": "turn.started", "turn_id": "r"})
    await hub.push_to_thread("my", {"type": "token", "content": "你好"})
    await hub.push_to_thread("my", {"type": "token", "content": "hidden", "thread_id": "other"})
    await hub.push_to_thread("my", {"type": "reasoning", "content": "hidden"})
    await hub.push_to_thread("my", {"type": "token", "turn_id": "old", "content": "hidden"})
    assert hub.public_draft("my") == ("r", "", "你好")
    assert hub.public_draft("other") is None
    await hub.push_to_thread("my", {"type": "token", "content": "x" * 200_000})
    assert hub.public_draft("my") is None
    hub.mark_turn_idle("my")
    assert hub.public_draft("my") is None


async def test_thread_partial_text_and_live_approval_without_tool_payload(data):
    args = scope(data, "thread")
    hub = data.gateway.ws_hub
    hub.mark_turn_active("my")
    await hub.push_to_thread("my", {"type": "turn.started", "turn_id": "r"})
    await hub.push_to_thread("my", {"type": "user", "content": "开始"})
    await hub.push_to_thread("my", {"type": "token", "content": "<think>hidden</think>进度"})
    await hub.push_to_thread("my", {"type": "tool_result", "content": "hidden"})
    snap = data.svc.snapshot(*args)
    assert snap["status"] == "running" and [m["text"] for m in snap["messages"]] == ["开始", "进度"]
    await hub.push_to_thread("my", {"type": "token", "content": "中"})
    with pytest.raises(ControlError, match="snapshot_required"):
        data.svc.events(*args, snap["through_seq"], snap["epoch"])
    hub.mark_turn_idle("my")
    store = data.gateway.processor.hitl_coordinator.store
    store.register(
        thread_id="my",
        agent_id="me",
        user_id=data.owner,
        session_key="my",
        channel_type="dashboard",
        action_requests=[{"name": "apply", "args": {"secret": "hidden"}}],
        review_configs=None,
    )
    waiting = data.svc.snapshot(*args)
    assert waiting["status"] == "waiting" and waiting["pending"][0]["summary"] == "apply"
    assert "hidden" not in json.dumps(waiting)


def test_group_stop_is_not_proof_of_executor_exit(data):
    args = scope(data, "group")
    data.rooms.claim(data.room, "r", "[]", "input", "lease")
    data.rooms.stop(data.room, data.owner)
    assert data.svc.snapshot(*args)["status"] == "stopping"
    data.rooms.lease(data.room, "r", "lease", close=True)
    assert data.svc.snapshot(*args)["status"] == "stop_unconfirmed"
    data.rooms.lease(data.room, "r", "lease", finished=True)
    assert data.svc.snapshot(*args)["status"] == "stopped"


def test_room_question_and_message_pages_are_owner_scoped(data):
    args = scope(data, "group")
    info = {"version": 2, "status": "waiting_user", "revision": {"reason": "规则变化"}}
    data.rooms.set_goal(data.room, data.owner, json.dumps(info), None)
    data.rooms.import_messages(
        data.room,
        [
            {
                "request_id": f"r{i}",
                "slot": "user",
                "role": "user",
                "agent_id": None,
                "text": f"q{i}",
                "created_at": i,
            }
            for i in range(203)
        ],
    )
    snap = data.svc.snapshot(*args)
    assert snap["pending"][0]["summary"] == "规则变化" and snap["status"] == "waiting"
    page = data.svc.events(*args, 0, snap["epoch"])
    assert len(page) == 200 and page[0]["delta"] == "q0" and page[-1]["delta"] == "q199"
    assert [e["delta"] for e in data.svc.events(*args, 200, snap["epoch"])] == [
        "q200",
        "q201",
        "q202",
    ]
