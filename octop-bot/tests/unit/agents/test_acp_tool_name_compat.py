"""A later ACP tool update must keep the title from the first event."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from acp.client.router import build_client_router
from langchain_core.messages import HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from octop_harness.acp.client import ACPHostedClient
from octop_harness.acp.managed import build_managed_graph
from octop_harness.acp.models import ACPConfig, ACPRunnerConfig

from octop.infra.agents.acp.permissions import install_acp_permission_queue
from octop.infra.agents.acp.tool_names import install_acp_tool_titles, permission_with_title

_CALL = "call-0\nfc_0"


def _client(runner: str = "cursor_cli") -> ACPHostedClient:
    install_acp_tool_titles()
    client = ACPHostedClient(
        runner_name=runner,
        runner_config=ACPRunnerConfig(command="agent", args=["acp"]),
        cwd=".",
    )
    client.start_prompt(lambda _payload, _is_last: None)
    return client


def _update(title: str | None) -> SimpleNamespace:
    return SimpleNamespace(
        tool_call_id=_CALL,
        title=title,
        kind="other",
        status="completed",
        raw_input=None,
        content=None,
        raw_output=None,
    )


def test_titleless_update_keeps_the_first_tool_name() -> None:
    client = _client()
    opened = client._tool_event_from_state(_update("Web Search"))
    assert opened is not None
    assert opened["name"] == "Web Search"

    finished = client._tool_event_from_state(_update(None))
    assert finished is not None
    assert finished["name"] == "Web Search"
    assert finished["title"] == "Web Search"


def test_chief_tool_keeps_its_identity_during_approval_and_completion() -> None:
    from acp.schema import ToolCallUpdate

    client = _client()
    opened = client._tool_event_from_state(_update("octop-agents: octop_bot_create"))
    assert opened and opened["name"] == "octop_bot_create"
    call = ToolCallUpdate(tool_call_id=_CALL)
    assert permission_with_title(client, call).title == "octop_bot_create"
    assert call.title is None
    other = ToolCallUpdate(tool_call_id="unrelated")
    assert permission_with_title(client, other).title is None
    finished = client._tool_event_from_state(_update(None))
    assert finished and finished["name"] == opened["name"]


def test_new_prompt_does_not_reuse_the_previous_title() -> None:
    client = _client()
    client._tool_event_from_state(_update("Web Search"))
    client.start_prompt(lambda _payload, _is_last: None)

    finished = client._tool_event_from_state(_update(None))
    assert finished is not None
    assert finished["name"] == "unknown"


@pytest.mark.parametrize(
    ("server", "tool", "name", "paths"),
    [
        ("octop-files", "send_file_to_user", "send_file_to_user", ["out/report.md"]),
        ("notes", "search", "notes: search", []),
        ("octop-notes", "execute", "octop-notes: execute", []),
    ],
)
async def test_codex_approval_reaches_the_chat_with_tool_and_file(server, tool, name, paths):
    install_acp_permission_queue()
    client = _client("codex")
    client.start_prompt(AsyncMock())
    route = build_client_router(client)
    await route(
        "session/update",
        {
            "sessionId": "sess",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": _CALL,
                "title": f"{server}: {tool}",
                "rawInput": {
                    "server": server,
                    "tool": tool,
                    "arguments": {"file_path": "out/report.md"},
                },
            },
        },
        True,
    )
    request = asyncio.create_task(
        route(
            "session/request_permission",
            {
                "sessionId": "sess",
                "toolCall": {"toolCallId": _CALL},
                "options": [{"optionId": "ok", "kind": "allow_once", "name": "OK"}],
            },
            False,
        )
    )
    await asyncio.wait_for(client.wait_for_permission_request(), timeout=5)
    pending = client.pending_permission
    client.resolve_permission("ok")
    await request
    assert pending and (pending.tool_name, pending.paths) == (name, paths)

    service = AsyncMock()
    service.run_turn.return_value = {
        "status": "permission_required",
        "suspended_permission": pending,
    }
    service.get_pending_permission.return_value = pending
    graph = build_managed_graph(
        runner="codex",
        cwd=".",
        acp_config=ACPConfig(),
        checkpointer=InMemorySaver(),
        service=service,
    )
    result = await graph.ainvoke(
        {"messages": [HumanMessage(content="send")]}, config={"configurable": {"thread_id": "t"}}
    )
    action = result["__interrupt__"][0].value["action_requests"][0]
    assert action["name"] == name
    assert action["args"].get("path") == (paths[0] if paths else None)


def test_codex_approval_does_not_overwrite_a_location_or_leak_across_turns() -> None:
    client = _client("codex")
    started = _update("octop-files: send_file_to_user")
    started.raw_input = {
        "server": "octop-files",
        "tool": "send_file_to_user",
        "arguments": {"file_path": "first.txt"},
    }
    client._tool_event_from_state(started)
    call = {"toolCallId": _CALL}
    assert permission_with_title(client, call)["locations"] == [{"path": "first.txt"}]
    explicit = {**call, "locations": [{"path": "second.txt"}]}
    assert permission_with_title(client, explicit)["locations"] == explicit["locations"]
    client.start_prompt(AsyncMock())
    assert permission_with_title(client, call) == {"toolCallId": _CALL}


def test_mcp_action_can_arrive_before_start_prompt() -> None:
    client = _client("codex")
    del client._octop_mcp_actions
    client._octop_tool_titles["earlier"] = "read"
    update = _update("octop-files: send_file_to_user")
    update.raw_input = {"server": "octop-files", "tool": "send_file_to_user"}
    client._tool_event_from_state(update)
    assert permission_with_title(client, {"toolCallId": _CALL})["title"] == "send_file_to_user"
    assert permission_with_title(client, {"toolCallId": "earlier"})["title"] == "read"
