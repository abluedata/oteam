"""Dispatch through the HTTP route, a real dashboard channel and per-thread WebSocket hub."""

from __future__ import annotations

import asyncio
import json
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from octop_gateway.manager import ChannelManager
from tests.unit.organization.test_message_links import URL, start_goal
from tests.unit.organization.test_message_links import env as env

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.manager import AgentManager
from octop.infra.bot_groups.ai_team_domain.code_sources import create_code_source
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.ws.ws_channel import WS_CHANNEL_ID, WebSocketChannel
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.history.projection import message_inputs
from octop.infra.organization.goals import NewGoal
from octop.infra.organization.routing import Intent


@pytest.fixture
def dispatch(env, tmp_path):
    client, runs, _, users = env
    owner, other = users["xiaoli"], users["xiaozhang_demo"]
    server = client.app.state.octop_server
    services = server.services
    hub = WebSocketHub()
    manager = Mock(spec=AgentManager)
    loaded = set()
    manager.is_agent_active.return_value = False
    manager.effective_managed_runner.return_value = None
    manager.resolve_fallback_model_ref.return_value = "default-model"

    def get_agent(aid):
        if aid not in loaded:
            raise OctopError.localized(ErrorCode.AGENT_NOT_RUNNING)
        return object()

    manager.get_agent.side_effect = get_agent
    manager.start.side_effect = loaded.add
    received, frames = [], []
    streaming, ended = Event(), Event()
    release = asyncio.Event()

    async def chunks(msg):
        received.append(msg)
        yield {"type": "token", "content": "Working"}
        yield {"type": "tool_call_chunk", "name": "read"}
        streaming.set()
        await release.wait()
        if "simulate failure" in msg.text:
            raise RuntimeError("simulated failure")
        yield {"type": "done"}

    async def subscriber(frame):
        frames.append(frame)
        if frame["type"] == "turn.ended":
            ended.set()

    channel = WebSocketChannel(SimpleNamespace(iter_turn_chunks=chunks), hub=hub)
    channels = ChannelManager({WS_CHANNEL_ID: channel})
    server.app_runtime = SimpleNamespace(
        agent_registry=manager, gateway=SimpleNamespace(ws_hub=hub, channel_manager=channels)
    )
    project = tmp_path / "project"
    project.mkdir()
    source = create_code_source(
        services.db,
        owner,
        source_type="local_dir",
        name="Project",
        location=str(project),
        project_id="release",
        is_admin=True,
    )
    source_id = source["source_id"]

    def agent(aid, *, uid=owner, running=False, path=project, shared=False, backend="filesystem"):
        services.agent_repo.create(
            agent_id=aid,
            name=aid,
            user_id=uid,
            config_json=json.dumps({"backend": {"type": backend}, "workspace_dir": str(path)}),
        )
        services.agent_repo.set_shared(aid, shared)
        if running:
            loaded.add(aid)

    def thread(aid, tid, *, uid=owner, timestamp=10):
        services.thread_repo.insert(
            agent_id=aid,
            thread_id=tid,
            user_id=uid,
            channel_type="dashboard",
            session_key=f"session-{tid}",
            last_active=timestamp,
        )

    def subscribe(tid):
        hub.register("browser", subscriber)
        hub.subscribe(tid, "browser")

    query = {"source_kind": "chat_thread", "source_id": "router-chat"}
    goal = start_goal(runs, owner, "Review release\nCheck the deliverables", source_ids=[source_id])
    gid = goal.target_id
    assert client.post(URL, json={**query, "group_id": gid}).status_code == 200

    def post(body=None, **kwargs):
        return client.post(f"{URL}/{gid}/dispatch", json=body or {}, **kwargs)

    def listing():
        response = client.get(URL, params=query)
        assert response.status_code == 200, response.text
        return response.json()["items"][0]

    yield SimpleNamespace(
        client=client,
        runs=runs,
        owner=owner,
        other=other,
        services=services,
        manager=manager,
        hub=hub,
        channels=channels,
        received=received,
        frames=frames,
        streaming=streaming,
        ended=ended,
        release=release,
        project=project,
        source_id=source_id,
        query=query,
        gid=gid,
        agent=agent,
        thread=thread,
        subscribe=subscribe,
        post=post,
        listing=listing,
    )
    client.portal.call(release.set)
    for tid in {msg.metadata["thread_id"] for msg in received}:
        client.portal.call(
            channels.run_in_session, WS_CHANNEL_ID, f"thread:{tid}", lambda: asyncio.sleep(0)
        )


