"""Workspace session routes with real visibility and history repositories."""

from __future__ import annotations

import json
import shutil
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from octop.api.deps import current_user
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
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.history.projection import message_inputs
from octop.infra.users import resource_policy
from octop.infra.users.identity import User
from octop.infra.utils.paths import PathLayout

_PATH = "/api/workspace-sessions"


@dataclass
class _TestServer:
    app: FastAPI
    client: TestClient
    services: SharedServices
    manager: Mock
    hub: WebSocketHub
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

    def thread(self, agent_id: str, thread_id: str, user: User, *, last_active: int) -> None:
        self.services.thread_repo.insert(
            agent_id=agent_id,
            thread_id=thread_id,
            user_id=user.id,
            channel_type="dashboard",
            session_key=f"dashboard:{agent_id}:{user.id}",
            last_active=last_active,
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
        app = FastAPI()
        app.state.octop_server = SimpleNamespace(
            _started=True,
            services=services,
            app_runtime=SimpleNamespace(
                agent_registry=manager, gateway=SimpleNamespace(ws_hub=hub)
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
    server.thread("Chief", "active-thread", server.owner, last_active=100)
    server.thread("Chief", "newer-idle-thread", server.owner, last_active=300)
    server.thread("Chief", "private-thread", server.other, last_active=400)
    server.hub.mark_turn_active("active-thread")
    server.hub.mark_turn_active("private-thread")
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


@pytest.mark.parametrize("operation", ["start", "stop"])
def test_controls_reject_assistants_nonowners_and_missing_agents(
    server: _TestServer, tmp_path: Path, operation: str
) -> None:
    server.agent("assistant", tmp_path)
    server.agent(SETUP_DEFAULT_AGENT_ID, tmp_path)
    server.agent("shared", tmp_path, user=server.other, shared=True)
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
    getattr(server.manager, operation).assert_not_awaited()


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
