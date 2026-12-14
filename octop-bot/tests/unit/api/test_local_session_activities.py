"""Provider records retain execution order and tool results in local sessions."""

import json
from types import SimpleNamespace
from unittest.mock import Mock

from octop.infra.workspaces.local_sessions_acp import SessionClient
from octop.infra.workspaces.local_sessions_activity import tool_activity
from octop.infra.workspaces.local_sessions_cli import CliEvents
from octop.infra.workspaces.local_sessions_history import read_claude_messages, read_codex_messages
from octop.infra.workspaces.local_sessions_runtime import LocalSessionRuntime, Turn
from octop.infra.workspaces.local_sessions_types import LocalSessionSummary


def write_log(path, records):
    path.write_text("\n".join(json.dumps(row) for row in records), encoding="utf-8")
    return path


def item(payload):
    return {"type": "response_item", "payload": payload}


def test_codex_history_keeps_order_results_and_trailing_tools(tmp_path):
    path = write_log(
        tmp_path / "history.jsonl",
        [
            item(
                {
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": "fix"}],
                }
            ),
            item(
                {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Checking"}],
                }
            ),
            item(
                {
                    "type": "function_call",
                    "name": "exec_command",
                    "call_id": "c1",
                    "arguments": '{"cmd":"npm test"}',
                }
            ),
            item(
                {
                    "type": "function_call_output",
                    "call_id": "c1",
                    "output": "Process exited with code 1\nFAIL",
                }
            ),
            item(
                {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Retrying"}],
                }
            ),
            item(
                {
                    "type": "custom_tool_call",
                    "name": "apply_patch",
                    "call_id": "p1",
                    "input": "*** Update File: app.py\n-old\n+new",
                }
            ),
            item({"type": "custom_tool_call_output", "call_id": "p1", "output": "Success"}),
        ],
    )
    messages = read_codex_messages(path)
    activities = [a for m in messages for a in m.activities]
    assert [a.kind for a in activities] == ["text", "tool", "text", "tool"]
    assert activities[1].input == "npm test"
    assert activities[1].status == "failed"
    assert "FAIL" in activities[1].output
    assert activities[-1].files == ["app.py"]
    assert activities[-1].additions == activities[-1].deletions == 1
    assert activities[-1].status == "completed"


def test_claude_history_links_results_without_fake_user_messages(tmp_path):
    records = [
        {"type": "user", "message": {"content": "work"}},
        {
            "type": "assistant",
            "message": {
                "content": [
                    {"type": "text", "text": "Inspect"},
                    {
                        "type": "tool_use",
                        "id": "read1",
                        "name": "Read",
                        "input": {"file_path": "app.py"},
                    },
                ]
            },
        },
        {
            "type": "user",
            "message": {
                "content": [
                    {
                        "type": "tool_result",
                        "tool_use_id": "read1",
                        "content": "missing file",
                        "is_error": True,
                    },
                ]
            },
        },
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done"}]}},
    ]
    messages = read_claude_messages(write_log(tmp_path / "claude.jsonl", records))
    assert len(messages) == 3
    activity = messages[1].activities[1]
    assert activity.title == "app.py"
    assert activity.output == "missing file"
    assert activity.status == "failed"


def test_codex_cli_emits_tool_start_and_result_with_same_id():
    emit = Mock()
    events = CliEvents(Mock(), emit)
    for kind, extra in [
        ("item.started", {}),
        ("item.completed", {"exit_code": 2, "aggregated_output": "bad"}),
    ]:
        events.codex(
            {
                "type": kind,
                "item": {
                    "id": "cmd1",
                    "type": "command_execution",
                    "command": "make test",
                    **extra,
                },
            }
        )
    records = [json.loads(call.args[1]) for call in emit.call_args_list]
    assert [record["status"] for record in records] == ["running", "failed"]
    assert all(record["id"] == "cmd1" for record in records)
    assert records[-1]["output"] == "bad"


def test_claude_cli_preserves_result_and_command():
    emit = Mock()
    events = CliEvents(Mock(), emit)
    events.claude(
        {
            "type": "assistant",
            "message": {
                "content": [
                    {"type": "tool_use", "id": "c", "name": "Bash", "input": {"command": "pwd"}}
                ]
            },
        }
    )
    events.claude(
        {
            "type": "user",
            "message": {
                "content": [{"type": "tool_result", "tool_use_id": "c", "content": "/repo"}]
            },
        }
    )
    assert [json.loads(call.args[1])["id"] for call in emit.call_args_list] == ["c", "c"]


async def test_acp_update_preserves_input_and_matches_call():
    emit = Mock()
    client = SessionClient(emit)
    await client.session_update(
        "session",
        SimpleNamespace(
            session_update="tool_call",
            tool_call_id="t",
            title="Run tests",
            kind="execute",
            raw_input={"command": "npm test"},
            status="in_progress",
        ),
    )
    await client.session_update(
        "session",
        SimpleNamespace(
            session_update="tool_call_update",
            tool_call_id="t",
            status="completed",
            raw_output="passed",
        ),
    )
    result = json.loads(emit.call_args.args[1])
    assert result["id"] == "t"
    assert result["input"] == "npm test"
    assert result["output"] == "passed"
    assert result["status"] == "completed"


