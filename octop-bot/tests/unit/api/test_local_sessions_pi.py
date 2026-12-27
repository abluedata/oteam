"""Pi's native branching transcript and transport through the workspace hub."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from tests.unit.api.test_local_sessions import (
    PATH,
    codex_log,
    codex_message,
    hub,
    init_all_workspaces,
    register,
    runtime,
    workspace_server,
    write_log,
)

from octop.infra.workspaces.local_sessions_types import HANDOFF_CLOSE, HANDOFF_OPEN

_ = hub, workspace_server


def pi_log(path: Path, cwd: Path, *entries: dict[str, Any]) -> None:
    rows: list[dict[str, Any]] = [
        {"type": "session", "id": "pi123", "version": 3, "cwd": str(cwd)},
    ]
    previous = None
    for index, entry in enumerate(entries):
        row = {
            "id": f"e{index}",
            "parentId": previous,
            "timestamp": "2026-03-01T10:02:00Z",
            **entry,
        }
        previous = row["id"]
        rows.append(row)
    write_log(path, rows)


def message(role: str, content: Any, **kwargs: Any) -> dict[str, Any]:
    return {"type": "message", "message": {"role": role, "content": content, **kwargs}}


def test_pi_history_selected_branch_images_tool_results_and_metadata(hub, tmp_path):
    project = tmp_path / "repo"
    workspace = register(hub, project, "Demo")
    file = tmp_path / "pi" / "--repo--" / "entry_pi123.jsonl"
    pi_log(
        file,
        project,
        {"type": "model_change", "provider": "local", "modelId": "org/code"},
        {"type": "thinking_level_change", "thinkingLevel": "high"},
        message("system", "internal system"),
        message("user", "discarded branch"),
        message("assistant", "not current"),
        {
            **message(
                "user",
                [
                    {"type": "text", "text": f"{HANDOFF_OPEN}\nprivate\n{HANDOFF_CLOSE}\n看图片"},
                    {"type": "image", "mimeType": "image/png", "data": "YWJj"},
                ],
            ),
            "parentId": "e2",
        },
        message(
            "assistant",
            [
                {"type": "thinking", "thinking": "inspect"},
                {
                    "type": "toolCall",
                    "id": "call1",
                    "name": "bash",
                    "arguments": {"command": "pwd"},
                },
            ],
        ),
        message(
            "toolResult",
            [{"type": "text", "text": "problem"}],
            toolName="bash",
            toolCallId="call1",
            isError=True,
        ),
        message(
            "assistant",
            [{"type": "text", "text": "完成"}],
            provider="local",
            model="org/code",
            usage={"input": 50, "output": 2, "cacheRead": 20, "totalTokens": 72},
        ),
        {"type": "session_info", "name": "图像检查"},
    )
    with file.open("ab") as stream:
        stream.write(b'{"type":"message",')
    opts = hub.client.get(f"{PATH}/init-options").json()
    assert any(p["provider"] == "pi" and p["session_count"] == 1 for p in opts["providers"])
    saved = hub.client.post(
        f"{PATH}/init", json={"workspace_ids": [workspace], "providers": ["pi"]}
    )
    assert saved.status_code == 200
    data = hub.client.get(PATH).json()
    (summary,) = data["recent"]
    assert summary["session_key"] == "pi:pi123" and summary["provider_label"] == "Pi"
    assert (summary["title"], summary["preview"]) == ("图像检查", "完成")
    assert (summary["model"], summary["effort"]) == ("local/org/code", "high")
    engine = next(e for e in data["engines"] if e["provider"] == "pi")
    assert engine["models"] == ["local/org/code"]
    detail = hub.client.get(f"{PATH}/detail", params={"session_key": "pi:pi123"}).json()
    user, step, final = detail["messages"]
    assert user["content"] == "看图片\n\n![image](data:image/png;base64,YWJj)"
    assert user["message_id"] == "e5" and user["provider"] == "pi"
    assert step["thinking"] == "inspect" and step["command_count"] == 1
    call = step["activities"][1]
    assert (call["id"], call["title"], call["status"], call["output"]) == (
        "call1",
        "pwd",
        "failed",
        "problem",
    )
    assert final["context_tokens"] == 72 and final["content"] == "完成"
    assert final["model"] == "local/org/code" and final["effort"] == "high"


def test_pi_directory_overrides_and_invalid_transcripts(tmp_path, monkeypatch):
    from octop.infra.workspaces.local_sessions_history import file_sessions

    monkeypatch.setenv("OCTOP_CLAUDE_PROJECTS_DIR", str(tmp_path / "claude"))
    monkeypatch.setenv("OCTOP_CODEX_SESSIONS_DIR", str(tmp_path / "codex"))
    monkeypatch.delenv("OCTOP_PI_SESSIONS_DIR", raising=False)
    monkeypatch.delenv("PI_CODING_AGENT_SESSION_DIR", raising=False)
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(tmp_path))
    folder = tmp_path / "sessions"
    pi_log(
        folder / "valid.jsonl", tmp_path, message("user", "my prompt"), message("assistant", "last")
    )
    write_log(
        folder / "invalid.jsonl",
        [{"type": "session", "cwd": str(tmp_path), "id": "../other.jsonl"}, message("user", "bad")],
    )
    write_log(folder / "bad.jsonl", [{"type": "session", "cwd": str(tmp_path), "id": "empty"}])
    (session,) = file_sessions()
    assert session.provider == "pi" and session.title == "my prompt" and session.preview == "last"
    monkeypatch.setenv("PI_CODING_AGENT_SESSION_DIR", str(tmp_path / "empty"))
    assert not file_sessions()


def test_pi_switch_to_codex_then_resume_incremental(hub, tmp_path, monkeypatch):
    project = tmp_path / "repo"
    register(hub, project, "Repo")
    path = tmp_path / "pi" / "pi123.jsonl"
    pi_log(path, project, message("user", "first"), message("assistant", "initial reply"))
    init_all_workspaces(hub)
    calls = []

    async def record(provider, cwd, native_id, prompt, model, effort, identify, emit, **kwargs):
        calls.append((provider, native_id, prompt))
        if provider == "codex":
            identify("cx")
            codex_log(
                tmp_path,
                "cx",
                project,
                [codex_message("user", prompt), codex_message("assistant", "next reply")],
            )
            emit("delta", "next reply")
        else:
            identify("pi123")
            with path.open("a", encoding="utf8") as stream:
                for i, entry in enumerate(
                    [message("user", prompt), message("assistant", "final")], 2
                ):
                    stream.write(
                        json.dumps({"id": f"e{i}", "parentId": f"e{i - 1}", **entry}) + "\n"
                    )
            emit("delta", "final")

    monkeypatch.setattr(runtime, "prompt_cli", record)
    for target, question in [("codex", "second"), ("pi", "third")]:
        response = hub.client.post(
            f"{PATH}/send", json={"session_key": "pi:pi123", "provider": target, "prompt": question}
        )
        assert response.status_code == 200, response.text
        assert response.json()["session_key"] == "pi:pi123"
        hub.client.get(f"{PATH}/turn-stream", params={"session_key": "pi:pi123"})
    assert calls[0][:2] == ("codex", None) and "initial reply" in calls[0][2]
    assert calls[1][:2] == ("pi", "pi123") and "next reply" in calls[1][2]
    assert "initial reply" not in calls[1][2]
    messages = hub.client.get(f"{PATH}/detail", params={"session_key": "pi:pi123"}).json()[
        "messages"
    ]
    assert [m["content"] for m in messages] == [
        "first",
        "initial reply",
        "second",
        "next reply",
        "third",
        "final",
    ]
    assert [m["provider"] for m in messages] == ["pi", "pi", "codex", "codex", "pi", "pi"]


_FAKE_RPC = """
import json, sys, time
from pathlib import Path

