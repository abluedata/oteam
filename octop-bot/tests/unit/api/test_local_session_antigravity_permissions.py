"""Antigravity local session ACP permission auto-approval for authorized workspaces."""

from __future__ import annotations

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from acp.schema import PermissionOption
from tests.unit.api import test_local_sessions

from octop.infra.workspaces import local_sessions_acp as acp
from octop.infra.workspaces import local_sessions_discovery as discovery
from octop.infra.workspaces.local_sessions_history import ExternalSession
from octop.infra.workspaces.local_sessions_init import show_workspace

workspace_server = test_local_sessions.workspace_server
hub = test_local_sessions.hub
PATH = test_local_sessions.PATH


def _mcp_options() -> list[PermissionOption]:
    return [
        PermissionOption(option_id="allow-always", name="Allow always", kind="allow_always"),
        PermissionOption(option_id="allow-once", name="Allow once", kind="allow_once"),
        PermissionOption(option_id="reject-once", name="Deny", kind="reject_once"),
    ]


async def test_session_client_denies_by_default_and_prefers_allow_once():
    client = acp.SessionClient(Mock())
    denied = await client.request_permission(
        session_id="s1",
        tool_call=SimpleNamespace(title="mcp_agy-fast_fast_batch_search"),
        options=_mcp_options(),
    )
    assert denied.outcome.outcome == "cancelled"

    authorized = acp.SessionClient(Mock(), auto_approve=True)
    approved = await authorized.request_permission(
        session_id="s1",
        tool_call=SimpleNamespace(title="mcp_agy-fast_fast_batch_search"),
        options=_mcp_options(),
    )
    assert approved.outcome.outcome == "selected"
    assert approved.outcome.option_id == "allow-once"

    fallback = await authorized.request_permission(
        session_id="s1",
        options=[
            {"optionId": "deny", "kind": "reject_once", "name": "Deny"},
            {"optionId": "always", "kind": "allow_always", "name": "Allow always"},
        ],
    )
    assert fallback.outcome.outcome == "selected"
    assert fallback.outcome.option_id == "always"

    named_only = await authorized.request_permission(
        session_id="s1",
        options=[
            {"optionId": "no", "kind": "", "name": "Disallow"},
            {"optionId": "no2", "kind": "", "name": "Don't allow"},
            {"optionId": "yes", "kind": "", "name": "Approve tool"},
        ],
    )
    assert named_only.outcome.outcome == "selected"
    assert named_only.outcome.option_id == "yes"

    reject_only = await authorized.request_permission(
        session_id="s1",
        options=[PermissionOption(option_id="deny", name="Deny", kind="reject_once")],
    )
    assert reject_only.outcome.outcome == "cancelled"

    empty = await authorized.request_permission(session_id="s1", options=[])
    assert empty.outcome.outcome == "cancelled"


async def test_prompt_antigravity_approves_only_during_authorized_prompt_turn(
    tmp_path, monkeypatch
):
    observed: list[tuple[str, str, str | None]] = []
    clients: list[acp.SessionClient] = []

    def make_conn(client: acp.SessionClient) -> AsyncMock:
        conn = AsyncMock()

        async def resume(**_kwargs):
            resp = await client.request_permission(session_id="s", options=_mcp_options())
            observed.append(
                ("resume", resp.outcome.outcome, getattr(resp.outcome, "option_id", None))
            )
            return SimpleNamespace(session_id="s", config_options=[])

        async def prompt(**_kwargs):
            resp = await client.request_permission(session_id="s", options=_mcp_options())
            observed.append(
                ("prompt", resp.outcome.outcome, getattr(resp.outcome, "option_id", None))
            )
            return SimpleNamespace(stop_reason="end_turn")

        conn.resume_session.side_effect = resume
        conn.prompt.side_effect = prompt
        return conn

    @asynccontextmanager
    async def connect(client, cwd=None):
        clients.append(client)
        yield make_conn(client)

    monkeypatch.setattr(acp, "connection", connect)

    await acp.prompt_antigravity(
        str(tmp_path), "s", "continue", None, None, Mock(), Mock(), workspace_authorized=False
    )
    await acp.prompt_antigravity(
        str(tmp_path), "s", "continue", None, None, Mock(), Mock(), workspace_authorized=True
    )

    assert observed == [
        ("resume", "cancelled", None),
        ("prompt", "cancelled", None),
        ("resume", "cancelled", None),
        ("prompt", "selected", "allow-once"),
    ]
    assert all(client.auto_approve is False for client in clients)


@pytest.mark.parametrize("resume", [False, True])
def test_selected_workspace_authorizes_antigravity_and_reset_revokes(
    hub, tmp_path, monkeypatch, resume
):
    cwd = tmp_path / "fuheng"
    key = test_local_sessions.register(hub, cwd, "Fuheng")
    monkeypatch.setattr(
        discovery,
        "list_antigravity_sessions",
        AsyncMock(return_value=[ExternalSession("antigravity", "ag-1", str(cwd), "Fuheng")]),
    )
    outcomes: list[tuple[str, str | None]] = []

    @asynccontextmanager
    async def connect(client, cwd=None):
        conn = AsyncMock()
        conn.new_session.return_value = SimpleNamespace(session_id="ag-1", config_options=[])
        conn.resume_session.return_value = SimpleNamespace(session_id="ag-1", config_options=[])

        async def prompt(**_kwargs):
            resp = await client.request_permission(session_id="ag-1", options=_mcp_options())
            outcomes.append((resp.outcome.outcome, getattr(resp.outcome, "option_id", None)))
            return SimpleNamespace(stop_reason="end_turn")

        conn.prompt.side_effect = prompt
        yield conn

    monkeypatch.setattr(acp, "connection", connect)

    route = "send" if resume else "create"
    body = (
        {"session_key": "antigravity:ag-1", "prompt": "继续"}
        if resume
        else {"workspace_id": key, "provider": "antigravity", "prompt": "继续"}
    )

    def run_turn() -> tuple[str, str | None]:
        before = len(outcomes)
        res = hub.client.post(f"{PATH}/{route}", json=body)
        assert res.status_code == 200, res.text
        sid = res.json()["session_key"]
        hub.client.get(f"{PATH}/turn-stream", params={"session_key": sid})
        assert len(outcomes) == before + 1
        return outcomes[-1]

    # Visible-only workspaces (browsed/registered via Workspaces) do not auto-approve.
    show_workspace(hub.services, hub.admin, key)
    assert run_turn() == ("cancelled", None)

    # Selecting the workspace in Sessions init authorizes single-use ACP tool approval.
    assert hub.client.post(f"{PATH}/init", json={"workspace_ids": [key]}).status_code == 200
    assert run_turn() == ("selected", "allow-once")

    # Deselecting or resetting revokes auto-approval on subsequent turns.
    assert hub.client.post(f"{PATH}/init", json={"workspace_ids": []}).status_code == 200
    assert run_turn() == ("cancelled", None)

    assert hub.client.post(f"{PATH}/init", json={"workspace_ids": [key]}).status_code == 200
    assert hub.client.post(f"{PATH}/init", json={"reset": True}).status_code == 200
    assert run_turn() == ("cancelled", None)
