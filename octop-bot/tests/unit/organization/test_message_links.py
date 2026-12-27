"""Exercise the message-links router with a migrated database and real control state."""

from __future__ import annotations

import asyncio
import json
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
from octop.infra.organization.message_links import result_excerpt
from octop.infra.organization.routing import Intent
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.views import RemoteSnapshot
from octop.infra.run_control import Command
from octop.infra.users.identity import User
from octop.infra.utils.paths import PathLayout

URL = "/api/organization/message-links"
PERSONAL = "/api/organization/personal-tasks"


@pytest.fixture
def env(tmp_path):
    yield from message_environment(tmp_path, SqlitePool(tmp_path / "links.db"))


def message_environment(tmp_path, db):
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
        "can_stop": True,
        "personal_chat": False,
        "can_guide": False,
        "guidance": None,
        "pending": [],
        "strategy": "single",
        "result_excerpt": None,
        "created_at": link["created_at"],
    }
    assert link["link_id"] > 0 and link["created_at"] > 0
    retry = client.post(
        URL, json={**body, "agent_id": "replacement"}, headers={"x-test-user": "xiaozhang_demo"}
    )
    assert retry.status_code == 200, retry.text
    # The same link has different permissions for another team member.
    assert retry.json() == {**link, "can_stop": False}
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


def test_link_never_guesses_execution_from_an_agents_other_conversation(env):
    client, runs, _, users = env
    uid = users["xiaoli"]
    aid = "ai-executor"
    services = client.app.state.octop_server.services
    services.agent_repo.create(agent_id=aid, name="Executor", user_id=uid)
    services.thread_repo.insert(
        thread_id="unrelated-chat",
        agent_id=aid,
        user_id=uid,
        channel_type="dashboard",
        session_key="elsewhere",
    )
    snap = start_goal(runs, uid, "Review", agents=[aid])
    query = {"source_kind": "chat_thread", "source_id": "source-1"}
    response = client.post(URL, json={**query, "group_id": snap.target_id, "agent_id": aid})
    assert response.status_code == 200
    card = response.json()
    assert card["strategy"] == "explicit" and card["run_id"] == snap.run_id
    assert "unrelated-chat" not in response.text
    assert "dispatched_agents" not in card
    assert client.get(URL, params=query).json()["items"] == [card]


def test_a_controlled_goal_cannot_be_dispatched_again_through_chat(env):
    client, runs, _, users = env
    snap = start_goal(runs, users["xiaoli"], "One run only")
    path = f"{URL}/{snap.target_id}/dispatch"
    assert client.post(path, json={}).status_code == 404
    assert client.post(path, json={"agent_id": "worker"}).status_code == 404
    assert not any(p.endswith("/dispatch") for p in client.app.openapi()["paths"])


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
    assert waiting["can_stop"] is False
    assert waiting["link_id"] == linked.json()["link_id"]
    assert waiting["status"] == "waiting" and waiting["decider_id"] == decider.user_id
    pending = {ticket["pending_id"]: ticket for ticket in waiting["pending"]}
    assert pending[expired.pending_id]["can_act"] is False
    assert pending[active.pending_id] == {**active.model_dump(), "can_act": True}
    (owner_view,) = client.get(URL, params=query).json()["items"]
    assert owner_view["can_stop"] is True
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
    assert stopped["can_stop"] is False
    assert stopped["status"] == revoked.status == "stopped"
    assert stopped["generation"] == revoked.generation > waiting["generation"]
    assert stopped["pending"] == []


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


@pytest.fixture
def personal_chat(env):
    client, _, _, users = env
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
    return env


