"""Exercise the message-links router with a migrated database and real control state."""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from octop.api.deps import current_user
from octop.api.routers.organization_messages import router
from octop.config import OctopConfig
from octop.infra.agents.bot_workspace import chief_key
from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import build_shared_services
from octop.infra.errors import OctopError
from octop.infra.organization.goals import NewGoal
from octop.infra.organization.message_links import MessageLinks, result_excerpt
from octop.infra.organization.routing import Intent
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.views import RemoteSnapshot
from octop.infra.run_control import Command
from octop.infra.users.identity import User
from octop.infra.utils.paths import PathLayout

URL = "/api/organization/message-links"


@pytest.fixture
def env(tmp_path):
    db = SqlitePool(tmp_path / "links.db")
    try:
        run_migrations(db)
        team.ensure_demo_seeded(db)
        with db.transaction() as conn:
            conn.execute("UPDATE users SET role='user', permissions=?", ('["octop_bot"]',))
            users = {
                row["username"]: row["id"]
                for row in conn.execute("SELECT id, username FROM users").fetchall()
            }
        runs = ControlAdapter(db)
        app = FastAPI()
        app.state.octop_server = SimpleNamespace(
            _started=True,
            services=build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig()),
            app_runtime=None,
        )
        app.state.remote_runs = runs
        app.include_router(router, prefix="/api/organization", tags=["teams"])

        def test_user(request: Request) -> User:
            name = request.headers.get("x-test-user", "xiaoli")
            return User(users[name], name, "user", None, permissions=["octop_bot"])

        @app.exception_handler(OctopError)
        async def handle_error(_request: Request, exc: OctopError) -> JSONResponse:
            return JSONResponse(exc.to_envelope(), status_code=exc.status)

        app.dependency_overrides[current_user] = test_user
        with TestClient(app) as client:
            yield client, runs, db, users
    finally:
        db.close()


def goal_request(title, **kwargs):
    return NewGoal(command_id=str(uuid4()), intent=Intent(goal=title, **kwargs))


def start_goal(runs, owner_id, title, **kwargs):
    return runs.org.goals.intake(runs.org.principal(owner_id), goal_request(title, **kwargs))


