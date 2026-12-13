"""Workspace session routes with real visibility and history repositories."""

from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from starlette.types import Message

from octop.api.deps import current_user
from octop.api.routers import workspace_sessions
from octop.api.routers.workspace_sessions import router
from octop.config import OctopConfig
from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.experts.default_agent import SETUP_DEFAULT_AGENT_ID
from octop.infra.agents.manager import AgentManager
from octop.infra.bot_groups.ai_team_domain.code_sources import create_code_source
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import SharedServices, build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.steer import DiscardBundle, SteerCoordinator
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.history.projection import message_inputs
from octop.infra.users import resource_policy
from octop.infra.users.identity import User
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.sessions import WorkspaceAgentSession

_PATH = "/api/workspace-sessions"


@dataclass
class _TestServer:
    app: FastAPI
    client: TestClient
    services: SharedServices
    manager: Mock
    hub: WebSocketHub
    steer: Mock
    owner: User
    other: User
    admin: User
    loaded: set[str] = field(default_factory=set)

    def agent(
        self,
        agent_id: str,
        path: Path,
        *,
        user: User | None = None,
        kind: str = "expert",
        runner: str | None = None,
        backend: str = "local_shell",
        loaded: bool = True,
        shared: bool = False,
    ) -> None:
        self.services.agent_repo.create(
            agent_id=agent_id,
            name=agent_id,
            user_id=(user or self.owner).id,
            kind=kind,
            default_model="provider/model",
            config_json=json.dumps(
                {
                    "workspace_dir": str(path),
                    "backend": {"type": backend, "root_dir": str(path)},
                    "managed_runner": runner,
                }
            ),
        )
        if loaded:
            self.loaded.add(agent_id)
        self.services.agent_repo.set_state(agent_id, "running" if loaded else "stopped")
        if shared:
            self.services.agent_repo.set_shared(agent_id, True)

    def thread(
        self,
        agent_id: str,
        thread_id: str,
        user: User,
        *,
        last_active: int,
        title: str | None = None,
    ) -> None:
        self.services.thread_repo.insert(
            agent_id=agent_id,
            thread_id=thread_id,
            user_id=user.id,
            channel_type="dashboard",
            session_key=f"dashboard:{agent_id}:{user.id}",
            last_active=last_active,
            title=title,
        )

    def sign_in(self, user: User) -> None:
        self.app.dependency_overrides[current_user] = lambda: user


@pytest.fixture
def server(tmp_path: Path) -> Iterator[_TestServer]:
    paths = PathLayout(tmp_path / "octop")
    paths.root.mkdir()
    db = SqlitePool(paths.db)
    try:
        run_migrations(db)
        services = build_shared_services(db=db, paths=paths, config=OctopConfig())

        def create_user(username: str, role: str = "user") -> User:
            user_id = services.user_repo.create(username=username, role=role)
            return User(user_id, username, role, None, permissions=["chat"])

        manager = Mock(spec=AgentManager)
        hub = WebSocketHub()
        steer = Mock(spec=SteerCoordinator)
        steer.discard.return_value = None
        app = FastAPI()
        app.state.octop_server = SimpleNamespace(
            _started=True,
            services=services,
            app_runtime=SimpleNamespace(
                agent_registry=manager, gateway=SimpleNamespace(ws_hub=hub, steer=steer)
            ),
        )

        @app.exception_handler(OctopError)
        async def handle_error(_request: Request, exc: OctopError) -> JSONResponse:
            return JSONResponse(status_code=exc.status, content=exc.to_envelope())

        app.include_router(router, prefix=_PATH)
        with TestClient(app) as client:
            instance = _TestServer(
                app,
                client,
                services,
                manager,
                hub,
                steer,
                create_user("owner"),
                create_user("other"),
                create_user("admin", "admin"),
            )

            def get_agent(agent_id: str) -> object:
                if agent_id not in instance.loaded:
                    raise OctopError.localized(ErrorCode.AGENT_NOT_RUNNING)
                return object()

            async def start(agent_id: str) -> None:
                instance.loaded.add(agent_id)
                services.agent_repo.set_state(agent_id, "running")

            async def stop(agent_id: str) -> None:
                instance.loaded.discard(agent_id)
                services.agent_repo.set_state(agent_id, "stopped")

            manager.get_agent.side_effect = get_agent
            manager.start.side_effect = start
            manager.stop.side_effect = stop
            manager.is_agent_active.return_value = False
            manager.active_external_runner.return_value = None
            manager.effective_managed_runner.side_effect = lambda row: (
                AgentManager.effective_managed_runner(manager, row, json.loads(row.config_json))
            )
            yield instance
    finally:
        db.close()