def emit(**obj):
    print(json.dumps(obj), flush=True)

def record(event):
    with Path("events").open("a", encoding="utf-8") as f:
        f.write(json.dumps(event) + "\\n")

record(sys.argv[1:])
if not Path("no_gate").exists():
    emit(type="extension_ui_request",method="notify",message="oteam-tools-ready")
for line in sys.stdin:
    cmd=json.loads(line)
    op=cmd["type"]
    record(cmd)
    data={}
    if op=="get_state":
        data={"sessionId":"pi123","model":{"provider":"local","id":"standard"},"thinkingLevel":"low"}
    if op=="get_available_thinking_levels":
        data={"levels":["off","low","high"]}
    if op=="get_available_models":
        data={"models":[{"provider":"local","id":"standard"},{"provider":"local","id":"vendor/code"}]}
    if op=="set_model":
        data={"provider":cmd["provider"],"id":cmd["modelId"]}
    if op=="prompt":
        emit(type="message_start", message={"role":"assistant"})
        emit(type="message_update", assistantMessageEvent={"type":"thinking_delta","delta":"plan","contentIndex":0})
    emit(type="response",id=cmd.get("id"),command=op,success=True,data=data)
    if op=="prompt":
        if cmd["message"]=="wait":
            time.sleep(30)
        emit(type="message_end",message={"role":"assistant","content":[],"stopReason":"error","errorMessage":"provider refused: api_key=private-value"})
        if cmd["message"]!="fail":
            emit(type="agent_end",willRetry=True)
            emit(type="message_start",message={"role":"assistant"})
            emit(type="tool_execution_start",toolCallId="t1",toolName="read",args={"path":"test.py"})
            emit(type="tool_execution_end",toolCallId="t1",toolName="read",result={"content":[{"type":"text","text":"print(1)"}]},isError=False)
            emit(type="message_update",assistantMessageEvent={"type":"text_delta","delta":"ans","contentIndex":0})
            emit(type="message_end",message={"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"answer"}]})
        emit(type="agent_end",willRetry=False)
        emit(type="agent_settled",aborted=False)
"""


@pytest.fixture
def fake_pi(monkeypatch):
    import sys

    from octop.infra.workspaces import local_sessions_cli as cli

    monkeypatch.setattr(cli, "executable", lambda name: [sys.executable, "-u", "-c", _FAKE_RPC])
    return cli


async def test_pi_rpc_images_exact_model_stream_and_retry(tmp_path, fake_pi, monkeypatch):
    import base64
    import io

    from PIL import Image

    from octop.infra.workspaces.local_sessions_images import LocalSessionImage

    monkeypatch.setenv("OCTOP_PI_SESSIONS_DIR", str(tmp_path / "pi"))
    buf = io.BytesIO()
    Image.new("RGB", (1, 1)).save(buf, "PNG")
    data = base64.b64encode(buf.getvalue()).decode("ascii")
    image = LocalSessionImage(mime_type="image/png", data=data)
    emitted = []
    ids = []
    await fake_pi.prompt_cli(
        "pi",
        str(tmp_path),
        None,
        "- my prompt\nnext",
        "local/vendor/code",
        "high",
        ids.append,
        lambda k, v: emitted.append((k, v)),
        images=[image],
    )
    assert ids == ["pi123"]
    argv, *records = [json.loads(line) for line in (tmp_path / "events").read_text().splitlines()]
    assert argv[:2] == ["--mode", "rpc"]
    assert "--no-approve" in argv and "--no-tools" in argv and "--no-mcp" in argv
    assert "--no-extensions" in argv and "--approve" not in argv
    assert all("prompt" not in a and data not in a for a in argv if not a.startswith("--no-"))
    commands = {r["type"]: r for r in records}
    assert (
        commands["set_model"]["provider"] == "local"
        and commands["set_model"]["modelId"] == "vendor/code"
    )
    assert commands["set_thinking_level"]["level"] == "high"
    assert commands["prompt"]["message"] == "- my prompt\nnext"
    assert commands["prompt"]["images"] == [
        {"type": "image", "mimeType": "image/png", "data": data}
    ]
    assert "".join(v for k, v in emitted if k == "delta") == "answer"
    assert "".join(v for k, v in emitted if k == "thinking") == "plan"
    opening, closing = [json.loads(v) for k, v in emitted if k == "activity"]
    assert opening["title"] == "test.py" and opening["status"] == "running"
    assert closing["id"] == opening["id"] == "t1" and closing["status"] == "completed"
    assert closing["output"] == "print(1)"


async def test_pi_rpc_error_and_cancel(tmp_path, fake_pi, monkeypatch):
    import asyncio

    from octop.infra.errors import OctopError

    monkeypatch.setenv("OCTOP_PI_SESSIONS_DIR", str(tmp_path / "pi"))
    with pytest.raises(OctopError) as error:
        await fake_pi.prompt_cli(
            "pi", str(tmp_path), None, "fail", None, None, lambda _: None, lambda *_: None
        )
    assert "provider refused" in str(error.value)
    assert "private-value" not in str(error.value.to_envelope())
    started = asyncio.Event()
    task = asyncio.create_task(
        fake_pi.prompt_cli(
            "pi", str(tmp_path), None, "wait", None, None, lambda _: started.set(), lambda *_: None
        )
    )
    await asyncio.wait_for(started.wait(), 4)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 5)


def test_pi_resume_uses_exact_indexed_transcript(hub, tmp_path, fake_pi):
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    log = tmp_path / "pi" / "nested" / "old_pi123.jsonl"
    pi_log(log, repo, message("user", "first"), message("assistant", "hi"))
    init_all_workspaces(hub)
    response = hub.client.post(f"{PATH}/send", json={"session_key": "pi:pi123", "prompt": "next"})
    assert response.status_code == 200, response.text
    events = hub.client.get(f"{PATH}/turn-stream", params={"session_key": "pi:pi123"})
    assert '"type": "done"' in events.text
    argv = json.loads((repo / "events").read_text().splitlines()[0])
    assert Path(argv[argv.index("--session") + 1]) == log.resolve()
    assert "--continue" not in argv and "--session-id" not in argv


def test_pi_file_scope_respects_user_selection_and_real_paths(tmp_path):
    from octop.infra.workspaces import local_sessions_pi as pi

    cwd = tmp_path / "workspace"
    cwd.mkdir()
    assert hasattr(pi, "allow_pi_file")
    assert pi.allow_pi_file(cwd, "read", {"path": "a.py"}, False)
    assert not pi.allow_pi_file(cwd, "edit", {"path": "a.py"}, False)
    assert pi.allow_pi_file(cwd, "write", {"path": "a.py"}, True)
    assert not pi.allow_pi_file(cwd, "bash", {"command": "pwd"}, True)
    assert not pi.allow_pi_file(cwd, "write", {"path": "../outside.py"}, True)
    assert not pi.allow_pi_file(cwd, "write", {"path": "~/other.py"}, True)
    assert not pi.allow_pi_file(cwd, "read", {"path": str(tmp_path / "other.py")}, True)
    assert not pi.allow_pi_file(cwd, "find", {"path": ".", "pattern": "../*"}, True)
    assert not pi.allow_pi_file(cwd, "write", {"path": ".git/config"}, True)
    try:
        (cwd / "link").symlink_to(tmp_path, target_is_directory=True)
    except OSError:
        pytest.skip("Cannot create symlink")
    assert not pi.allow_pi_file(cwd, "read", {"path": "link/other.py"}, False)


async def test_pi_refuses_when_approval_extension_was_not_loaded(tmp_path, fake_pi, monkeypatch):
    from octop.infra.errors import OctopError

    monkeypatch.setenv("OCTOP_PI_SESSIONS_DIR", str(tmp_path / "pi"))
    (tmp_path / "no_gate").touch()
    with pytest.raises(OctopError):
        await fake_pi.prompt_cli(
            "pi",
            str(tmp_path),
            None,
            "do it",
            None,
            None,
            lambda *_: None,
            lambda *_: None,
            workspace_authorized=True,
        )
    records = (tmp_path / "events").read_text().splitlines()[1:]
    assert "prompt" not in [json.loads(r)["type"] for r in records]


def test_pi_discovery_uses_the_desktop_search_path(hub, tmp_path, monkeypatch):
    from octop.infra.workspaces import local_sessions_discovery as discovery

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.setenv("PATH", "")
    tool = tmp_path / ".pi" / "bin" / "pi"
    tool.parent.mkdir(parents=True)
    tool.touch(mode=0o700)

    def which(name, path=None):
        return str(tool) if name == "pi" and str(tool.parent) in (path or "") else None

    monkeypatch.setattr(discovery.shutil, "which", which)
    discovery.clear_engine_availability_cache()
    try:
        engines = hub.client.get(PATH).json()["engines"]
        pi = next(e for e in engines if e["provider"] == "pi")
        assert pi["available"]
        assert pi["efforts"] == []  # Levels depend on the chosen provider/model.
    finally:
        discovery.clear_engine_availability_cache()


def test_pi_history_skips_directory_aliases_and_invalid_records(tmp_path, monkeypatch):
    from octop.infra.workspaces.local_sessions_history import file_sessions

    for key in ("OCTOP_PI_SESSIONS_DIR", "OCTOP_CODEX_SESSIONS_DIR", "OCTOP_CLAUDE_PROJECTS_DIR"):
        monkeypatch.setenv(key, str(tmp_path / key))
    root = tmp_path / "OCTOP_PI_SESSIONS_DIR"
    pi_log(root / "real" / "log.jsonl", tmp_path, message("user", "one"))
    try:
        (root / "alias").symlink_to(root / "real", target_is_directory=True)
    except OSError:
        pytest.skip("Cannot create symlink")
    assert [s.native_id for s in file_sessions()] == ["pi123"]


def test_pi_overview_retains_branch_links_but_discards_tool_payloads(tmp_path, monkeypatch):
    from octop.infra.workspaces.local_sessions_history import file_sessions, read_pi_messages
    from octop.infra.workspaces.local_sessions_pi import pi_entries

    for key in ("OCTOP_PI_SESSIONS_DIR", "OCTOP_CODEX_SESSIONS_DIR", "OCTOP_CLAUDE_PROJECTS_DIR"):
        monkeypatch.setenv(key, str(tmp_path / key))
    file = tmp_path / "OCTOP_PI_SESSIONS_DIR" / "entry_pi123.jsonl"
    pi_log(
        file,
        tmp_path,
        message("user", "first question"),
        message(
            "assistant",
            [
                {
                    "type": "toolCall",
                    "id": "op",
                    "name": "write",
                    "arguments": {"path": "notes.txt", "content": "file contents"},
                }
            ],
            provider="old",
            model="code",
        ),
        message("toolResult", [{"type": "text", "text": "tool output"}], toolCallId="op"),
        {**message("assistant", "discarded"), "parentId": "e0"},
        {**message("assistant", "latest response", provider="new", model="fast"), "parentId": "e2"},
    )
    compact = json.dumps(list(pi_entries(file, history=False)))
    assert "tool output" not in compact and "file contents" not in compact
    assert "first question" in compact and "discarded" not in compact
    (summary,) = file_sessions()
    assert (summary.title, summary.preview, summary.model) == (
        "first question",
        "latest response",
        "new/fast",
    )
    messages = read_pi_messages(file)
    assert len(messages) == 3
    assert messages[1].activities[0].output == "tool output"