@pytest.mark.parametrize("kind,agent_id", [("chat_thread", "agent-1"), ("bot_group", None)])
def test_link_is_persisted_once_and_scoped_to_source(env, kind, agent_id):
    client, runs, db, users = env
    uid = users["xiaoli"]
    snap = start_goal(runs, uid, "Review release")
    query = {"source_kind": kind, "source_id": "source-1"}
    body = {"group_id": snap.target_id, **query}
    if agent_id is not None:
        body["agent_id"] = agent_id

    response = client.post(URL, json=body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    link = response.json()
    goal = runs.org.goals.read(uid, snap.target_id)
    assert link == {
        "link_id": link["link_id"],
        "group_id": snap.target_id,
        **query,
        "agent_id": agent_id,
        "title": "Review release",
        "workspace_id": goal.workspace_id,
        "project_id": goal.project_id,
        "status": snap.status,
        "generation": snap.generation,
        "requirements_version": snap.requirements_version,
        "decider_id": uid,
        "revoked": False,
        "run_id": snap.run_id,
        "pending": [],
        "strategy": "single",
        "result_excerpt": None,
        "dispatched_agents": [],
        "created_at": link["created_at"],
    }
    assert link["link_id"] > 0 and link["created_at"] > 0
    retry = client.post(
        URL, json={**body, "agent_id": "replacement"}, headers={"x-test-user": "xiaozhang_demo"}
    )
    assert retry.status_code == 200, retry.text
    assert retry.json() == link
    with db.connect() as conn:
        rows = conn.execute("SELECT id, created_by FROM organization_message_links").fetchall()
    assert [tuple(row) for row in rows] == [(link["link_id"], uid)]

    listed = client.get(URL, params=query)
    assert listed.status_code == 200
    assert listed.headers["cache-control"] == "no-store"
    assert listed.json() == {"items": [link]}
    other_kind = "bot_group" if kind == "chat_thread" else "chat_thread"
    assert client.get(URL, params={**query, "source_kind": other_kind}).json() == {"items": []}
    assert client.get(URL, params={**query, "source_id": "ordinary-chat"}).json() == {"items": []}


def test_db_only_link_projects_explicit_agent(env):
    client, runs, _, users = env
    uid = users["xiaoli"]
    aid = "ai-executor"
    services = client.app.state.octop_server.services
    services.agent_repo.create(agent_id=aid, name="Executor", user_id=uid)
    snap = start_goal(runs, uid, "Review", agents=[aid])
    links = MessageLinks(runs)
    card = links.link(uid, snap.target_id, "chat_thread", "source-1", None)
    assert card.strategy == "explicit"
    (capsule,) = card.dispatched_agents
    assert capsule.agent_id == aid and capsule.status == "stopped"
    assert capsule.active_thread_id is None and capsule.live_preview == ""
    assert links.list_for_source(uid, "chat_thread", "source-1").items == [card]
    services.agent_repo.create(agent_id="linked-worker", name="Linked", user_id=uid)
    linked = links.link(uid, snap.target_id, "bot_group", "room", "linked-worker")
    assert [a.agent_id for a in linked.dispatched_agents] == ["linked-worker", aid]
    duplicate = links.link(uid, snap.target_id, "chat_thread", "source-2", aid)
    assert [a.agent_id for a in duplicate.dispatched_agents] == [aid]


def test_list_orders_ties_and_filters_hidden_goals(env):
    client, runs, db, users = env
    uid = users["xiaoli"]
    query = {"source_kind": "bot_group", "source_id": "source-1"}
    published = []
    for title, visibility in (
        ("First", "workspace"),
        ("Private", "private"),
        ("Last", "workspace"),
    ):
        snap = start_goal(runs, uid, title, visibility=visibility)
        response = client.post(URL, json={**query, "group_id": snap.target_id})
        assert response.status_code == 200, response.text
        published.append(response.json())
    with db.transaction() as conn:
        conn.execute("UPDATE organization_message_links SET created_at=2")
        conn.execute(
            "UPDATE organization_message_links SET created_at=1 WHERE id=?",
            (published[2]["link_id"],),
        )

    assert [item["title"] for item in client.get(URL, params=query).json()["items"]] == [
        "Last",
        "First",
        "Private",
    ]
    colleague = {"x-test-user": "xiaozhang_demo"}
    assert [
        item["title"] for item in client.get(URL, params=query, headers=colleague).json()["items"]
    ] == ["Last", "First"]
    denied = client.post(
        URL, json={**query, "group_id": published[1]["group_id"]}, headers=colleague
    )
    assert denied.status_code == 403
    with db.transaction() as conn:
        conn.execute("DELETE FROM user_group_member WHERE user_id=?", (users["xiaozhang_demo"],))
        conn.execute("DELETE FROM organization_goals WHERE group_id=?", (published[2]["group_id"],))
        assert conn.execute("SELECT COUNT(*) FROM organization_message_links").fetchone()[0] == 2
    assert client.get(URL, params=query, headers=colleague).json() == {"items": []}


def test_pending_permissions_and_state_follow_current_run(env):
    client, runs, _, users = env
    owner = runs.org.principal(users["xiaoli"])
    decider = runs.org.principal(users["xiaozhang_demo"])
    decider_headers = {"x-test-user": "xiaozhang_demo"}
    request = NewGoal(
        command_id="create-for-review",
        intent=Intent(goal="Review a decision"),
        decider_id=decider.user_id,
    )
    snap = runs.org.goals.intake(owner, request)
    query = {"source_kind": "chat_thread", "source_id": "source-1"}
    linked = client.post(URL, json={**query, "group_id": snap.target_id})
    assert linked.status_code == 200, linked.text

    control = runs.org.control
    expired = control.request(
        owner,
        snap.run_id,
        kind="decision",
        summary="Expired",
        assignee_id=decider.user_id,
        expires_at=1,
    )
    active = control.request(
        owner,
        snap.run_id,
        kind="decision",
        summary="Approve scope",
        assignee_id=decider.user_id,
        seat_id="reviewer",
    )
    (waiting,) = client.get(URL, params=query, headers=decider_headers).json()["items"]
    assert waiting["link_id"] == linked.json()["link_id"]
    assert waiting["status"] == "waiting" and waiting["decider_id"] == decider.user_id
    pending = {ticket["pending_id"]: ticket for ticket in waiting["pending"]}
    assert pending[expired.pending_id]["can_act"] is False
    assert pending[active.pending_id] == {**active.model_dump(), "can_act": True}
    (owner_view,) = client.get(URL, params=query).json()["items"]
    assert not any(ticket["can_act"] for ticket in owner_view["pending"])

    control.submit(
        decider,
        Command(
            command_id="confirm",
            kind="confirm_decision",
            run_id=snap.run_id,
            target_type="team_task",
            target_id=snap.target_id,
            generation=snap.generation,
            requirements_version=snap.requirements_version,
            pending_id=active.pending_id,
            seat_id=active.seat_id,
            revision=active.revision,
        ),
    )
    (confirmed,) = client.get(URL, params=query, headers=decider_headers).json()["items"]
    assert [ticket["pending_id"] for ticket in confirmed["pending"]] == [expired.pending_id]

    appended = control.submit(
        owner,
        Command(
            command_id="append",
            kind="append",
            run_id=snap.run_id,
            target_type="team_task",
            target_id=snap.target_id,
            generation=snap.generation,
            text="Review the new requirement",
            requirements_version=snap.requirements_version,
        ),
    )
    (reopened,) = client.get(URL, params=query, headers=decider_headers).json()["items"]
    assert reopened["requirements_version"] == appended.requirements_version
    assert reopened["requirements_version"] > waiting["requirements_version"]
    (revised,) = [ticket for ticket in reopened["pending"] if ticket["can_act"]]
    assert revised["pending_id"] == active.pending_id and revised["revision"] > active.revision

    revoked = asyncio.run(runs.org.revoke(owner.user_id, snap.target_id))
    (stopped,) = client.get(URL, params=query, headers=decider_headers).json()["items"]
    assert stopped["revoked"] is True
    assert stopped["status"] == revoked.status == "stopped"
    assert stopped["generation"] == revoked.generation > waiting["generation"]
    assert not any(ticket["can_act"] for ticket in stopped["pending"])


def test_validation_and_goal_without_run_leave_no_link(env):
    client, runs, db, users = env
    uid = users["xiaoli"]
    goal = runs.org.goals.create(uid, goal_request("No controlled run"))
    query = {"source_kind": "chat_thread", "source_id": "source-1"}
    body = {**query, "group_id": goal.group_id}
    assert client.post(URL, json={**body, "extra": True}).status_code == 422
    assert client.post(URL, json={**body, "source_kind": "other"}).status_code == 422
    assert client.get(URL, params={**query, "source_kind": "other"}).status_code == 422
    assert client.post(URL, json=body).status_code == 403
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM organization_message_links").fetchone()[0] == 0


def test_coordinate_personal_chat_queues_distinct_private_goals_and_returns_results(env):
    client, runs, db, users = env
    uid = users["xiaoli"]
    services = client.app.state.octop_server.services
    services.agent_repo.create(agent_id="my-chief", name="Personal assistant", user_id=uid)
    services.settings_repo.set(chief_key(uid), "my-chief")
    services.thread_repo.insert(
        thread_id="chief-thread",
        agent_id="my-chief",
        user_id=uid,
        channel_type="dashboard",
        session_key="local",
    )

    async def fake_executor(goal, _node, _prompt, write, _cancel):
        await asyncio.sleep(0.01)
        text = f"Result: {goal.plan.intent.goal}"
        write(text)
        return text

    runs.org.executor = fake_executor
    endpoint = "/api/organization/chat-coordination"
    first = {"source_id": "chief-thread", "instruction": "Summarize notes", "command_id": "one"}
    second = {"source_id": "chief-thread", "instruction": "Draft a checklist", "command_id": "two"}
    a = client.post(endpoint, json=first)
    b = client.post(endpoint, json=second)
    assert a.status_code == b.status_code == 200, (a.text, b.text)
    assert a.json()["group_id"] != b.json()["group_id"]
    retry = client.post(endpoint, json=first)
    assert retry.status_code == 200, retry.text
    assert retry.json()["group_id"] == a.json()["group_id"]
    assert runs.org.goals.read(uid, a.json()["group_id"]).plan.visibility == "private"
    assert runs.org.goals.read(uid, a.json()["group_id"]).plan.intent.source_ids == []

    denied = client.post(endpoint, json=first, headers={"x-test-user": "xiaozhang_demo"})
    assert client.post(endpoint, json={**first, "source_id": "missing"}).status_code == 403
    assert denied.status_code == 403, denied.text
    with db.connect() as conn:
        assert conn.execute("SELECT count(*) FROM organization_goals").fetchone()[0] == 2

    query = {"source_kind": "chat_thread", "source_id": "chief-thread"}
    for _ in range(100):
        cards = client.get(URL, params=query).json()["items"]
        if len(cards) == 2 and all(card["result_excerpt"] for card in cards):
            break
        time.sleep(0.02)
    else:
        pytest.fail(f"No results returned to the origin chat: {cards}")
    assert {card["result_excerpt"] for card in cards} == {
        "Result: Summarize notes",
        "Result: Draft a checklist",
    }
    assert {card["status"] for card in cards} == {"waiting"}
    snap = runs.org.control.snapshot(runs.org.principal(uid), a.json()["run_id"])
    view = RemoteSnapshot.model_validate(runs.view(uid, snap))
    assert result_excerpt(db, view) == "Result: Summarize notes"
    assert result_excerpt(db, view.model_copy(update={"generation": view.generation + 1})) is None
    assert result_excerpt(db, view.model_copy(update={"status": "failed"})) is None
    assert client.get(URL, params=query, headers={"x-test-user": "xiaozhang_demo"}).json() == {
        "items": []
    }