def test_lists_grouped_sessions_and_filters_running_without_personal_assistants(
    server: _TestServer, tmp_path: Path
) -> None:
    server.sign_in(server.owner)
    project = tmp_path / "project"
    nested = project / "src"
    nested.mkdir(parents=True)
    registered = create_code_source(
        server.services.db,
        server.owner.id,
        source_type="local_dir",
        name="Project",
        location=str(project),
    )
    server.agent("local-model", project)
    # This name belongs to an ordinary execution agent. It has no chief identity.
    server.agent("Chief", nested, kind="managed", runner="codex")
    server.agent("stopped", project, loaded=False)
    server.agent("personal-chief", project, kind="managed", runner="claude_code")
    server.agent(SETUP_DEFAULT_AGENT_ID, project)
    server.services.settings_repo.set(chief_key(server.owner.id), "personal-chief")
    server.thread("Chief", "active-thread", server.owner, last_active=100, title="Implementation")
    server.thread("Chief", "newer-idle-thread", server.owner, last_active=300)
    server.thread("Chief", "private-thread", server.other, last_active=400)
    server.hub.mark_turn_active("active-thread")
    server.hub.mark_turn_active("private-thread")
    asyncio.run(
        server.hub.push_to_thread("active-thread", {"type": "turn.started", "turn_id": "t"})
    )
    asyncio.run(server.hub.push_to_thread("active-thread", {"type": "token", "content": "x" * 250}))
    server.services.thread_message_repo.append_if_ready(
        "active-thread",
        message_inputs(
            [
                HumanMessage(content="Please implement it"),
                AIMessage(content=[{"type": "text", "text": "Implemented the change"}]),
                ToolMessage(content="Internal tool output", tool_call_id="tool-1"),
            ]
        ),
    )

    response = server.client.get(_PATH)
    assert response.status_code == 200
    overview = response.json()
    assert overview["total_sessions"] == 3
    assert overview["running_sessions"] == 1
    (group,) = overview["workspaces"]
    assert group["workspace_id"] == registered["source_id"]
    assert group["workspace_name"] == "Project"
    assert Path(group["workspace_path"]) == project.resolve()
    assert group["running_count"] == 1
    sessions = {session["agent_id"]: session for session in group["sessions"]}
    assert set(sessions) == {"local-model", "Chief", "stopped"}
    assert sessions["Chief"] == {
        "agent_id": "Chief",
        "name": "Chief",
        "engine": "codex",
        "source": "acp",
        "status": "running",
        "active_thread_id": "active-thread",
        "active_thread_title": "Implementation",
        "is_turn_active": True,
        "live_draft_preview": "x" * 199 + "…",
        "recent_threads": [
            {
                "thread_id": "active-thread",
                "title": "Implementation",
                "is_active": True,
                "is_turn_active": True,
                "updated_at": 100,
            },
            {
                "thread_id": "newer-idle-thread",
                "title": "",
                "is_active": False,
                "is_turn_active": False,
                "updated_at": 300,
            },
        ],
        "last_message_preview": "Implemented the change",
        "updated_at": server.services.agent_repo.get("Chief").updated_at,
    }
    assert sessions["local-model"]["engine"] == "provider/model"
    assert sessions["local-model"]["source"] == "managed"
    assert sessions["local-model"]["status"] == "idle"
    assert sessions["stopped"]["status"] == "stopped"

    running = server.client.get(_PATH, params={"status": "running"}).json()
    assert running["total_sessions"] == running["running_sessions"] == 1
    assert running["workspaces"][0]["sessions"] == [sessions["Chief"]]
    assert server.client.get(_PATH, params={"status": "invalid"}).status_code == 422


