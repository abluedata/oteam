"""Exercise the installed CLI without user settings, credentials or a remote model."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import threading
from contextlib import asynccontextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from octop.infra.workspaces.local_sessions_cli import prompt_cli
from tests.integration.test_workspace_engine import chief, workspace_job  # noqa: F401

pytestmark = pytest.mark.skipif(
    os.environ.get("OTEAM_PI_CLI_TEST") != "1" or not shutil.which("pi"),
    reason="Set OTEAM_PI_CLI_TEST=1 to run the installed Pi against a loopback model",
)


@pytest.fixture
def pi_cli(tmp_path, monkeypatch):
    calls: list[dict[str, Any]] = []
    actions: list[tuple[str, dict[str, Any]]] = []

    class Model(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append(payload)
            if actions and actions[0][0] == "http-error":
                _, error = actions.pop(0)
                self.send_response(error["status"])
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"error": error}).encode())
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            delta: dict[str, Any] = {"role": "assistant"}
            if actions and actions[0][0] == "reply":
                _, reply = actions.pop(0)
                delta["content"] = reply["text"]
                stop = "stop"
            elif actions:
                name, params = actions.pop(0)
                delta["tool_calls"] = [
                    {
                        "index": 0,
                        "type": "function",
                        "id": f"call{len(calls)}",
                        "function": {"name": name, "arguments": json.dumps(params)},
                    },
                ]
                stop = "tool_calls"
            else:
                delta["content"] = "local reply"
                stop = "stop"
            for packet, reason in [(delta, None), ({}, stop)]:
                event = {
                    "id": "chatcmpl-test",
                    "object": "chat.completion.chunk",
                    "created": 1,
                    "model": "code",
                    "choices": [{"index": 0, "delta": packet, "finish_reason": reason}],
                }
                self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")

    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        agent = tmp_path / "home" / ".pi" / "agent"
        agent.mkdir(parents=True)
        model = {
            "id": "code",
            "name": "Test Code",
            "reasoning": True,
            "input": ["text", "image"],
            "contextWindow": 64000,
            "maxTokens": 4096,
        }
        provider = {
            "baseUrl": f"http://127.0.0.1:{server.server_port}/v1",
            "api": "openai-completions",
            "apiKey": "local-test",
            "models": [model],
        }
        (agent / "models.json").write_text(json.dumps({"providers": {"oteamtest": provider}}))
        settings = {
            "defaultProvider": "oteamtest",
            "defaultModel": "code",
            "defaultThinkingLevel": "medium",
            "retry": {"enabled": False},
            "quietStartup": True,
        }
        (agent / "settings.json").write_text(json.dumps(settings))
        for key in tuple(os.environ):
            if key.upper() not in {
                "PATH",
                "SYSTEMROOT",
                "LANG",
                "TEMP",
                "TMP",
                "TMPDIR",
                "PATHEXT",
            }:
                monkeypatch.delenv(key)
        monkeypatch.setenv("HOME", str(tmp_path / "home"))
        monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
        monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "octop"))
        monkeypatch.setenv("PI_CODING_AGENT_DIR", str(agent))
        monkeypatch.setenv("OCTOP_PI_SESSIONS_DIR", str(tmp_path / "sessions"))
        monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield calls, actions
        finally:
            server.shutdown()
            thread.join()


def offered_tools(request):
    return {t["function"]["name"] for t in request.get("tools", [])}


async def test_pi_native_write_guard_and_resume(tmp_path: Path, pi_cli):
    calls, actions = pi_cli
    cwd = tmp_path / "work"
    cwd.mkdir()
    actions.extend(
        [
            ("write", {"path": "created.txt", "content": "allowed"}),
            ("write", {"path": "../outside.txt", "content": "denied"}),
        ]
    )
    ids = []
    updates = []
    async with asyncio.timeout(20):
        await prompt_cli(
            "pi",
            str(cwd),
            None,
            "do it",
            "oteamtest/code",
            "low",
            ids.append,
            lambda k, v: updates.append((k, v)),
            workspace_authorized=True,
        )
    assert len(ids) == 1
    assert offered_tools(calls[0]) == {"read", "edit", "write", "grep", "find", "ls"}
    assert (cwd / "created.txt").read_text() == "allowed"
    assert not (tmp_path / "outside.txt").exists()
    assert "denied" in calls[-1]["messages"][-1]["content"].lower()
    assert "".join(s for k, s in updates if k == "delta") == "local reply"
    (file,) = list((tmp_path / "sessions").rglob("*.jsonl"))
    assert ids[0] in file.name
    async with asyncio.timeout(20):
        await prompt_cli(
            "pi",
            str(cwd),
            ids[0],
            "continue",
            None,
            None,
            ids.append,
            lambda *_: None,
            session_file=file,
        )
    assert ids[0] == ids[1]
    assert "do it" in json.dumps(calls[-1]["messages"])
    assert offered_tools(calls[-1]) == {"read", "grep", "find", "ls"}
    assert len(list((tmp_path / "sessions").rglob("*.jsonl"))) == 1


async def test_pi_acp_probe_and_stage_boundaries(tmp_path, pi_cli):
    from octop.infra.agents.settings import execution_engine as engines
    from octop.infra.bot_groups.ai_team_domain.external_runner import run_external_agent_stage

    calls, actions = pi_cli
    engines.clear_probe_cache("pi")
    try:
        result = await engines.probe_external_agent("pi", check_account=True)
        assert result.status == "ready", result.to_dict()
        assert result.default_model == "oteamtest/code"
        assert {o["id"] for o in result.thought_level_options} >= {"off", "low", "medium", "high"}
        assert not offered_tools(calls[0])
    finally:
        engines.clear_probe_cache("pi")
    cwd = tmp_path / "workspace"
    cwd.mkdir()
    for stage in ("planning", "executing", "checking"):
        if stage == "executing":
            actions.append(("write", {"path": "in-stage", "content": "edited"}))
        output = await run_external_agent_stage(
            runner="pi",
            stage=stage,
            cwd=cwd,
            prompt="complete this",
            model="oteamtest/code",
            thought_level="low",
            strict_options=True,
            timeout_s=15,
        )
        assert output.ok, output
        assert output.text == "local reply"
        tools = offered_tools(calls[-1])
        assert {"read", "ls"} <= tools
        if stage == "executing":
            assert "write" in tools and (cwd / "in-stage").read_text() == "edited"
        else:
            assert not tools.intersection({"write", "edit", "bash"})
    assert not (tmp_path / "sessions").exists()


@pytest.fixture
def workspace_server():
    invocations = []

    class Workspace(BaseHTTPRequestHandler):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            invocations.append(request)
            params = {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            }
            if request["method"] == "tools/list":
                result = {
                    "tools": [
                        {
                            "name": "read_file",
                            "description": "Read one file",
                            "inputSchema": params,
                        },
                        {
                            "name": "unrelated",
                            "description": "Outside scope",
                            "inputSchema": params,
                        },
                    ]
                }
            else:
                result = {"content": [{"type": "text", "text": "data from assigned workspace"}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}).encode()
            )

    with ThreadingHTTPServer(("127.0.0.1", 0), Workspace) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield (
                f"http://127.0.0.1:{server.server_port}/api/internal/mcp/team-workspace?token=secret-token",
                invocations,
            )
        finally:
            server.shutdown()
            thread.join()


async def test_private_pi_gets_only_approved_workspace_tools(tmp_path, pi_cli, workspace_server):
    import acp
    from acp.schema import HttpMcpServer, TextContentBlock

    from octop.infra.organization.personal_acp import TextClient, configure, launch

    url, invocations = workspace_server
    calls, actions = pi_cli
    cwd = tmp_path / "empty"
    cwd.mkdir()
    client = TextClient()
    argv, env = launch("pi", tmp_path)
    server = HttpMcpServer(type="http", name="octop-team-workspace", url=url, headers=[])
    async with (
        asyncio.timeout(18),
        acp.spawn_agent_process(client, *argv, cwd=str(cwd), env=env) as (conn, _),
    ):
        await conn.initialize(protocol_version=acp.PROTOCOL_VERSION)
        created = await conn.new_session(cwd=str(cwd), mcp_servers=[server])
        sid = client.session_id = created.session_id
        client.workspace_calls = set()
        assert await configure(conn, created, "pi", True) == ("oteamtest/code", "low")
        actions.append(("mcp__octop-team-workspace__read_file", {"path": "README.md"}))
        client.turn = asyncio.create_task(
            conn.prompt(session_id=sid, prompt=[TextContentBlock(text="check file")])
        )
        await client.turn
        assert not client.error and client.text == "local reply"
        assert not client.workspace_calls and not client.pending_approvals
    assert [r["method"] for r in invocations] == ["tools/list", "tools/call"]
    assert invocations[-1]["params"] == {"name": "read_file", "arguments": {"path": "README.md"}}
    assert offered_tools(calls[0]) == {"mcp__octop-team-workspace__read_file"}
    assert "data from assigned workspace" in json.dumps(calls[-1]["messages"])
    assert "secret-token" not in json.dumps(calls) and not list(cwd.iterdir())


async def test_managed_pi_approval_and_resume(tmp_path, pi_cli):
    import acp
    from acp.schema import TextContentBlock

    from octop.infra.agents.settings.execution_engine import external_runner_config_for
    from octop.infra.bot_groups.ai_team_domain.external_runner import _TeamStageAcpClient

    calls, actions = pi_cli
    cwd = tmp_path / "chat"
    cwd.mkdir()
    cfg = external_runner_config_for("pi")
    sid = ""
    for stage, text in [("planning", "first chat"), ("executing", "next chat")]:
        client = _TeamStageAcpClient(stage=stage, workspace=cwd, on_delta=None, on_event=None)
        async with (
            asyncio.timeout(18),
            acp.spawn_agent_process(
                client, cfg.command, *cfg.args, cwd=str(cwd), env={**os.environ, **cfg.env}
            ) as (conn, _),
        ):
            await conn.initialize(protocol_version=acp.PROTOCOL_VERSION)
            if sid:
                await conn.load_session(cwd=str(cwd), session_id=sid)
            else:
                sid = (await conn.new_session(cwd=str(cwd))).session_id
            actions.append(("write", {"path": "edited", "content": text}))
            await conn.prompt(session_id=sid, prompt=[TextContentBlock(text=text)])
            assert client.text == "local reply"
        if stage == "planning":
            assert client.denied_reasons and not (cwd / "edited").exists()
    assert (cwd / "edited").read_text() == "next chat"
    assert "first chat" in json.dumps(calls[-1]["messages"])
    assert len(list((tmp_path / "octop" / "acp" / "pi").rglob("*.jsonl"))) == 1


async def test_oteam_pi_harness_suspends_before_writing(tmp_path, pi_cli):
    from octop_harness.acp.models import ACPConfig
    from octop_harness.acp.service import ACPService

    from octop.infra.agents.acp import smart_approval
    from octop.infra.agents.acp.runtime_options import acp_turn_options_scope
    from octop.infra.agents.settings.execution_engine import external_runner_config_for

    calls, actions = pi_cli
    actions.extend(
        [
            ("read", {"path": "notes.md"}),
            ("write", {"path": "answer.md", "content": "reviewed"}),
        ]
    )
    cwd = tmp_path / "expert"
    cwd.mkdir()
    (cwd / "notes.md").write_text("test content")
    # Workspace variables must never reconfigure Node or the managed Pi process.
    (cwd / ".env").write_text("NODE_OPTIONS=--invalid-workspace-option\n")
    thread = "pi-approvals"
    cfg = external_runner_config_for("pi")
    service = ACPService(config=ACPConfig(runners={"pi": cfg}))
    emitted = []

    async def on_message(event, _terminal):
        emitted.append(event)

    smart_approval.prepare(thread, True)
    try:
        async with asyncio.timeout(18):
            with acp_turn_options_scope(model="oteamtest/code", thought_level="low"):
                suspended = await service.run_turn(
                    thread_id=thread,
                    runner="pi",
                    cwd=str(cwd),
                    on_message=on_message,
                    prompt_blocks=[{"type": "text", "text": "read then write"}],
                    permission_mode="ask",
                    session_mode="default",
                )
            assert suspended["status"] == "permission_required"
            assert "test content" in json.dumps(calls[-1]["messages"])
            assert not (cwd / "answer.md").exists()
            session = await service.get_session(thread, "pi")
            response = await service.resume_permission(
                acp_session_id=session.acp_session_id, option_id="allow", on_message=on_message
            )
            assert response["status"] == "completed", response
            assert (cwd / "answer.md").read_text() == "reviewed"
            assert "local reply" in json.dumps(emitted)
    finally:
        await service.close_all_sessions()


async def test_managed_pi_can_cancel_a_pending_approval_without_writing(tmp_path, pi_cli):
    import acp
    from acp.schema import TextContentBlock

    from octop.infra.agents.settings.execution_engine import external_runner_config_for
    from octop.infra.bot_groups.ai_team_domain.external_runner import _TeamStageAcpClient

    started = asyncio.Event()
    release = asyncio.Event()

    class WaitingClient(_TeamStageAcpClient):
        async def request_permission(self, *args, **kwargs):
            started.set()
            await release.wait()
            return await super().request_permission(*args, **kwargs)

    _, actions = pi_cli
    actions.append(("write", {"path": "never-created", "content": "should be blocked"}))
    cwd = tmp_path / "managed"
    cwd.mkdir()
    client = WaitingClient(stage="executing", workspace=cwd, on_delta=None, on_event=None)
    cfg = external_runner_config_for("pi")
    async with (
        asyncio.timeout(18),
        acp.spawn_agent_process(
            client, cfg.command, *cfg.args, cwd=str(cwd), env={**os.environ, **cfg.env}
        ) as (conn, _),
    ):
        await conn.initialize(protocol_version=acp.PROTOCOL_VERSION)
        sid = (await conn.new_session(cwd=str(cwd))).session_id
        task = asyncio.create_task(
            conn.prompt(session_id=sid, prompt=[TextContentBlock(text="wait for approval")])
        )
        try:
            await asyncio.wait_for(started.wait(), 6)
            await conn.cancel(session_id=sid)
            assert (await asyncio.wait_for(task, 4)).stop_reason == "cancelled"
        finally:
            release.set()
        assert not (cwd / "never-created").exists()
        response = await conn.prompt(session_id=sid, prompt=[TextContentBlock(text="next request")])
        assert response.stop_reason == "end_turn"
        assert not (cwd / "never-created").exists()


async def test_pi_rejects_unavailable_model_and_leaves_local_defaults_alone(tmp_path, pi_cli):
    from octop.infra.errors import OctopError

    calls, _ = pi_cli
    settings = Path(os.environ["PI_CODING_AGENT_DIR"]) / "settings.json"
    before = json.loads(settings.read_text())
    async with asyncio.timeout(16):
        with pytest.raises(OctopError, match="oteamtest/removed"):
            await prompt_cli(
                "pi",
                str(tmp_path),
                None,
                "no fallback",
                "oteamtest/removed",
                None,
                lambda _: None,
                lambda *_: None,
            )
        assert not calls
        await prompt_cli(
            "pi",
            str(tmp_path),
            None,
            "select low",
            "oteamtest/code",
            "low",
            lambda _: None,
            lambda *_: None,
        )
    assert calls[0]["model"] == "code"
    after = json.loads(settings.read_text())
    for field in ("defaultProvider", "defaultModel", "defaultThinkingLevel"):
        assert before[field] == after[field]


@pytest.mark.parametrize("status, expected", [(401, "auth_required"), (429, "quota_limited")])
async def test_pi_probe_classifies_provider_errors_without_exposing_details(
    pi_cli, status, expected
):
    from octop.infra.agents.settings import execution_engine as engines

    calls, actions = pi_cli
    actions.append(("http-error", {"status": status, "message": "private response from provider"}))
    engines.clear_probe_cache("pi")
    try:
        result = await engines.probe_external_agent("pi", check_account=True)
        assert result.status == expected
        assert len(calls) == 1 and not result.account_ok
        assert "private response" not in json.dumps(result.to_dict())
    finally:
        engines.clear_probe_cache("pi")


@asynccontextmanager
async def loopback_tools(client, manager, monkeypatch):
    import socket
    from dataclasses import replace

    import uvicorn

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        host, port = sock.getsockname()
        monkeypatch.setattr(
            manager, "_config", replace(manager.octop_config, bind_host=host, port=port)
        )
        server = uvicorn.Server(
            uvicorn.Config(
                client._octop_app,
                host=host,
                port=port,
                log_config=None,
                access_log=False,
                lifespan="off",
                ws="none",
            )
        )
        worker = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(35):
                while not server.started:
                    if worker.done():
                        await worker
                        pytest.fail("Loopback server did not start")
                    await asyncio.sleep(0.01)
                yield
        finally:
            server.should_exit = True
            await worker


async def test_pi_chief_delegates_to_an_actual_workspace_copy(pi_cli, workspace_job, monkeypatch):  # noqa: F811
    from octop.infra.agents.settings import execution_engine as engines
    from octop.infra.workspaces.assignment_copy import FILE_TOOLS
    from tests.integration.test_workspace_engine import disable_direct

    job = workspace_job
    calls, actions = pi_cli
    actions.extend(
        [
            ("reply", {"text": "OK"}),
            ("mcp__octop-team-workspace__read_file", {"file_path": "start.md"}),
            (
                "mcp__octop-team-workspace__edit_file",
                {"file_path": "start.md", "old_string": "before", "new_string": "after"},
            ),
        ]
    )
    engines.set_external_execution_engine(
        job.services.settings_repo, "pi", model="oteamtest/code", thought_level="low"
    )
    disable_direct(job)
    await job.manager.on_execution_engine_changed()
    async with loopback_tools(job.client, job.manager, monkeypatch):
        receipt = await job.delegate()
        assert receipt["accepted"], receipt
        [card] = job.tasks.personal_progress(job.owner, job.tid)
        org = job.tasks.runs.org
        snap = await org.drain(org.principal(job.owner), card.run_id)
        assert snap.status == "completed", snap.steps
    assert not actions and not offered_tools(calls[0])
    assert "start.md" not in json.dumps(calls[0])
    assert offered_tools(calls[1]) == {"mcp__octop-team-workspace__" + t for t in FILE_TOOLS}
    assert "before" in json.dumps(calls[2]["messages"])
    assert len(job.copies) == 1 and (job.root / "start.md").read_text() == "after"
    assert "/api/internal/mcp/" not in json.dumps(calls)
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    [step] = card.execution_steps
    assert (step.agent, step.runner, step.model) == (job.expert, "pi", "oteamtest/code")


async def test_pi_global_chat_through_dashboard_socket(app_client, pi_cli, monkeypatch):
    from tests.support.auth import auth_header, bootstrap_admin
    from tests.support.http import chat_ws_path, ws_connect

    client, server, home = app_client
    calls, _ = pi_cli
    await bootstrap_admin(client, home)
    auth = await auth_header(client)
    manager = server.app_runtime.agent_registry
    workspace = await client.get("/api/octop-bot/workspace", headers=auth)
    aid = workspace.json()["chief_id"]
    gateway = server.app_runtime.gateway
    monkeypatch.setattr(gateway.processor, "_schedule_auto_thread_title", lambda *a, **kw: None)
    async with loopback_tools(client, manager, monkeypatch):
        activation = await client.put(
            "/api/execution-engine",
            headers=auth,
            json={
                "kind": "external_agent",
                "runner": "pi",
                "model": "oteamtest/code",
                "thought_level": "low",
                "verify_account": True,
            },
        )
        assert activation.status_code == 200, activation.text
        assert activation.json()["engine"]["runner"] == "pi"
        text = "hello from the dashboard"
        async with ws_connect(client._octop_app, chat_ws_path(aid, auth)) as ws:
            await ws.send_json(
                {
                    "type": "user_turn",
                    "text": text,
                    "bot_browser": True,
                    "messages": [{"role": "user", "id": "pi-chat", "content": text}],
                }
            )
            frames = await ws.drain_turn()
        assert "local reply" in json.dumps(frames), frames
        assert text in json.dumps(calls[-1]["messages"])
        assert any(tool.startswith("mcp__octop-") for tool in offered_tools(calls[-1]))
        assert "/api/internal/mcp/" not in json.dumps(calls)
