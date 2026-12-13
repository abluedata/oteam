"""Local session routes with caller-scoped SQLite data and hermetic CLI transports."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from acp import RequestError
from tests.unit.api import test_workspace_sessions

from octop.api.routers import local_sessions
from octop.infra.agents.bot_workspace import chief_key
from octop.infra.bot_groups.ai_team_domain.code_sources import create_code_source
from octop.infra.users.resource_policy import POLICY_WORKSPACE_ROOT_DIR
from octop.infra.workspaces import (
    local_sessions_acp as acp,
)
from octop.infra.workspaces import (
    local_sessions_cli as cli,
)
from octop.infra.workspaces import (
    local_sessions_discovery as discovery,
)
from octop.infra.workspaces import (
    local_sessions_runtime as runtime,
)
from octop.infra.workspaces import (
    local_sessions_workspaces as spaces,
)
from octop.infra.workspaces.local_sessions_types import LocalSessionSummary

workspace_server = test_workspace_sessions.server

PATH = "/api/local-sessions"


@pytest.fixture
def hub(workspace_server, tmp_path, monkeypatch):
    server = workspace_server
    monkeypatch.setenv("OCTOP_CODEX_SESSIONS_DIR", str(tmp_path / "codex"))
    monkeypatch.setenv("OCTOP_CLAUDE_PROJECTS_DIR", str(tmp_path / "claude"))
    monkeypatch.setenv("OCTOP_DISABLE_EXTERNAL_ACP_PROBE", "1")
    monkeypatch.setenv("OCTOP_IN_CONTAINER", "0")
    monkeypatch.setattr(local_sessions, "_runtime", runtime.LocalSessionRuntime())
    # pytest projects also live in the OS temp tree. Designate only "probe" as
    # ephemeral within this fixture and separately exercise the real temp rule.
    monkeypatch.setattr(discovery, "ephemeral", lambda p: p.is_relative_to(tmp_path / "probe"))
    server.app.include_router(local_sessions.router, prefix=PATH)
    server.sign_in(server.admin)
    return server


def write_log(path, entries):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(e) for e in entries) + "\n", encoding="utf8")


def codex_message(role, text):
    return {
        "type": "response_item",
        "timestamp": "2025-04-01T00:00:00Z",
        "payload": {
            "type": "message",
            "role": role,
            "content": [{"type": "input_text" if role == "user" else "output_text", "text": text}],
        },
    }


def codex_log(tmp, sid, cwd, messages=()):
    file = tmp / "codex" / "2025" / f"{sid}.jsonl"
    write_log(
        file,
        [
            {
                "type": "session_meta",
                "payload": {
                    "id": sid,
                    "cwd": str(cwd),
                    "model_provider": "openai",
                    "git": {"branch": "topic"},
                },
            },
            *messages,
        ],
    )
    return file


def register(hub, path, name):
    path.mkdir(parents=True, exist_ok=True)
    return create_code_source(
        hub.services.db, hub.admin.id, source_type="local_dir", location=str(path), name=name
    )["source_id"]


def test_codex_cleanup_empty_workspaces_cache_and_detail(hub, tmp_path):
    project = tmp_path / "project"
    project_id = register(hub, project, "Project")
    empty_id = register(hub, tmp_path / "empty", "Empty")
    cwd = project / "src"
    cwd.mkdir()
    file = codex_log(
        tmp_path,
        "real",
        cwd,
        [
            codex_message("developer", "internal"),
            *(
                codex_message("user", prefix + " ...")
                for prefix in (
                    "# AGENTS.md instructions",
                    "<permissions instructions>",
                    "<environment_context>",
                    "<INSTRUCTIONS>",
                    "<collaboration_mode>",
                )
            ),
            codex_message(
                "user",
                "[cospan delegation context]\n- metadata\n\n[Task]\nFix the layout\nSecond line",
            ),
            codex_message("assistant", "Finished"),
        ],
    )
    codex_log(tmp_path, "probe", tmp_path / "probe")
    assert spaces.ephemeral(tmp_path)
    data = hub.client.get(PATH).json()
    assert data["total_sessions"] == 1
    assert data["running_sessions"] == 0
    assert [e["provider"] for e in data["engines"]] == [
        "antigravity",
        "codex",
        "claude_code",
        "oteam",
    ]
    assert [g["workspace_id"] for g in data["workspaces"]] == [empty_id, project_id, "default"]
    assert data["workspaces"][0]["session_count"] == 0
    (summary,) = data["recent"]
    assert summary["workspace_id"] == project_id
    assert Path(summary["cwd"]) == cwd
    assert (summary["title"], summary["preview"], summary["model"], summary["branch"]) == (
        "Fix the layout",
        "Finished",
        "openai",
        "topic",
    )
    params = {"session_key": "codex:real"}
    detail = hub.client.get(f"{PATH}/detail", params=params).json()
    assert [(m["role"], m["content"]) for m in detail["messages"]] == [
        ("user", "Fix the layout\nSecond line"),
        ("assistant", "Finished"),
    ]
    with file.open("a", encoding="utf8") as stream:
        stream.write(json.dumps(codex_message("assistant", "New preview")) + "\n")
    assert hub.client.get(PATH).json()["recent"][0]["preview"] == "New preview"
    assert (
        hub.client.get(f"{PATH}/detail", params={"session_key": "codex:probe"}).status_code == 404
    )


def test_claude_history_and_allowed_root(hub, tmp_path):
    cwd = tmp_path / "project"
    cwd.mkdir()
    entries = [
        {
            "type": role,
            "cwd": str(cwd),
            "sessionId": "cc",
            "timestamp": "2025-01-01T00:00:00Z",
            "message": {"role": role, "content": content},
            **extra,
        }
        for role, content, extra in [
            ("user", "Hidden sidechain", {"isSidechain": True}),
            ("user", "internal", {"isMeta": True}),
            ("user", "<command-name>/model</command-name>", {}),
            ("user", "Describe the project", {}),
            (
                "assistant",
                [
                    {"type": "thinking", "thinking": "Inspect"},
                    {"type": "tool_use", "name": "Read"},
                    {"type": "text", "text": "Description"},
                ],
                {"effort": "high"},
            ),
        ]
    ]
    entries[-1]["message"]["model"] = "sonnet"
    write_log(tmp_path / "claude" / "project-name" / "cc.jsonl", entries)
    params = {"session_key": "claude_code:cc"}
    data = hub.client.get(f"{PATH}/detail", params=params).json()
    assert data["session"]["title"] == "Describe the project"
    assert data["session"]["effort"] == "high"
    assert len(data["messages"]) == 2
    assert data["messages"][1] == {
        "message_id": "4",
        "role": "assistant",
        "content": "Description",
        "thinking": "Inspect",
        "tool_summary": "Read",
        "model": "sonnet",
        "effort": "high",
        "created_at": 1735689600,
    }
    outside = tmp_path / "other"
    outside.mkdir()
    hub.services.user_policy_repo.set(hub.admin.id, POLICY_WORKSPACE_ROOT_DIR, str(outside))
    assert hub.client.get(PATH).json()["recent"] == []
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 404
    assert (
        hub.client.post(
            f"{PATH}/create",
            json={
                "workspace_id": "local-project",
                "workspace_path": str(cwd),
                "provider": "codex",
                "prompt": "go",
            },
        ).status_code
        == 403
    )


def test_git_worktree_group_and_creation(hub, tmp_path):
    git = shutil.which("git")
    if not git:
        pytest.skip("Git unavailable")
    repo = tmp_path / "project"
    parent = register(hub, repo, "Parent")
    tree = repo / ".worktrees" / "architecture"
    subprocess.run([git, "init", "-q", str(repo)], check=True)
    # Register an unborn linked worktree using Git's on-disk representation.
    # This works on older versions of Git that lack worktree add --orphan.
    link = repo / ".git" / "worktrees" / "architecture"
    link.mkdir(parents=True)
    tree.mkdir(parents=True)
    (tree / ".git").write_text(f"gitdir: {link.as_posix()}\n", encoding="utf8")
    (link / "gitdir").write_text((tree / ".git").as_posix() + "\n", encoding="utf8")
    (link / "commondir").write_text("../..\n", encoding="utf8")
    (link / "HEAD").write_text("ref: refs/heads/architecture\n", encoding="utf8")
    codex_log(tmp_path, "child", tree / "src")
    data = hub.client.get(PATH).json()
    (child,) = [g for g in data["workspaces"] if g["is_worktree"]]
    assert child["parent_workspace_id"] == parent
    assert child["workspace_name"] == "architecture"
    assert child["branch"] == "architecture"
    assert child["sessions"] == data["recent"]
    assert (
        spaces.creation_workspace(hub.services, hub.admin, child["workspace_id"], None).root == tree
    )


@pytest.mark.parametrize("provider", ["codex", "claude_code", "antigravity"])
def test_external_authorization_precedes_all_host_access(hub, tmp_path, monkeypatch, provider):
    hub.sign_in(hub.owner)
    scan = Mock(side_effect=AssertionError("unexpected host scan"))
    monkeypatch.setattr(discovery, "file_sessions", scan)
    monkeypatch.setattr(discovery, "list_antigravity_sessions", scan)
    hub.agent("execute", tmp_path)
    hub.agent("main", tmp_path)
    hub.agent("Chief", tmp_path)
    hub.services.settings_repo.set(chief_key(hub.owner.id), "Chief")
    for agent in ["execute", "main", "Chief"]:
        hub.thread(agent, "thread-" + agent, hub.owner, last_active=100)
    hub.thread("execute", "private", hub.other, last_active=101)
    hub.services.thread_repo.insert(
        thread_id="group",
        agent_id="execute",
        user_id=hub.owner.id,
        channel_type="octop_bot_group",
        session_key="group",
    )
    data = hub.client.get(PATH).json()
    assert [s["session_key"] for s in data["recent"]] == ["oteam:execute:thread-execute"]
    for route in ["detail", "turn-stream"]:
        assert (
            hub.client.get(
                f"{PATH}/{route}", params={"session_key": f"{provider}:missing"}
            ).status_code
            == 403
        )
    for route, body in [
        ("create", {"workspace_id": "default", "provider": provider, "prompt": "go"}),
        ("send", {"session_key": f"{provider}:s", "prompt": "go"}),
        ("cancel", {"session_key": f"{provider}:s"}),
    ]:
        assert hub.client.post(f"{PATH}/{route}", json=body).status_code == 403
    scan.assert_not_called()


def test_oteam_create_reuse_and_cancel(hub, tmp_path):
    cwd = tmp_path / "repo"
    key = register(hub, cwd, "Repo")
    hub.agent("main", cwd, user=hub.admin)

    def provision(spec):
        assert spec.config == {"workspace_dir": str(cwd)}
        assert spec.name == "Repo 执行助手"
        assert spec.user_id == hub.admin.id
        hub.agent("worker", cwd, user=hub.admin)
        return hub.services.agent_repo.get("worker")

    hub.manager.create.side_effect = provision
    body = {"workspace_id": key, "provider": "oteam", "prompt": ""}
    one = hub.client.post(f"{PATH}/create", json=body).json()
    two = hub.client.post(f"{PATH}/create", json={**body, "prompt": "Review"}).json()
    hub.manager.create.assert_awaited_once()
    assert one["session_key"] != two["session_key"]
    assert two["session"]["title"] == "Review"
    assert hub.services.thread_repo.get(one["session"]["thread_id"]).channel_type == "dashboard"
    assert (
        hub.client.get(f"{PATH}/detail", params={"session_key": two["session_key"]}).json()[
            "messages"
        ]
        == []
    )
    hub.hub.mark_turn_active(two["session"]["thread_id"])
    hub.manager.cancel_stream.side_effect = lambda _, thread: hub.hub.mark_turn_idle(thread)
    result = hub.client.post(f"{PATH}/cancel", json={"session_key": two["session_key"]})
    assert result.status_code == 200 and not result.json()["is_turn_active"]
    hub.manager.cancel_stream.assert_called_once_with("worker", two["session"]["thread_id"])


@pytest.mark.parametrize("provider", ["codex", "claude_code"])
def test_cli_create_replay_resume_cancel(hub, tmp_path, monkeypatch, provider):
    key = register(hub, tmp_path / "repo", "Repo")
    # Use a real pipe and child process while keeping the test offline.
    child = """