def test_coordinate_personal_chat_queues_distinct_private_goals_and_returns_results(personal_chat):
    client, runs, db, users = personal_chat
    uid = users["xiaoli"]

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
    assert retry.json()["run_id"] == a.json()["run_id"]
    assert retry.json()["link_id"] == a.json()["link_id"]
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
    assert {card["status"] for card in cards} == {"completed"}
    assert all(card["personal_chat"] and not card["pending"] for card in cards)
    assert all(card["agent_id"] == "my-chief" and not card["can_guide"] for card in cards)
    assert len({card["workspace_id"] for card in cards}) == 1
    assert client.get(PERSONAL).json()["items"] == cards[::-1]
    assert client.get(PERSONAL, headers={"x-test-user": "xiaozhang_demo"}).json() == {"items": []}
    assert not {card["group_id"] for card in cards}.intersection(
        task["group_id"] for task in team.list_team_tasks(db, uid)["tasks"]
    )
    with db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM organization_decisions").fetchone()
        assert not conn.execute(
            "SELECT 1 FROM deliverable_versions WHERE group_id=?", (a.json()["group_id"],)
        ).fetchone()
    snap = runs.org.control.snapshot(runs.org.principal(uid), a.json()["run_id"])
    view = RemoteSnapshot.model_validate(runs.view(uid, snap))
    assert result_excerpt(db, view) == "Result: Summarize notes"
    assert result_excerpt(db, view.model_copy(update={"generation": view.generation + 1})) is None
    assert result_excerpt(db, view.model_copy(update={"requirements_version": 2})) is None
    assert result_excerpt(db, view.model_copy(update={"status": "failed"})) is None
    assert client.get(URL, params=query, headers={"x-test-user": "xiaozhang_demo"}).json() == {
        "items": []
    }


def test_personal_task_stays_in_its_original_chat(personal_chat):
    client, runs, db, users = personal_chat

    async def draft(*args):
        return "Private result"

    runs.org.executor = draft
    body = {"source_id": "chief-thread", "instruction": "Private", "command_id": "one"}
    card = client.post("/api/organization/chat-coordination", json=body).json()
    client.portal.call(runs.org.drain, runs.org.principal(users["xiaoli"]), card["run_id"])
    for kind in ("bot_group", "chat_thread"):
        query = {"source_kind": kind, "source_id": "another"}
        response = client.post(URL, json={**query, "group_id": card["group_id"]})
        assert response.status_code == 403
        assert client.get(URL, params=query).json()["items"] == []
    with db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM organization_message_links").fetchone()[0] == 1
        # A pre-existing duplicate must not expose the original, even with an older timestamp.
        conn.execute(
            """INSERT INTO organization_message_links
               (group_id, source_kind, source_id, created_by, created_at)
               VALUES (?, 'chat_thread', 'another', ?, 0)""",
            (card["group_id"], users["xiaoli"]),
        )
    original = {"source_kind": "chat_thread", "source_id": "chief-thread"}
    assert client.get(URL, params={**original, "source_id": "another"}).json()["items"] == []
    (done,) = client.get(URL, params=original).json()["items"]
    assert done["result_excerpt"] == "Private result"
    assert done["status"] == "completed" and done["pending"] == []
    assert client.get(PERSONAL).json()["items"] == [done]

    client.portal.call(runs.org.revoke, users["xiaoli"], card["group_id"])
    (revoked,) = client.get(URL, params=original).json()["items"]
    assert revoked["revoked"] and revoked["result_excerpt"] is None
    assert revoked["pending"] == []


def test_stop_one_handoff_leaves_the_other_running_and_ignores_late_output(personal_chat):
    client, runs, _, users = personal_chat
    org = runs.org
    actor = org.principal(users["xiaoli"])
    started = {name: asyncio.Event() for name in ("one", "two")}
    release = asyncio.Event()

    async def executor(goal, node, prompt, write, cancel):
        name = goal.name
        started[name].set()
        await release.wait()
        write(name)
        return name

    org.executor = executor
    cards = {}
    try:
        for name in started:
            body = {"source_id": "chief-thread", "instruction": name, "command_id": name}
            card = client.post("/api/organization/chat-coordination", json=body).json()
            cards[name] = card
            client.portal.call(asyncio.wait_for, started[name].wait(), 5)
        stop = cards["two"]
        receipt = client.portal.call(
            org.submit,
            actor,
            Command(
                command_id="stop-two",
                kind="stop",
                target_type="team_task",
                target_id=stop["group_id"],
                run_id=stop["run_id"],
                generation=stop["generation"],
                requirements_version=stop["requirements_version"],
            ),
        )
        assert receipt.status == "stopping"
        query = {"source_kind": "chat_thread", "source_id": "chief-thread"}
        one, two = client.get(URL, params=query).json()["items"]
        assert one["status"] == "running" and one["can_stop"]
        assert two["status"] == "stopping" and not two["can_stop"]
    finally:
        client.portal.call(release.set)
        for card in cards.values():
            client.portal.call(org.drain, actor, card["run_id"])
    one, two = client.get(URL, params=query).json()["items"]
    assert one["status"] == "completed" and one["result_excerpt"] == "one"
    assert two["status"] == "stopped" and two["result_excerpt"] is None


