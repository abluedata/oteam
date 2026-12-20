"""External CLI failures must retain useful diagnostics across HTTP and streams."""

import asyncio
import json
import sys
from unittest.mock import Mock

import pytest
from tests.unit.api.test_local_sessions import PATH, cli, codex_log, register, runtime
from tests.unit.api.test_local_sessions import hub as hub
from tests.unit.api.test_local_sessions import workspace_server as workspace_server

from octop.api import app as api_app
from octop.api.routers import local_sessions
from octop.infra.errors import OctopError


@pytest.mark.parametrize("resume", [False, True])
async def test_first_output_is_streamable_before_cli_identifies(hub, tmp_path, monkeypatch, resume):
    project = register(hub, tmp_path / "project", "Project")
    codex_log(tmp_path, "native", tmp_path / "project")
    release = asyncio.Event()
    monkeypatch.setattr(runtime, "_IDENTITY_WAIT_SECONDS", 60)

    async def delayed(provider, cwd, native_id, prompt, model, effort, identify, emit, **kwargs):
        emit("delta", "early")
        await release.wait()
        identify(native_id or "created")

    monkeypatch.setattr(runtime, "prompt_cli", delayed)
    server = hub.app.state.octop_server
    request = (
        local_sessions.send(
            runtime.SendLocalSessionRequest(session_key="codex:native", prompt="go"),
            hub.admin,
            server,
        )
        if resume
        else local_sessions.create(
            runtime.CreateLocalSessionRequest(provider="codex", workspace_id=project, prompt="go"),
            hub.admin,
            server,
        )
    )
    try:
        accepted = await asyncio.wait_for(request, timeout=3)
        stream = local_sessions._runtime.events(accepted.session_key)
        assert (await anext(stream))["activities"][0]["text"] == "early"
    finally:
        release.set()
    done = await anext(stream)
    assert done["session_key"] == ("codex:native" if resume else "codex:created")
    assert done["type"] == "done"
    await stream.aclose()


def test_finished_codex_exec_overrides_unclosed_log_until_next_write(tmp_path):
    from octop.infra.workspaces.local_sessions_history import ExternalSession, native_codex_running

    log = tmp_path / "session.jsonl"
    log.write_text(json.dumps({"type": "event_msg", "payload": {"type": "task_started"}}))
    item = ExternalSession("codex", file=log)
    finished = int(log.stat().st_mtime)
    assert native_codex_running(item)
    assert not native_codex_running(item, finished)
    assert native_codex_running(item, finished - 1)


def test_codex_reconnecting_is_not_terminal():
    emit = Mock()
    events = cli.CliEvents(Mock(), emit)
    events.codex({"type": "error", "message": "Reconnecting... 1/5"})
    events.codex({"type": "agent_message", "text": "hello"})
    emit.assert_called_once_with("delta", "hello")


@pytest.mark.parametrize("resume", [False, True])
def test_cli_stderr_reaches_localized_api_error(hub, tmp_path, monkeypatch, resume):
    api_app._install_exception_handlers(hub.app)
    # The fixture entered TestClient before installing production handlers.
    hub.app.middleware_stack = None
    workspace_id = register(hub, tmp_path / "project", "Project")
    codex_log(tmp_path, "native", tmp_path / "project")
    child = """
import sys
sys.stdin.read()
sys.stderr.write("Not inside a trusted directory; token=private-value\\n")
sys.exit(1)
"""
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    body = (
        {"session_key": "codex:native", "prompt": "hello"}
        if resume
        else {"workspace_id": workspace_id, "provider": "codex", "prompt": "hello"}
    )
    response = hub.client.post(
        f"{PATH}/{'send' if resume else 'create'}", json=body, headers={"Accept-Language": "zh"}
    )
    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "EXTERNAL_AGENT_EXECUTION_FAILED"
    assert error["details"]["exit_code"] == 1
    assert "Not inside a trusted directory" in error["message"]
    assert "执行失败" in error["message"]
    assert "private-value" not in response.text