def test_list_checks_agent_visibility_workspace_visibility_and_local_backend(
    server: _TestServer, tmp_path: Path
) -> None:
    common = tmp_path / "common"
    private = tmp_path / "private"
    common.mkdir()
    private.mkdir()
    create_code_source(
        server.services.db, server.owner.id, source_type="local_dir", location=str(common)
    )
    create_code_source(
        server.services.db, server.other.id, source_type="local_dir", location=str(private)
    )
    server.agent("shared-in-common", common, user=server.other, shared=True)
    server.agent("shared-in-private", private, user=server.other, shared=True)
    server.agent("private", common, user=server.other)
    server.agent("remote", common, backend="docker")
    server.agent("bridge:external", common)
    server.agent("other-chief", common, user=server.other, shared=True)
    server.services.settings_repo.set(chief_key(server.other.id), "other-chief")
    server.thread("shared-in-common", "other-user-thread", server.other, last_active=100)

    server.sign_in(server.owner)
    overview = server.client.get(_PATH).json()
    (group,) = overview["workspaces"]
    (session,) = group["sessions"]
    assert session["agent_id"] == "shared-in-common"
    assert session["active_thread_id"] is None
    assert session["last_message_preview"] == ""
    assert session["recent_threads"] == []
    assert session["live_draft_preview"] == ""
    assert str(private) not in json.dumps(overview)

    server.sign_in(server.admin)
    overview = server.client.get(_PATH).json()
    assert {
        session["agent_id"] for group in overview["workspaces"] for session in group["sessions"]
    } == {"shared-in-common", "shared-in-private", "private"}