def test_same_named_private_project_keeps_its_own_delivery_review(personal_chat):
    client, runs, db, users = personal_chat
    uid = users["xiaoli"]
    client.app.state.octop_server.services.settings_repo.set(
        f"ai_team:preset_roles:user:{uid}",
        json.dumps({"ai-executor": {"system_prompt": "Personal only"}}),
    )

    async def draft(*args):
        return "Text"

    runs.org.executor = draft
    body = {"source_id": "chief-thread", "instruction": "Personal", "command_id": "personal"}
    card = client.post("/api/organization/chat-coordination", json=body).json()
    actor = runs.org.principal(uid)
    client.portal.call(runs.org.drain, actor, card["run_id"])
    goal = runs.org.goals.read(uid, card["group_id"])
    assert goal.team_id is None and goal.project_id == "xiao-o"
    with db.connect() as conn:
        row = conn.execute(
            "SELECT pipeline_roles_json, pipeline_stage FROM bot_groups WHERE group_id=?",
            (goal.group_id,),
        ).fetchone()
    assert row["pipeline_stage"] == "completed"
    assert json.loads(row["pipeline_roles_json"])[0]["system_prompt"] == "Personal only"
    request = NewGoal(
        command_id="chat:project",
        project_id=goal.project_id,
        intent=Intent(goal="Project", visibility="private"),
    )
    project = client.portal.call(runs.org.create, uid, request)
    client.portal.call(runs.org.drain, actor, project.run_id)
    link = client.post(
        URL,
        json={
            "source_kind": "chat_thread",
            "source_id": "chief-thread",
            "group_id": project.target_id,
        },
    ).json()
    assert not link["personal_chat"] and link["workspace_id"] != goal.workspace_id
    assert link["status"] == "waiting" and link["pending"][0]["kind"] == "delivery"
    assert [item["group_id"] for item in client.get(PERSONAL).json()["items"]] == [goal.group_id]
    ids = {task["group_id"] for task in team.list_team_tasks(db, uid)["tasks"]}
    assert project.target_id in ids and goal.group_id not in ids


def test_guidance_during_drafting_replaces_stale_result_on_same_run(personal_chat):
    client, runs, _, users = personal_chat
    actor = runs.org.principal(users["xiaoli"])
    started, release = asyncio.Event(), asyncio.Event()
    prompts = []

    async def draft(goal, node, prompt, write, cancel):
        prompts.append(json.loads(prompt))
        if len(prompts) == 1:
            started.set()
            await release.wait()
            return "Discard me"
        return "Today's tasks"

    runs.org.executor = draft
    body = {"source_id": "chief-thread", "instruction": "All tasks", "command_id": "one"}
    card = client.post("/api/organization/chat-coordination", json=body).json()
    try:
        client.portal.call(asyncio.wait_for, started.wait(), 5)
        (running,) = client.get(PERSONAL).json()["items"]
        assert running["can_guide"] and running["status"] == "running"
        cmd = Command(
            command_id="guide-one",
            kind="append",
            text="Only today",
            target_type="team_task",
            target_id=card["group_id"],
            run_id=card["run_id"],
            generation=card["generation"],
            requirements_version=card["requirements_version"],
        )
        client.portal.call(runs.org.submit, actor, cmd)
        client.portal.call(runs.org.submit, actor, cmd)
        (updated,) = client.get(PERSONAL).json()["items"]
        assert updated["guidance"] == "Only today" and updated["result_excerpt"] is None
    finally:
        client.portal.call(release.set)
        client.portal.call(runs.org.drain, actor, card["run_id"])
    (done,) = client.get(PERSONAL).json()["items"]
    assert done["status"] == "completed" and not done["can_guide"] and not done["pending"]
    assert done["run_id"] == card["run_id"] and done["requirements_version"] == 2
    assert done["result_excerpt"] == "Today's tasks"
    assert [p["changes"] for p in prompts] == [[], ["Only today"]]
    assert prompts[1]["previous"] == []