import json,sys,time
from pathlib import Path
def event(**values): print(json.dumps(values),flush=True)
prompt=sys.stdin.read()
Path("args").write_text(json.dumps([prompt,*sys.argv[1:]]))
if "--json" in sys.argv:
    event(type="thread.started",thread_id="native")
    event(type="item.completed",item={"type":"agent_message","text":"reply"})
else:
    event(type="system",subtype="init",session_id="native")
    event(type="assistant",message={"content":[{"type":"thinking","thinking":"plan"},{"type":"tool_use","name":"Read"},{"type":"text","text":"reply"}]})
if prompt=="wait": time.sleep(30)
"""
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    response = hub.client.post(
        f"{PATH}/create",
        json={
            "provider": provider,
            "workspace_id": key,
            "prompt": "first",
            "effort": "high",
            "model": "model",
        },
    )
    assert response.status_code == 200, response.text
    sid = response.json()["session_key"]
    assert sid == f"{provider}:native"
    args = json.loads((tmp_path / "repo" / "args").read_text())
    assert args[0] == "first" and "--model" in args and "model" in args
    params = {"session_key": sid}
    frames = hub.client.get(f"{PATH}/turn-stream", params=params)
    assert frames.headers["content-type"].startswith("text/event-stream")
    events = [json.loads(line.removeprefix("data: ")) for line in frames.text.splitlines() if line]
    assert {"type": "delta", "text": "reply"} in events
    assert events[-1] == {"type": "done", "session_key": sid}
    if provider == "claude_code":
        assert {"type": "thinking", "text": "plan"} in events
        assert {"type": "tool", "summary": "Read"} in events
    assert hub.client.post(f"{PATH}/send", json={**params, "prompt": "wait"}).json()["session"][
        "is_turn_active"
    ]
    args = json.loads((tmp_path / "repo" / "args").read_text())
    assert ("resume" if provider == "codex" else "--resume") in args and "native" in args
    assert (
        hub.client.post(f"{PATH}/send", json={**params, "prompt": "duplicate"}).status_code == 409
    )
    assert hub.client.get(PATH).json()["running_sessions"] == 1
    assert hub.client.post(f"{PATH}/cancel", json=params).json()["can_cancel"] is False
    replay = hub.client.get(f"{PATH}/turn-stream", params=params).text
    assert '"cancelled": true' in replay
    assert hub.client.get(PATH).json()["running_sessions"] == 0


async def test_concurrent_subscribers_replay_live_draft_and_terminal(monkeypatch):
    state = runtime.LocalSessionRuntime()
    session = LocalSessionSummary(
        provider="codex",
        provider_label="Codex",
        session_key="codex:test",
        workspace_id="w",
        workspace_name="w",
        workspace_path="",
        cwd="",
        native_id="test",
        title="test",
    )
    release = asyncio.Event()

    async def run(provider, cwd, native_id, prompt, model, effort, identify, emit):
        identify("test")
        emit("delta", "first")
        await release.wait()
        emit("delta", " second")

    monkeypatch.setattr(runtime, "prompt_cli", run)
    await state.start(session, "prompt", None, None, resume=True)
    assert state.live_preview(session.session_key) == "first"
    a, b = state.events(session.session_key), state.events(session.session_key)
    assert await anext(a) == await anext(b) == {"type": "delta", "text": "first"}
    release.set()
    assert (
        [item async for item in a]
        == [item async for item in b]
        == [{"type": "delta", "text": " second"}, {"type": "done", "session_key": "codex:test"}]
    )
    assert not state.is_active(session.session_key)


async def test_acp_pages_chunks_cache_and_resume_fallback(tmp_path, monkeypatch):
    monkeypatch.delenv("OCTOP_DISABLE_EXTERNAL_ACP_PROBE", raising=False)
    monkeypatch.setattr(acp, "_list_cache", (0, []))
    monkeypatch.setattr(acp, "_history", {})
    conn = AsyncMock()
    item = SimpleNamespace(session_id="s", cwd=str(tmp_path), title="Work", updated_at=None)
    conn.list_sessions.side_effect = [
        SimpleNamespace(sessions=[item], next_cursor="next"),
        SimpleNamespace(sessions=[], next_cursor=None),
    ]
    conn.resume_session.side_effect = RequestError.method_not_found("session/resume")
    clients = []

    @asynccontextmanager
    async def connect(client, cwd=None):
        clients.append(client)
        yield conn

    monkeypatch.setattr(acp, "connection", connect)

    async def update(kind, text):
        await clients[-1].session_update(
            "s", SimpleNamespace(session_update=kind, content=SimpleNamespace(text=text))
        )

    async def load(**kwargs):
        await update("user_message_chunk", "hi")
        await update("agent_thought_chunk", "plan")
        await update("agent_message_chunk", "hel")
        await update("agent_message_chunk", "lo")

    conn.load_session.side_effect = load
    assert (
        len(await acp.list_antigravity_sessions())
        == len(await acp.list_antigravity_sessions())
        == 1
    )
    assert conn.list_sessions.await_count == 2
    messages = await acp.antigravity_history(str(tmp_path), "s", 1)
    assert [(m.role, m.content, m.thinking) for m in messages] == [
        ("user", "hi", ""),
        ("assistant", "hello", "plan"),
    ]
    assert await acp.antigravity_history(str(tmp_path), "s", 1) == messages
    conn.load_session.assert_awaited_once()
    conn.prompt.side_effect = lambda **kw: None
    identify, emit = Mock(), Mock()
    await acp.prompt_antigravity(str(tmp_path), "s", "continue", None, None, identify, emit)
    identify.assert_called_once_with("s")
    conn.resume_session.assert_awaited_once()
    assert conn.load_session.await_count == 2
    emit.assert_not_called()  # History replay is not part of the live draft.
    conn.prompt.assert_awaited_once()
    if os.name == "nt":
        assert spaces.safe_path("/" + tmp_path.as_posix(), None) == tmp_path


def test_sse_schemas_and_authentication(hub):
    schemas = hub.app.openapi()["paths"]
    for path in ("stream", "turn-stream"):
        operation = schemas[f"{PATH}/{path}"]["get"]
        assert operation["tags"] == ["workspace"]
        assert operation["responses"]["200"]["content"] == {
            "text/event-stream": {"schema": {"type": "string"}}
        }
    hub.app.dependency_overrides.clear()
    assert hub.client.get(PATH).status_code == 401


async def test_delayed_cli_id_keeps_original_stream_and_cancel_key(hub, tmp_path, monkeypatch):
    project = register(hub, tmp_path / "project", "Project")
    monkeypatch.setattr(runtime, "_IDENTITY_WAIT_SECONDS", 0.01)
    release = asyncio.Event()
    identified = asyncio.Event()

    async def delayed(provider, cwd, native_id, prompt, model, effort, identify, emit):
        await release.wait()
        identify("real")
        emit("delta", "hello")
        identified.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(runtime, "prompt_cli", delayed)
    state = local_sessions._runtime
    server = hub.app.state.octop_server
    result = await local_sessions.create(
        runtime.CreateLocalSessionRequest(provider="codex", workspace_id=project, prompt="go"),
        hub.admin,
        server,
    )
    assert result.session_key.startswith("codex:pending-")
    stream = state.events(result.session_key)
    first = asyncio.create_task(anext(stream))
    release.set()
    await identified.wait()
    assert await first == {"type": "delta", "text": "hello"}
    detail = await local_sessions.detail(result.session_key, hub.admin, server)
    assert detail.session.session_key == "codex:real"
    assert detail.session.live_draft_preview == "hello"
    hub.services.user_policy_repo.set(
        hub.admin.id, POLICY_WORKSPACE_ROOT_DIR, str(tmp_path / "private")
    )
    with pytest.raises(runtime.OctopError) as refused:
        await local_sessions.detail(result.session_key, hub.admin, server)
    assert refused.value.status == 404
    hub.services.user_policy_repo.set(hub.admin.id, POLICY_WORKSPACE_ROOT_DIR, str(tmp_path))
    await local_sessions.cancel(
        local_sessions.CancelLocalSessionRequest(session_key=result.session_key), hub.admin, server
    )
    assert [event async for event in stream] == [
        {"type": "done", "cancelled": True, "session_key": "codex:real"}
    ]


def test_claude_partial_output_does_not_repeat_completed_blocks():
    emit = Mock()
    events = cli.CliEvents(Mock(), emit)
    for field, value in [("thinking", "plan"), ("text", "he"), ("text", "llo")]:
        events.claude(
            {
                "type": "stream_event",
                "event": {"type": "content_block_delta", "delta": {field: value}},
            }
        )
    events.claude(
        {
            "type": "assistant",
            "message": {
                "content": [
                    {"type": "thinking", "thinking": "plan"},
                    {"type": "text", "text": "hello!"},
                ]
            },
        }
    )
    assert [call.args for call in emit.call_args_list] == [
        ("thinking", "plan"),
        ("delta", "he"),
        ("delta", "llo"),
        ("delta", "!"),
    ]


def test_overview_keeps_all_threads_recent_limit_and_offline_registration(hub, tmp_path):
    path = tmp_path / "repo"
    project = register(hub, path, "Project")
    offline = tmp_path / "offline"
    offline_id = register(hub, offline, "Offline")
    offline.rename(tmp_path / "detached")
    hub.agent("worker", path, user=hub.admin)
    for i in range(24):
        hub.thread("worker", f"t{i}", hub.admin, last_active=100 + i)
    hub.hub.mark_turn_active("t1")
    data = hub.client.get(PATH).json()
    assert data["total_sessions"] == 24 and data["running_sessions"] == 1
    groups = {g["workspace_id"]: g for g in data["workspaces"]}
    assert groups[offline_id]["sessions"] == []
    assert groups[project]["session_count"] == 24
    assert [s["native_id"] for s in data["recent"]] == [f"t{i}" for i in range(23, 3, -1)]
    assert (
        hub.client.post(
            f"{PATH}/create", json={"workspace_id": offline_id, "provider": "oteam", "prompt": ""}
        ).status_code
        == 404
    )


async def test_acp_creates_configures_streams_and_cancels(tmp_path, monkeypatch):
    conn = AsyncMock()
    conn.new_session.return_value = SimpleNamespace(session_id="acp-one", config_options=[])
    entered = asyncio.Event()

    @asynccontextmanager
    async def connect(client, cwd=None):
        assert cwd == str(tmp_path)

        async def prompt(**kwargs):
            assert kwargs["session_id"] == "acp-one"
            assert kwargs["prompt"][0].text == "go"
            await client.session_update(
                "acp-one",
                SimpleNamespace(
                    session_update="agent_message_chunk", content=SimpleNamespace(text="reply")
                ),
            )
            entered.set()
            await asyncio.Event().wait()

        conn.prompt.side_effect = prompt
        yield conn

    monkeypatch.setattr(acp, "connection", connect)
    identify, emit = Mock(), Mock()
    task = asyncio.create_task(
        acp.prompt_antigravity(str(tmp_path), None, "go", "model", "high", identify, emit)
    )
    await asyncio.wait_for(entered.wait(), 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    conn.new_session.assert_awaited_once_with(cwd=str(tmp_path))
    assert [
        (c.kwargs["config_id"], c.kwargs["value"]) for c in conn.set_config_option.await_args_list
    ] == [("model", "model"), ("thought_level", "high")]
    identify.assert_called_once_with("acp-one")
    emit.assert_called_once_with("delta", "reply")
    conn.cancel.assert_awaited_once_with(session_id="acp-one")


def test_codex_turn_context_effort_and_observed_models(hub, tmp_path):
    project = tmp_path / "proj"
    register(hub, project, "Proj")
    codex_log(
        tmp_path,
        "eff",
        project,
        [
            {"type": "turn_context", "payload": {"model": "gpt-6.2-astra", "effort": "high"}},
            codex_message("user", "Check effort"),
            codex_message("assistant", "Done with high"),
            {"type": "turn_context", "payload": {"model": "gpt-6.2-sol", "effort": "medium"}},
            codex_message("user", "Follow up"),
            codex_message("assistant", "Done with medium"),
        ],
    )
    overview = hub.client.get(PATH).json()
    summary = overview["recent"][0]
    assert summary["model"] == "gpt-6.2-sol"
    assert summary["effort"] == "medium"
    codex_engine = next(e for e in overview["engines"] if e["provider"] == "codex")
    assert "gpt-6.2-sol" in codex_engine["models"]

    detail = hub.client.get(f"{PATH}/detail", params={"session_key": "codex:eff"}).json()
    assistant_meta = [
        (m["model"], m["effort"]) for m in detail["messages"] if m["role"] == "assistant"
    ]
    assert assistant_meta == [("gpt-6.2-astra", "high"), ("gpt-6.2-sol", "medium")]