@pytest.mark.parametrize("provider", ["codex", "claude_code"])
async def test_cli_json_errors_keep_reason_and_hide_credentials(tmp_path, monkeypatch, provider):
    event = (
        {"type": "turn.failed", "error": {"message": "Model unavailable; api_key=private-value"}}
        if provider == "codex"
        else {
            "type": "result",
            "is_error": True,
            "result": "Model unavailable; api_key=private-value",
        }
    )
    child = f"import sys; sys.stdin.read(); print({json.dumps(event)!r}, flush=True)"
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    with pytest.raises(OctopError) as raised:
        await cli.prompt_cli(provider, str(tmp_path), None, "hello", None, None, Mock(), Mock())
    assert raised.value.code.value == "EXTERNAL_AGENT_EXECUTION_FAILED"
    assert "Model unavailable" in str(raised.value)
    assert "private-value" not in str(raised.value.to_envelope())


async def test_large_stderr_is_drained_and_bounded(tmp_path, monkeypatch):
    child = """
import sys
sys.stdin.read()
sys.stderr.write("x" * (2 * 1024 * 1024))
sys.stderr.write("\\nerror: unexpected argument --bad-option\\n")
sys.exit(2)
"""
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    with pytest.raises(OctopError) as raised:
        await asyncio.wait_for(
            cli.prompt_cli("codex", str(tmp_path), None, "hello", None, None, Mock(), Mock()), 5
        )
    assert raised.value.code.value == "EXTERNAL_AGENT_EXECUTION_FAILED"
    reason = raised.value.details["reason"]
    assert "unexpected argument --bad-option" in reason
    assert len(reason) <= 2000


async def test_cli_rejecting_prompt_before_read_reports_stderr(tmp_path, monkeypatch):
    child = "import sys; sys.stderr.write('error: invalid model option'); sys.exit(2)"
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    with pytest.raises(OctopError) as raised:
        await cli.prompt_cli(
            "codex", str(tmp_path), None, "x" * 1_000_000, None, None, Mock(), Mock()
        )
    assert raised.value.code.value == "EXTERNAL_AGENT_EXECUTION_FAILED"
    assert "invalid model option" in str(raised.value)


def test_failure_after_session_start_reaches_stream(hub, tmp_path, monkeypatch):
    workspace_id = register(hub, tmp_path / "project", "Project")
    child = """
import json, sys
sys.stdin.read()
print(json.dumps({"type": "thread.started", "thread_id": "native"}), flush=True)
sys.stderr.write("x" * (2 * 1024 * 1024) + "\\n")
sys.stderr.write("error: authentication expired\\n")
sys.exit(1)
"""
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    response = hub.client.post(
        f"{PATH}/create",
        json={"workspace_id": workspace_id, "provider": "codex", "prompt": "hello"},
    )
    assert response.status_code == 200, response.text
    stream = hub.client.get(
        f"{PATH}/turn-stream", params={"session_key": response.json()["session_key"]}
    )
    events = [
        json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")
    ]
    assert events[-1]["type"] == "error"
    assert "authentication expired" in events[-1]["message"]


@pytest.mark.parametrize("resume", [False, True])
def test_workspace_authorization_survives_runtime_restart(hub, tmp_path, monkeypatch, resume):
    workspace_id = register(hub, tmp_path / "non git project", "Project")
    codex_log(tmp_path, "native", tmp_path / "non git project")
    child = """
import json, sys
sys.stdin.read()
assert "--skip-git-repo-check" in sys.argv
assert "--dangerously-bypass-approvals-and-sandbox" not in sys.argv
print(json.dumps({"type": "thread.started", "thread_id": "native"}), flush=True)
"""
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    assert (
        hub.client.post(f"{PATH}/init", json={"workspace_ids": [workspace_id]}).status_code == 200
    )
    # Recreate all in-memory turn state; workspace authorization comes from SQLite.
    monkeypatch.setattr(local_sessions, "_runtime", runtime.LocalSessionRuntime())
    body = (
        {"session_key": "codex:native", "prompt": "hello"}
        if resume
        else {"workspace_id": workspace_id, "provider": "codex", "prompt": "hello"}
    )
    response = hub.client.post(f"{PATH}/{'send' if resume else 'create'}", json=body)
    assert response.status_code == 200, response.text
    stream = hub.client.get(f"{PATH}/turn-stream", params={"session_key": "codex:native"})
    assert '"type": "done"' in stream.text