def test_prefers_resident_and_visible_active_thread_with_live_stream(dispatch, tmp_path):
    d = dispatch
    for aid in ("main", "chief", "other-chief", "cold", "no-history", "resident", "wrong-root"):
        d.agent(
            aid,
            running=aid != "cold",
            uid=d.other if aid == "other-chief" else d.owner,
            shared=aid == "other-chief",
            path=tmp_path if aid == "wrong-root" else d.project,
        )
        if aid != "no-history":
            d.thread(aid, f"{aid}-old")
    d.services.settings_repo.set(chief_key(d.owner), "chief")
    d.services.settings_repo.set(chief_key(d.other), "other-chief")
    d.thread("resident", "newer-idle", timestamp=500)
    d.thread("resident", "private", uid=d.other, timestamp=1000)
    d.hub.mark_turn_active("private")
    tid = "resident-old"
    d.hub.mark_turn_active(tid)
    d.services.thread_message_repo.append_if_ready(
        tid,
        message_inputs(
            [
                AIMessage(content="Previous output"),
                ToolMessage(content="secret tool data", tool_call_id="1"),
            ]
        ),
    )
    (capsule,) = d.listing()["dispatched_agents"]
    assert capsule == {
        "agent_id": "resident",
        "name": "resident",
        "engine": "default-model",
        "workspace_id": d.source_id,
        "workspace_name": "Project",
        "status": "running",
        "active_thread_id": tid,
        "live_preview": "Previous output",
        "reused_session": True,
    }
    d.subscribe(tid)
    query2 = {"source_kind": "bot_group", "source_id": "second"}
    d.client.post(URL, json={**query2, "group_id": d.gid})
    response = d.post({**d.query, "instruction": "Check the version"})
    assert response.status_code == 200, response.text
    card = response.json()
    assert card["source_id"] == d.query["source_id"] and card["agent_id"] == "resident"
    assert card["dispatched_agents"] == [capsule]
    assert d.streaming.wait(4)
    (msg,) = d.received
    assert msg.tenant_id == "resident" and msg.metadata["thread_id"] == tid
    assert msg.channel_subject.subject_id == str(d.owner)
    assert all(
        s in msg.text
        for s in ("Review release", "Check the deliverables", "Check the version", "本工作区")
    )
    assert d.listing()["dispatched_agents"][0]["live_preview"] == "Working"
    assert d.client.get(URL, params=query2).json()["items"][0]["agent_id"] == "resident"
    d.client.portal.call(d.release.set)
    assert d.ended.wait(4)
    assert {frame["type"] for frame in d.frames} >= {
        "user",
        "token",
        "tool_call_chunk",
        "done",
        "turn.ended",
    }
    assert all(frame["thread_id"] == tid for frame in d.frames)
    d.manager.start.assert_not_awaited()
    assert not d.hub.is_turn_active(tid)
    assert d.listing()["dispatched_agents"][0]["status"] == "idle"


def test_cold_start_and_new_thread_then_reuse(dispatch):
    d = dispatch
    d.agent("worker")
    d.thread("worker", "invisible", uid=d.other)
    first = d.post()
    assert first.status_code == 200, first.text
    (c,) = first.json()["dispatched_agents"]
    tid = c["active_thread_id"]
    assert tid and tid != "invisible" and c["reused_session"] is False
    row = d.services.thread_repo.get(tid)
    assert (row.user_id, row.agent_id, row.channel_type) == (d.owner, "worker", "dashboard")
    d.manager.start.assert_awaited_once_with("worker")
    assert d.streaming.wait(4)
    d.subscribe(tid)
    second = d.post({"agent_id": "worker", "instruction": "simulate failure"})
    (c,) = second.json()["dispatched_agents"]
    assert c["active_thread_id"] == tid and c["reused_session"] is True
    assert len(d.received) == 1
    done = Event()

    async def failed(frame):
        d.frames.append(frame)
        if frame["type"] == "turn.ended" and frame.get("failed"):
            done.set()

    d.hub.register("observer", failed)
    d.hub.subscribe(tid, "observer")
    d.client.portal.call(d.release.set)
    assert done.wait(4)
    assert any(f["type"] == "error" for f in d.frames)
    assert not d.hub.is_turn_active(tid)
    assert len(d.services.thread_repo.list_visible(agent_id="worker", user_id=d.owner)) == 1