async def test_runtime_reconnect_replays_ordered_snapshot_and_merges_result():
    state = LocalSessionRuntime()
    turn = Turn(
        LocalSessionSummary(
            session_key="codex:s",
            provider="codex",
            provider_label="Codex",
            workspace_path="/repo",
            native_id="s",
            title="Work",
            cwd="/repo",
            workspace_id="w",
            workspace_name="Repo",
        )
    )
    state.turns["codex:s"] = turn
    turn.emit("delta", "Checking")
    turn.emit(
        "activity",
        tool_activity(
            {"id": "c", "name": "Bash", "input": {"command": "pwd"}}, status="running"
        ).model_dump_json(),
    )
    turn.emit(
        "activity",
        tool_activity(
            {"tool_use_id": "c", "type": "tool_result", "content": "/repo"}, status="completed"
        ).model_dump_json(),
    )
    turn.emit("delta", "Done")
    turn.terminal = {"type": "done"}
    records = [event async for event in state.events("codex:s")]
    assert records[0]["type"] == "snapshot"
    activities = records[0]["activities"]
    assert [a["kind"] for a in activities] == ["text", "tool", "text"]
    assert activities[1]["title"] == "pwd"
    assert activities[1]["input"] == "pwd"
    assert activities[1]["output"] == "/repo"
    assert activities[1]["status"] == "completed"
    assert records[-1]["type"] == "done"


async def test_acp_schema_content_updates_are_json_serializable():
    from acp.schema import ToolCallProgress, ToolCallStart

    emit = Mock()
    client = SessionClient(emit)
    await client.session_update(
        "s",
        ToolCallStart.model_validate(
            {
                "sessionUpdate": "tool_call",
                "toolCallId": "schema-call",
                "title": "Read file",
                "kind": "read",
                "status": "in_progress",
                "rawInput": {"path": "app.py"},
            }
        ),
    )
    await client.session_update(
        "s",
        ToolCallProgress.model_validate(
            {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "schema-call",
                "status": "completed",
                "content": [
                    {"type": "content", "content": {"type": "text", "text": "file contents"}}
                ],
            }
        ),
    )
    activity = json.loads(emit.call_args.args[1])
    assert activity["title"] == "app.py"
    assert "file contents" in activity["output"]
    assert activity["status"] == "completed"


async def test_acp_diff_update_keeps_counts_without_locations():
    from acp.schema import ToolCallProgress, ToolCallStart

    emit = Mock()
    client = SessionClient(emit)
    await client.session_update(
        "s",
        ToolCallStart.model_validate(
            {
                "sessionUpdate": "tool_call",
                "toolCallId": "edit",
                "title": "Edit",
                "kind": "edit",
                "status": "in_progress",
            }
        ),
    )
    await client.session_update(
        "s",
        ToolCallProgress.model_validate(
            {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "edit",
                "status": "completed",
                "content": [
                    {"type": "diff", "path": "app.py", "oldText": "old", "newText": "new\nextra"}
                ],
            }
        ),
    )
    activity = json.loads(emit.call_args.args[1])
    assert activity["files"] == ["app.py"]
    assert activity["additions"] == 2
    assert activity["deletions"] == 1


def test_claude_stream_preserves_tool_between_text_chunks():
    emit = Mock()
    events = CliEvents(Mock(), emit)
    events.claude({"type": "stream_event", "event": {"type": "message_start"}})
    events.claude(
        {
            "type": "stream_event",
            "event": {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "Before"},
            },
        }
    )
    events.claude(
        {
            "type": "stream_event",
            "event": {
                "type": "content_block_start",
                "index": 1,
                "content_block": {"type": "tool_use", "id": "t", "name": "Bash", "input": {}},
            },
        }
    )
    events.claude(
        {
            "type": "stream_event",
            "event": {
                "type": "content_block_delta",
                "index": 1,
                "delta": {"type": "input_json_delta", "partial_json": '{"command":"npm test"}'},
            },
        }
    )
    events.claude({"type": "stream_event", "event": {"type": "content_block_stop", "index": 1}})
    events.claude(
        {
            "type": "stream_event",
            "event": {
                "type": "content_block_delta",
                "index": 2,
                "delta": {"type": "text_delta", "text": "After"},
            },
        }
    )
    calls = [call.args for call in emit.call_args_list]
    assert [kind for kind, _ in calls] == ["delta", "activity", "activity", "delta"]
    assert json.loads(calls[2][1])["input"] == "npm test"


def test_history_recognizes_structured_mcp_failure(tmp_path):
    path = write_log(
        tmp_path / "error.jsonl",
        [
            item({"type": "function_call", "name": "search", "call_id": "t", "arguments": "{}"}),
            item(
                {
                    "type": "function_call_output",
                    "call_id": "t",
                    "output": {"isError": True, "content": "unavailable"},
                }
            ),
        ],
    )
    assert read_codex_messages(path)[0].activities[0].status == "failed"


def test_patch_counts_increment_and_decrement_source_lines():
    activity = tool_activity(
        {
            "name": "apply_patch",
            "input": "*** Begin Patch\n*** Update File: a.ts\n---counter;\n+++counter;\n*** End Patch",
        }
    )
    assert activity.additions == activity.deletions == 1


def test_native_edit_counts_increment_lines_after_diff_headers():
    activity = tool_activity(
        {
            "name": "Edit",
            "input": {"file_path": "a.ts", "old_string": "--counter;", "new_string": "++counter;"},
        }
    )
    assert activity.additions == activity.deletions == 1