def test_source_message_id_round_trips_for_coordination_and_team_links(personal_chat):
    client, runs, _, users = personal_chat
    uid = users["xiaoli"]

    async def draft(*args):
        return "Anchored result"

    runs.org.executor = draft
    body = {
        "source_id": "chief-thread",
        "instruction": "Anchor me",
        "command_id": "anchor-one",
        "source_message_id": "msg-user-101",
    }
    resp = client.post("/api/organization/chat-coordination", json=body)
    assert resp.status_code == 200, resp.text
    card = resp.json()
    assert card["source_message_id"] == "msg-user-101"
    client.portal.call(runs.org.drain, runs.org.principal(uid), card["run_id"])
    (listed,) = client.get(
        URL, params={"source_kind": "chat_thread", "source_id": "chief-thread"}
    ).json()["items"]
    assert listed["source_message_id"] == "msg-user-101"

    snap = start_goal(runs, uid, "Team anchored task")
    link_resp = client.post(
        URL,
        json={
            "group_id": snap.target_id,
            "source_kind": "chat_thread",
            "source_id": "team-thread",
            "source_message_id": "msg-team-202",
        },
    )
    assert link_resp.status_code == 200, link_resp.text
    assert link_resp.json()["source_message_id"] == "msg-team-202"


def test_private_turn_guides_only_explicit_task(personal_chat):
    from octop.infra.organization.message_links import MessageLinks
    from octop.infra.run_control import ControlError

    client, runs, _, users = personal_chat
    links = MessageLinks(runs)
    release = asyncio.Event()

    async def draft(goal, node, prompt, write, cancel):
        await release.wait()
        return "OK"

    runs.org.executor = draft
    args = (users["xiaoli"], "chief-thread")
    try:
        one, two = [
            client.portal.call(links.coordinate, *args, "Compare A/B. A: old. B: new.", key)
            for key in ("one", "two")
        ]
        with pytest.raises(ControlError, match="clarification_required"):
            client.portal.call(links.guide_turn, *args, "把刚才那个继续做", "m1")
        text = f"继续任务 {two.group_id}，只读，只返回文字"
        updated = client.portal.call(
            lambda: links.guide_turn(*args, text, "m2", task_id=two.group_id)
        )
        assert updated.run_id == two.run_id and updated.guidance == text
        items = {i.group_id: i for i in links.personal_progress(*args)}
        assert len(items) == 2 and items[one.group_id].guidance is None
    finally:
        client.portal.call(release.set)


@pytest.mark.parametrize(
    "instruction",
    [
        "请勿派发任务，比较 A/B",
        "只读",
        "比较 A/B，只提供 A：旧版",
        "请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。",
        "请安排「功能规划助手」整理需求",
    ],
)
def test_manual_target_must_exist_regardless_of_wording(personal_chat, instruction):
    client, runs, _, users = personal_chat
    response = client.post(
        "/api/organization/chat-coordination",
        json={
            "source_id": "chief-thread",
            "command_id": "guard",
            "instruction": instruction,
            "execution": {"assistant": "absent-id"},
        },
    )
    assert response.status_code == 409 and "expert_unavailable" in response.text
    assert not runs.org.goals.list_for(users["xiaoli"])
