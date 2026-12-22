"""Managed ACP events must carry tool details through streaming and history."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import octop_harness.acp.managed as managed
import pytest
from acp.schema import ToolCallProgress, ToolCallStart
from octop_harness.acp.client import ACPHostedClient
from octop_harness.acp.models import ACPRunnerConfig

from octop.infra.agents.acp import (
    install_acp_file_edits,
    install_acp_tool_payloads,
    install_acp_tool_titles,
)
from octop.infra.agents.acp.tool_payloads import extract_acp_tool_args, extract_acp_tool_output

_CALL = "payload-call"
_INPUT = {"workspace": "ai-team", "query": "autofill"}
_JSON = '{"assignments": [{"title": "Task 1"}]}'
_MCP = {"content": [{"type": "text", "text": _JSON}], "isError": False}
_NESTED = {"type": "content", "content": {"type": "text", "text": "roster info"}}


@pytest.fixture
def client() -> ACPHostedClient:
    # Use the same patches and installation order as production.
    install_acp_tool_titles()
    install_acp_tool_payloads()
    install_acp_file_edits()
    client = ACPHostedClient(
        runner_name="codex",
        runner_config=ACPRunnerConfig(command="agent", args=["acp"]),
        cwd=".",
    )
    client.start_prompt(lambda _payload, _is_last: None)
    return client


def _progress(**fields: Any) -> ToolCallProgress:
    return ToolCallProgress.model_validate(
        {"sessionUpdate": "tool_call_update", "toolCallId": _CALL, **fields}
    )


def _event(client: ACPHostedClient, update: Any) -> dict[str, Any]:
    event = client._tool_event_from_state(update)
    assert event is not None
    return event


def _round_trip(client: ACPHostedClient, *updates: Any) -> tuple[list[Any], list[Any]]:
    opened: dict[str, int] = {}
    index = 0
    calls: list[Any] = []
    text: list[str] = []
    reasoning: list[str] = []
    tools: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    for update in updates:
        chunks, index = managed._tool_chunks(_event(client, update), opened, index)
        for chunk in chunks:
            calls.extend(chunk.message.tool_call_chunks)
            managed._collect_managed_chunk(chunk, text, reasoning, tools, by_id)
    assert not opened
    return calls, managed._managed_history_messages(text, reasoning, tools)


def test_mcp_output_survives_completion_but_not_a_new_prompt(client: ACPHostedClient) -> None:
    first = _progress(status="in_progress", rawOutput=_MCP)
    final = _progress(status="completed")
    assert _event(client, first)["output"] == _JSON
    assert _event(client, _progress(toolCallId="other"))["output"] == ""
    assert _event(client, final)["output"] == _JSON
    newer = _progress(content=[_NESTED], rawOutput=_MCP)
    assert _event(client, newer)["output"] == "roster info"
    assert _event(client, final)["output"] == "roster info"
    client.start_prompt(lambda _payload, _is_last: None)
    assert _event(client, final)["output"] == ""


@pytest.mark.parametrize("late", [False, True])
def test_stream_and_checkpoint_share_one_input(client: ACPHostedClient, late: bool) -> None:
    start = ToolCallStart.model_validate(
        {
            "sessionUpdate": "tool_call",
            "toolCallId": _CALL,
            "title": "unknown" if late else "octop_bot_progress",
            "rawInput": None if late else _INPUT,
        }
    )
    calls, messages = _round_trip(
        client,
        start,
        _progress(title="octop_bot_progress", rawInput=_INPUT, rawOutput=_MCP),
        _progress(status="completed", rawInput=_INPUT),
    )
    assert [json.loads(c["args"]) for c in calls if c["args"]] == [_INPUT]
    assert [c["index"] for c in calls] == ([0, 0] if late else [0])
    assert messages[0].tool_calls[0]["args"] == _INPUT
    assert messages[0].tool_calls[0]["name"] == "octop_bot_progress"
    assert messages[1].content == _JSON


@pytest.mark.parametrize("old", [None, "before"])
def test_native_diff_replaces_earlier_generic_args(
    client: ACPHostedClient, old: str | None
) -> None:
    diff = {"type": "diff", "path": "app.py", "newText": "after", "oldText": old}
    update = _progress(content=[diff], rawInput=_INPUT, status="completed")
    assert "args" not in _event(client, update)
    calls, messages = _round_trip(client, _progress(rawInput=_INPUT), update)
    expected = {"file_path": "app.py"}
    if old is None:
        expected["content"] = "after"
    else:
        expected.update(old_string=old, new_string="after")
    assert json.loads(calls[-1]["args"]) == expected
    assert messages[0].tool_calls[0]["name"] == ("write_file" if old is None else "edit_file")
    assert messages[0].tool_calls[0]["args"] == expected


def test_pending_edit_never_emits_generic_input(client: ACPHostedClient) -> None:
    start = _progress(kind="edit", rawInput={"path": "demo.py"})
    assert "args" not in _event(client, start)
    calls, messages = _round_trip(
        client, start, _progress(rawInput=_INPUT), _progress(status="completed")
    )
    assert [json.loads(c["args"]) for c in calls if c["args"]] == [{"file_path": "demo.py"}]
    assert messages[0].tool_calls[0]["name"] == "edit_file"


def test_install_is_idempotent(client: ACPHostedClient) -> None:
    event = ACPHostedClient._tool_event_from_state
    start = ACPHostedClient.start_prompt
    install_acp_tool_payloads()
    assert event is ACPHostedClient._tool_event_from_state
    assert start is ACPHostedClient.start_prompt
    assert client._tool_event_from_state(SimpleNamespace()) is None


def test_nested_dict_and_schema_content_take_priority() -> None:
    for update in (
        SimpleNamespace(content=[_NESTED], raw_output="fallback"),
        _progress(content=[_NESTED], rawOutput="fallback"),
    ):
        assert extract_acp_tool_output(update) == "roster info"
    blocks = ["  a ", {"type": "diff", "text": "ignore"}, {"content": " b "}, _NESTED]
    assert extract_acp_tool_output(SimpleNamespace(content=blocks)) == "a\nb\nroster info"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (_MCP, _JSON),
        ({"Ok": _MCP}, _JSON),
        ({"Ok": " done "}, "done"),
        ({"content": [], "isError": False}, ""),
        ({"Ok": {"content": [], "isError": False}}, ""),
        ({"content": [{"type": "text", "text": "  "}], "isError": False}, ""),
        (
            {"content": [], "structuredContent": {"assignments": [{"title": "X"}]}},
            '{"assignments": [{"title": "X"}]}',
        ),
        ({"result": {"content": " result "}}, "result"),
        ({"content": [_NESTED]}, "roster info"),
        ({"stdout": " first\n", "stderr": " second ", "exitCode": 1}, "first\nsecond"),
        ({"stdout": "ok", "value": 0}, '{"stdout": "ok", "value": 0}'),
        ({"assignments": [{"title": "甲"}]}, '{"assignments": [{"title": "甲"}]}'),
        ([{"title": "A"}], '[{"title": "A"}]'),
        ([{"type": "text", "text": "one"}, {"type": "text", "text": "two"}], "one\ntwo"),
        (["a", "b"], '["a", "b"]'),
        (False, "False"),
        (0, "0"),
        (0.5, "0.5"),
        (" plain ", "plain"),
        (None, ""),
        ({}, ""),
        ([], ""),
    ],
)
def test_raw_output(raw: Any, expected: str) -> None:
    assert extract_acp_tool_output(SimpleNamespace(raw_output=raw)) == expected


@pytest.mark.parametrize("raw", [None, {}, [], "", "  ", "null", '""', "{}", "[]"])
def test_empty_input_is_omitted(raw: Any) -> None:
    assert extract_acp_tool_args(SimpleNamespace(raw_input=raw)) == ""


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (_INPUT, _INPUT),
        (json.dumps(_INPUT), _INPUT),
        ("  ls -la ", {"input": "ls -la"}),
        (["a"], {"input": ["a"]}),
        ("[1]", {"input": [1]}),
        ("false", {"input": False}),
        (0, {"input": 0}),
    ],
)
def test_inputs_are_json_objects(raw: Any, expected: dict[str, Any]) -> None:
    assert json.loads(extract_acp_tool_args(SimpleNamespace(raw_input=raw))) == expected


@pytest.mark.parametrize("kind", ["edit", "DELETE", " move "])
def test_file_kinds_skip_raw_input(kind: str) -> None:
    assert extract_acp_tool_args(SimpleNamespace(raw_input=_INPUT, kind=kind)) == ""


def test_bounds_preserve_valid_argument_objects() -> None:
    long = "文" * 20_000
    assert extract_acp_tool_output(SimpleNamespace(raw_output=long)) == long[:4000]
    assert extract_acp_tool_output(SimpleNamespace(), existing=long, max_chars=8) == long[:8]
    update = SimpleNamespace(raw_input={"text": long, "query": "ok"})
    args = extract_acp_tool_args(update)
    assert len(args) <= 16_000
    assert json.loads(args) == {"text": long[:2000] + "…", "query": "ok"}
    assert extract_acp_tool_args(update, max_chars=10) == ""
    nested = SimpleNamespace(raw_input={"items": [{"text": long}], "id": 1})
    args = extract_acp_tool_args(nested)
    assert len(args) <= 16_000
    assert json.loads(args)["id"] == 1
    assert isinstance(json.loads(args)["items"], str)