def test_applies_workspace_root_policy_to_listing_and_controls(
    server: _TestServer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(resource_policy, "running_in_container", lambda: False)
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    server.services.user_policy_repo.set(
        server.owner.id, resource_policy.POLICY_WORKSPACE_ROOT_DIR, str(allowed)
    )
    server.agent("inside", allowed)
    server.agent("outside", tmp_path)
    server.sign_in(server.owner)

    groups = server.client.get(_PATH).json()["workspaces"]
    assert [session["agent_id"] for group in groups for session in group["sessions"]] == ["inside"]
    assert server.client.post(f"{_PATH}/outside/start").status_code == 400
    assert server.client.post(f"{_PATH}/outside/stop").status_code == 400
    assert server.client.post(f"{_PATH}/outside/cancel").status_code == 400
    server.manager.start.assert_not_awaited()
    server.manager.stop.assert_not_awaited()


def test_start_stop_calls_agent_manager_and_refreshes_session(
    server: _TestServer, tmp_path: Path
) -> None:
    server.agent("execute", tmp_path, kind="managed", runner="claude_code", loaded=False)
    server.sign_in(server.owner)
    started = server.client.post(f"{_PATH}/execute/start")
    assert started.status_code == 200
    assert started.json()["status"] == "idle"
    assert started.json()["source"] == "acp"
    assert started.json()["engine"] == "claude_code"
    server.manager.start.assert_awaited_once_with("execute")

    server.sign_in(server.admin)
    stopped = server.client.post(f"{_PATH}/execute/stop")
    assert stopped.status_code == 200
    assert stopped.json()["status"] == "stopped"
    server.manager.stop.assert_awaited_once_with("execute")


def test_reports_global_acp_runner_for_a_local_model_agent(
    server: _TestServer, tmp_path: Path
) -> None:
    server.agent("execute", tmp_path)
    server.manager.active_external_runner.return_value = "antigravity"
    server.manager.is_agent_active.return_value = True
    server.sign_in(server.owner)

    (group,) = server.client.get(_PATH, params={"status": "running"}).json()["workspaces"]
    (session,) = group["sessions"]
    assert session["agent_id"] == "execute"
    assert session["engine"] == "antigravity"
    assert session["source"] == "acp"
    assert session["is_turn_active"]
    assert session["active_thread_title"] == session["live_draft_preview"] == ""


@pytest.mark.parametrize("operation", ["start", "stop", "cancel"])
def test_controls_reject_assistants_nonowners_and_missing_agents(
    server: _TestServer, tmp_path: Path, operation: str
) -> None:
    server.agent("assistant", tmp_path)
    server.agent(SETUP_DEFAULT_AGENT_ID, tmp_path)
    server.agent("shared", tmp_path, user=server.other, shared=True)
    server.agent("remote", tmp_path, backend="docker")
    server.services.settings_repo.set(chief_key(server.owner.id), "assistant")

    assert server.client.get(_PATH).status_code == 401
    assert server.client.post(f"{_PATH}/shared/{operation}").status_code == 401
    server.sign_in(server.owner)
    assert server.client.post(f"{_PATH}/shared/{operation}").status_code == 403
    for user in (server.owner, server.admin):
        server.sign_in(user)
        assert server.client.post(f"{_PATH}/assistant/{operation}").status_code == 403
        assert (
            server.client.post(f"{_PATH}/{SETUP_DEFAULT_AGENT_ID}/{operation}").status_code == 403
        )
        assert server.client.post(f"{_PATH}/missing/{operation}").status_code == 404
        assert server.client.post(f"{_PATH}/remote/{operation}").status_code == 400
    server.manager.cancel_stream.assert_not_called()
    server.steer.mark_cancelling.assert_not_called()
    server.steer.discard.assert_not_called()
    server.manager.start.assert_not_awaited()
    server.manager.stop.assert_not_awaited()


def test_unregistered_owned_workspace_uses_stable_id_and_current_branch(
    server: _TestServer, tmp_path: Path
) -> None:
    git = shutil.which("git")
    if git is None:
        pytest.skip("Git is unavailable")
    project = tmp_path / "unregistered"
    subprocess.run([git, "init", "-q", str(project)], check=True)
    subprocess.run(
        [git, "symbolic-ref", "HEAD", "refs/heads/feature/session"], cwd=project, check=True
    )
    server.agent("first", project)
    server.agent("second", project)
    server.sign_in(server.owner)

    (group,) = server.client.get(_PATH).json()["workspaces"]
    assert group["branch"] == "feature/session"
    assert Path(group["workspace_path"]) == project.resolve()
    assert {session["agent_id"] for session in group["sessions"]} == {"first", "second"}
    assert server.client.get(_PATH).json()["workspaces"][0]["workspace_id"] == group["workspace_id"]


def test_recent_threads_prioritize_live_turn_even_outside_default_page(
    server: _TestServer, tmp_path: Path
) -> None:
    server.agent("execute", tmp_path)
    for index in range(1, 53):
        server.thread("execute", f"t{index}", server.owner, last_active=index)
    server.hub.mark_turn_active("t1")
    server.sign_in(server.owner)
    (session,) = server.client.get(_PATH).json()["workspaces"][0]["sessions"]
    assert [item["thread_id"] for item in session["recent_threads"]] == [
        "t1",
        "t52",
        "t51",
        "t50",
        "t49",
        "t48",
        "t47",
        "t46",
    ]
    assert session["active_thread_id"] == "t1"
    assert server.client.post(f"{_PATH}/execute/cancel").status_code == 200
    server.manager.cancel_stream.assert_called_once_with("execute", "t1")


def test_legacy_session_payload_defaults_and_openapi_contract(server: _TestServer) -> None:
    session = WorkspaceAgentSession.model_validate(
        {
            "agent_id": "execute",
            "name": "Execute",
            "source": "managed",
            "engine": "octop",
            "status": "idle",
            "active_thread_id": None,
            "last_message_preview": "",
            "updated_at": None,
        }
    )
    assert session.active_thread_title == session.live_draft_preview == ""
    assert session.recent_threads == []
    assert session.is_turn_active is False
    paths = server.app.openapi()["paths"]
    stream = paths[f"{_PATH}/stream"]["get"]
    cancel = paths[f"{_PATH}/{{agent_id}}/cancel"]["post"]
    assert stream["summary"] == "Stream live workspace execution session snapshots"
    assert stream["tags"] == cancel["tags"] == ["workspace"]
    assert set(stream["responses"]["200"]["content"]) == {"text/event-stream"}
    assert cancel["summary"] == "Cancel the active turn of a local execution agent"
    assert not cancel["requestBody"].get("required")
    assert cancel["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/WorkspaceAgentSession"
    )


def test_cancel_active_turn_discards_queue_and_returns_fresh_snapshot(
    server: _TestServer, tmp_path: Path
) -> None:
    server.sign_in(server.owner)
    server.agent("execute", tmp_path)
    server.thread("execute", "active", server.owner, last_active=10)
    server.thread("execute", "latest", server.owner, last_active=20)
    server.hub.mark_turn_active("active")
    send = AsyncMock()
    server.hub.register("chat", send)
    server.hub.subscribe("active", "chat")
    server.steer.discard.return_value = DiscardBundle("turn", ["c1"], ["p1"], "turn_cancelled", 2)
    server.manager.cancel_stream.side_effect = lambda _, tid: server.hub.mark_turn_idle(tid)

    response = server.client.post(f"{_PATH}/execute/cancel")
    assert response.status_code == 200
    assert response.json()["status"] == "idle"
    assert response.json()["is_turn_active"] is False
    assert response.json()["active_thread_id"] == "latest"
    server.steer.mark_cancelling.assert_called_once_with("active")
    server.steer.discard.assert_called_once_with("active", reason="turn_cancelled")
    server.manager.cancel_stream.assert_called_once_with("execute", "active")
    send.assert_awaited_once_with(
        {
            "type": "steer.discarded",
            "seq": 2,
            "client_pending_ids": ["c1"],
            "pending_ids": ["p1"],
            "turn_id": "turn",
            "reason": "turn_cancelled",
            "thread_id": "active",
        }
    )
    server.manager.stop.assert_not_awaited()


def test_cancel_explicit_thread_checks_agent_and_visibility_before_side_effects(
    server: _TestServer, tmp_path: Path
) -> None:
    server.sign_in(server.owner)
    server.agent("execute", tmp_path, shared=True)
    server.agent("another", tmp_path)
    url = f"{_PATH}/execute/cancel"
    assert server.client.post(url, json={}).json()["active_thread_id"] is None
    server.thread("execute", "private", server.other, last_active=30)
    server.thread("another", "wrong-agent", server.owner, last_active=20)
    server.thread("execute", "contributed", server.other, last_active=10)
    server.services.thread_repo.set_contributed("contributed", True)
    server.thread("execute", "active", server.owner, last_active=5)
    server.hub.mark_turn_active("active")
    for thread_id in ("missing", "private", "wrong-agent", ""):
        assert server.client.post(url, json={"thread_id": thread_id}).status_code == 404
    server.steer.mark_cancelling.assert_not_called()
    server.steer.discard.assert_not_called()
    server.manager.cancel_stream.assert_not_called()
    response = server.client.post(url, json={"thread_id": "contributed"})
    assert response.status_code == 200
    assert response.json()["active_thread_id"] == "active"
    server.manager.cancel_stream.assert_called_once_with("execute", "contributed")


@pytest.mark.parametrize("asgi_version", ["2.3", "2.4"])
async def test_stream_sends_snapshot_keepalive_and_changed_snapshot_then_disconnects(
    server: _TestServer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, asgi_version: str
) -> None:
    assert server.client.get(f"{_PATH}/stream").status_code == 401
    server.sign_in(server.owner)
    assert server.client.get(f"{_PATH}/stream?status=invalid").status_code == 422
    server.agent("execute", tmp_path)
    server.thread("execute", "work", server.owner, last_active=10)
    monkeypatch.setattr(workspace_sessions, "_POLL_SECONDS", 0.001)
    monkeypatch.setattr(workspace_sessions, "_KEEPALIVE_SECONDS", 0.0)
    incoming: asyncio.Queue[Message] = asyncio.Queue()
    incoming.put_nowait({"type": "http.request", "body": b""})
    frames: list[str] = []

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            assert message["status"] == 200
            headers = dict(message["headers"])
            assert headers[b"content-type"].startswith(b"text/event-stream")
            assert headers[b"cache-control"] == b"no-cache"
            assert headers[b"x-accel-buffering"] == b"no"
        elif message.get("body"):
            frames.append(message["body"].decode())
            if len(frames) == 2:
                server.hub.mark_turn_active("work")
            elif len(frames) == 3:
                incoming.put_nowait({"type": "http.disconnect"})
            assert len(frames) <= 3

    scope = {
        "type": "http",
        "asgi": {"spec_version": asgi_version},
        "http_version": "1.1",
        "method": "GET",
        "path": f"{_PATH}/stream",
        "query_string": b"status=running",
        "headers": [],
    }
    await asyncio.wait_for(server.app(scope, incoming.get, send), timeout=5)
    initial, keepalive, updated = frames
    prefix = "event: snapshot\ndata: "
    assert initial.startswith(prefix) and initial.endswith("\n\n")
    assert json.loads(initial[len(prefix) :]) == {
        "workspaces": [],
        "total_sessions": 0,
        "running_sessions": 0,
    }
    assert keepalive == ": keepalive\n\n"
    assert updated.startswith(prefix) and updated.endswith("\n\n")
    overview = json.loads(updated[len(prefix) :])
    assert overview["running_sessions"] == 1
    assert overview["workspaces"][0]["sessions"][0]["active_thread_id"] == "work"
