"""Imported session titles: background generation, persistent cache and title-only changes."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import pytest
from tests.unit.api.test_local_sessions import (
    PATH,
    codex_log,
    codex_message,
    register,
)
from tests.unit.api.test_local_sessions import hub as hub
from tests.unit.api.test_local_sessions import workspace_server as workspace_server

from octop.infra.workspaces import local_sessions_titles as titles
from octop.infra.workspaces.local_sessions_discovery import discover_sessions


async def _data(hub, tmp_path, text="请帮我定位新疆采购订单重复提交的问题，并补充验证步骤"):
    project = tmp_path / "project"
    register(hub, project, "Project")
    codex_log(tmp_path, "title-test", project, [codex_message("user", text)])
    index = await discover_sessions(hub.services, hub.manager, hub.hub, hub.admin, [])
    return index, index.overview()


async def _drain():
    await asyncio.gather(*list(titles._tasks.values()))
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_titles_return_immediately_then_persist_only_the_title(hub, tmp_path, monkeypatch):
    index, original = await _data(hub, tmp_path)
    hub.manager.has_regular_chat_model.return_value = True
    entered, release = asyncio.Event(), asyncio.Event()

    async def generate(**kwargs):
        entered.set()
        await release.wait()
        return "“采购订单重复提交排查”"

    model = AsyncMock(side_effect=generate)
    monkeypatch.setattr(titles, "run_text_assist", model)
    first = await titles.compact_overview_titles(
        hub.services, hub.manager, hub.admin, index, original
    )
    assert first == original
    await entered.wait()
    # A second overview while the model is pending must not duplicate the call.
    await titles.compact_overview_titles(hub.services, hub.manager, hub.admin, index, original)
    assert model.await_count == 1
    release.set()
    await _drain()
    refreshed = await titles.compact_overview_titles(
        hub.services, hub.manager, hub.admin, index, original
    )
    before, after = original.recent[0], refreshed.recent[0]
    assert after.title == "采购订单重复提交排查"
    assert after.model_dump(exclude={"title"}) == before.model_dump(exclude={"title"})
    assert refreshed.workspaces[0].sessions[0].title == after.title
    assert original.recent[0].title != after.title
    assert model.await_args.kwargs["kind"] == "chat.thread_title"
    assert not titles._tasks

    # Reconstructing discovery simulates refresh/restart: the title is persisted.
    new_index = await discover_sessions(hub.services, hub.manager, hub.hub, hub.admin, [])
    again = await titles.compact_overview_titles(
        hub.services, hub.manager, hub.admin, new_index, new_index.overview()
    )
    assert again.recent[0].title == after.title
    assert model.await_count == 1
    assert (
        await titles.cached_session_title(hub.services, hub.other, before)
    ).title == before.title

    detail = hub.client.get(f"{PATH}/detail", params={"session_key": before.session_key}).json()
    assert detail["session"]["title"] == after.title
    assert detail["messages"][0]["content"] == model.await_args.kwargs["text"]


@pytest.mark.asyncio
async def test_model_failure_keeps_original_and_does_not_retry_each_poll(
    hub, tmp_path, monkeypatch
):
    index, original = await _data(hub, tmp_path)
    hub.manager.has_regular_chat_model.return_value = True
    model = AsyncMock(side_effect=TimeoutError)
    monkeypatch.setattr(titles, "run_text_assist", model)
    await titles.compact_overview_titles(hub.services, hub.manager, hub.admin, index, original)
    await _drain()
    again = await titles.compact_overview_titles(
        hub.services, hub.manager, hub.admin, index, original
    )
    assert again == original
    assert model.await_count == 1
    assert not titles._tasks


@pytest.mark.asyncio
async def test_no_regular_model_does_not_start_subscription_turn(hub, tmp_path, monkeypatch):
    index, original = await _data(hub, tmp_path)
    hub.manager.has_regular_chat_model.return_value = False
    model = AsyncMock()
    monkeypatch.setattr(titles, "run_text_assist", model)
    assert (
        await titles.compact_overview_titles(hub.services, hub.manager, hub.admin, index, original)
        == original
    )
    model.assert_not_called()
    assert not titles._tasks


@pytest.mark.asyncio
async def test_changed_source_title_is_preserved(hub, tmp_path, monkeypatch):
    index, original = await _data(hub, tmp_path)
    hub.manager.has_regular_chat_model.return_value = True
    model = AsyncMock(return_value="重复提交排查")
    monkeypatch.setattr(titles, "run_text_assist", model)
    await titles.compact_overview_titles(hub.services, hub.manager, hub.admin, index, original)
    await _drain()
    session = original.recent[0]
    session.title = "我的自定义标题"
    again = await titles.compact_overview_titles(
        hub.services, hub.manager, hub.admin, index, original
    )
    assert again.recent[0].title == "我的自定义标题"
    assert model.await_count == 1
    assert not titles._tasks


@pytest.mark.asyncio
async def test_attachment_inventory_is_not_used_as_the_question(hub, tmp_path, monkeypatch):
    index, original = await _data(
        hub,
        tmp_path,
        "# Files mentioned by the user:\nreport.pdf\n\n## My request:\n排查采购订单重复提交",
    )
    hub.manager.has_regular_chat_model.return_value = True
    model = AsyncMock(return_value="采购订单重复提交排查")
    monkeypatch.setattr(titles, "run_text_assist", model)
    await titles.compact_overview_titles(hub.services, hub.manager, hub.admin, index, original)
    await _drain()
    assert model.await_args.kwargs["text"] == "排查采购订单重复提交"


@pytest.mark.parametrize("text,expected", [("字" * 30, "字" * 20), ("a " * 15, "a a a a a a a a")])
def test_model_title_length_is_bounded(text, expected):
    assert titles._compact(text) == expected