@pytest.mark.parametrize(
    "target",
    ["main", "chief", "other-chief", "private", "disabled", "bridge:peer", "remote", "shared-cold"],
)
def test_forbidden_explicit_target_has_no_side_effect(dispatch, target):
    d = dispatch
    foreign = target in {"other-chief", "private", "shared-cold"}
    d.agent(
        target,
        uid=d.other if foreign else d.owner,
        shared=target in {"other-chief", "shared-cold"},
        backend="docker" if target == "remote" else "filesystem",
    )
    if target in {"chief", "other-chief"}:
        d.services.settings_repo.set(chief_key(d.other if foreign else d.owner), target)
    if target == "disabled":
        d.services.agent_repo.set_enabled(target, False)
    response = d.post({"agent_id": target})
    assert response.status_code == 403 and response.json()["error"]["code"] == "FORBIDDEN"
    assert d.listing()["agent_id"] is None
    assert d.services.thread_repo.list_ids_for_agent(target) == set()
    d.manager.start.assert_not_awaited()
    assert not d.received


def test_execute_permission_checked_before_side_effects(dispatch):
    d = dispatch
    d.agent("worker")
    assert d.post(headers={"x-test-user": "xiaozhang_demo"}).status_code == 403
    asyncio.run(d.runs.org.revoke(d.owner, d.gid))
    assert d.post().status_code == 403
    assert d.listing()["agent_id"] is None
    assert not d.services.thread_repo.list_ids_for_agent("worker")
    d.manager.start.assert_not_awaited()


def test_queued_dispatch_observes_revocation(dispatch):
    d = dispatch
    d.agent("worker", running=True)
    d.thread("worker", "existing")
    assert d.post().status_code == 200
    assert d.streaming.wait(4)
    assert d.post().status_code == 200
    asyncio.run(d.runs.org.revoke(d.owner, d.gid))
    d.client.portal.call(d.release.set)
    d.client.portal.call(
        d.channels.run_in_session, WS_CHANNEL_ID, "thread:existing", lambda: asyncio.sleep(0)
    )
    assert len(d.received) == 1
    assert not d.hub.is_turn_active("existing")


def test_start_returning_without_a_live_handle_fails_dispatch(dispatch):
    d = dispatch
    d.agent("cold")
    d.manager.start.side_effect = None
    response = d.post()
    assert response.json()["error"]["code"] == "AGENT_NOT_RUNNING"
    assert response.status_code == 409
    d.manager.start.assert_awaited_once_with("cold")
    assert not d.services.thread_repo.list_ids_for_agent("cold")
    assert d.listing()["agent_id"] is None and not d.received


def test_shared_resident_can_execute_and_create_source_link(dispatch):
    d = dispatch
    d.agent("shared", uid=d.other, shared=True, running=True)
    resp = d.post({"agent_id": "shared", "source_kind": "chat_thread", "source_id": "new"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["source_id"] == "new"
    assert d.streaming.wait(4)
    d.manager.start.assert_not_awaited()
    assert d.listing()["agent_id"] == "shared"


def test_group_restricted_shared_agent_and_admin_start(dispatch):
    from octop.api.deps import current_user
    from octop.infra.users.identity import User

    d = dispatch
    d.agent("restricted", uid=d.other, shared=True, running=True)
    group = d.services.user_group_repo.create(name="Other audience", description=None)
    d.services.resource_group_grant_repo.replace("expert", "restricted", [group.user_group_id])
    assert d.post({"agent_id": "restricted"}).status_code == 403
    assert not d.listing()["dispatched_agents"]
    d.agent("private-owner", uid=d.other)
    d.services.user_repo.set_role(d.owner, "admin")
    d.client.app.dependency_overrides[current_user] = lambda: User(d.owner, "xiaoli", "admin", None)
    response = d.post({"agent_id": "private-owner"})
    assert response.status_code == 200, response.text
    assert d.streaming.wait(4)
    d.manager.start.assert_awaited_once_with("private-owner")


def test_project_match_without_sources_and_missing_or_failed_agent(dispatch, tmp_path):
    d = dispatch
    d.agent("elsewhere", path=tmp_path)
    assert d.post().json()["error"]["code"] == "AGENT_NOT_FOUND"
    assert d.post({"no_such_field": 1}).status_code == 422
    d.agent("worker")
    d.manager.start.side_effect = OctopError.localized(ErrorCode.AGENT_FAILED)
    failed = d.post()
    assert failed.status_code == 500 and failed.json()["error"]["code"] == "AGENT_FAILED"
    assert d.listing()["agent_id"] is None and not d.services.thread_repo.list_ids_for_agent(
        "worker"
    )
    request = NewGoal(
        command_id="project-match", project_id="release", intent=Intent(goal="Project only")
    )
    snap = d.runs.org.goals.intake(d.runs.org.principal(d.owner), request)
    card = d.client.post(URL, json={**d.query, "group_id": snap.target_id}).json()
    assert [c["agent_id"] for c in card["dispatched_agents"]] == ["worker"]
