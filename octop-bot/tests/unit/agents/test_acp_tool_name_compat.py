"""A later ACP tool update must keep the title from the first event."""

from __future__ import annotations

from types import SimpleNamespace

from octop_harness.acp.client import ACPHostedClient
from octop_harness.acp.models import ACPRunnerConfig

from octop.infra.agents.acp.tool_names import install_acp_tool_titles, permission_with_title

_CALL = "call-0\nfc_0"


def _client() -> ACPHostedClient:
    install_acp_tool_titles()
    client = ACPHostedClient(
        runner_name="cursor_cli",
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
