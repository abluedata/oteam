"""Tests for /compact summarization slash command."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from octop_harness.compaction import CompactResult

from octop.config import OctopConfig
from octop.infra.agents.manager import AgentManager
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.sessions import SessionRepo
from octop.infra.db.repos.threads import ThreadRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.db.services import build_shared_services
from octop.infra.gateway.slash import BufferSink, SlashCommand, build_default_dispatcher
from octop.infra.gateway.slash.ctx import SlashCtx
from octop.infra.gateway.slash.handlers.composite import _short_offload_path, cmd_compact
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.utils.paths import PathLayout


def _agent_manager(tmp_path: Path, db: SqlitePool) -> AgentManager:
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    manager = AgentManager(repos=services.repos, paths=services.paths)
    harness_mgr = MagicMock()
    harness_mgr.get_thread_model.return_value = None
    manager._harness_manager = harness_mgr
    return manager


@pytest.fixture
def ctx(tmp_path: Path) -> SlashCtx:
    db = SqlitePool(tmp_path / "x.db")
    run_migrations(db)
    UserRepo(db).create(username="u", password_hash="h", role="user")
    agent_repo = AgentRepo(db)
    agent_repo.create(agent_id="a1", user_id=1, name="bot")
    registry = ThreadRegistry(session_repo=SessionRepo(db), thread_repo=ThreadRepo(db))
    sk = ThreadRegistry.make_key(agent_id="a1", channel_type="ui", channel_subject_id="1")
    return SlashCtx(
        agent_id="a1",
        user_id=1,
        channel_type="ui",
        session_key=sk,
        thread_registry=registry,
        agent_repo=agent_repo,
        agent_manager=_agent_manager(tmp_path, db),
    )


@pytest.fixture
def dispatcher():
    return build_default_dispatcher()


@pytest.mark.asyncio
async def test_cmd_compact_calls_harness_without_reset(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    tid = ctx.thread_registry.get_bound_thread_id(ctx.session_key)
    assert tid

    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(
            ok=True,
            summarized_count=12,
            preserved_count=4,
            file_path=f"/ws/conversation_history/{tid}.md",
            reason="ok",
        )
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)
    before = len(ctx.thread_registry.list_threads(agent_id=ctx.agent_id, user_id=ctx.user_id))

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)

    harness.acompact_conversation.assert_awaited_once()
    assert harness.acompact_conversation.await_args.args[0] == tid
    assert (
        len(ctx.thread_registry.list_threads(agent_id=ctx.agent_id, user_id=ctx.user_id)) == before
    )
    assert ctx.thread_registry.get_bound_thread_id(ctx.session_key) == tid
    text = "\n".join(sink.lines)
    assert "12" in text
    assert "conversation_history" in text
    assert "/home/" not in text


@pytest.mark.asyncio
async def test_cmd_compact_shows_octop_relative_offload_path(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    tid = ctx.thread_registry.get_bound_thread_id(ctx.session_key)
    assert tid

    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(
            ok=True,
            summarized_count=3,
            preserved_count=4,
            file_path=f"/Users/wally/.octop/workspaces/X/.octop/conversation_history/{tid}.md",
            reason="ok",
        )
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)

    text = "\n".join(sink.lines)
    assert ".octop/conversation_history/" in text
    assert "/Users/wally" not in text
    assert "/home/" not in text


def test_short_offload_path_hides_windows_macos_and_linux_hosts() -> None:
    tid = "thr_win"
    cases = (
        rf"C:\Users\wally\.octop\workspaces\X\.octop\conversation_history\{tid}.md",
        rf"\\?\C:\Users\wally\.octop\workspaces\X\.octop\conversation_history\{tid}.md",
        f"/home/wally/.octop/workspaces/X/.octop/conversation_history/{tid}.md",
        f"/Users/wally/.octop/workspaces/X/.octop/conversation_history/{tid}.md",
        f"C:/Users/wally/.octop/conversation_history/{tid}.md",
    )
    for raw in cases:
        got = _short_offload_path(raw)
        assert got == f".octop/conversation_history/{tid}.md"
        assert "\\" not in got
        assert "C:" not in got
        assert "/Users/" not in got
        assert "/home/" not in got
    assert (
        _short_offload_path(rf"D:\data\conversation_history\{tid}.md")
        == f"conversation_history/{tid}.md"
    )


@pytest.mark.asyncio
async def test_cmd_compact_shows_windows_offload_path(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    tid = ctx.thread_registry.get_bound_thread_id(ctx.session_key)
    assert tid

    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(
            ok=True,
            summarized_count=3,
            preserved_count=4,
            file_path=rf"C:\Users\wally\.octop\workspaces\X\.octop\conversation_history\{tid}.md",
            reason="ok",
        )
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)

    text = "\n".join(sink.lines)
    assert ".octop/conversation_history/" in text
    assert "C:" not in text
    assert "Users\\wally" not in text
    assert "Users/wally" not in text


@pytest.mark.asyncio
async def test_cmd_compact_prefers_display_path_over_host_file_path(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    tid = ctx.thread_registry.get_bound_thread_id(ctx.session_key)
    assert tid

    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(
            ok=True,
            summarized_count=3,
            preserved_count=4,
            file_path=rf"C:\Users\wally\.octop\workspaces\X\.octop\conversation_history\{tid}.md",
            display_path=f".octop/conversation_history/{tid}.md",
            reason="ok",
        )
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)

    text = "\n".join(sink.lines)
    assert f".octop/conversation_history/{tid}.md" in text
    assert "C:" not in text
    assert "/Users/" not in text
    assert "/home/" not in text


@pytest.mark.asyncio
async def test_cmd_compact_uses_composer_model_ref(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    tid = ctx.thread_registry.get_bound_thread_id(ctx.session_key)
    assert tid
    ctx.model_ref = "Tencent Cloud HAI/MiniMax-M2.7"
    # Sticky /model must not beat the composer selection for this turn.
    ctx.agent_manager._harness_manager.get_thread_model.return_value = "DeepSeek/deepseek-chat"
    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(ok=True, summarized_count=3, reason="ok")
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)

    assert harness.acompact_conversation.await_args.kwargs.get("model") == (
        "Tencent Cloud HAI/MiniMax-M2.7"
    )


@pytest.mark.asyncio
async def test_cmd_compact_nothing_to_compact(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(ok=False, reason="nothing_to_compact")
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)
    text = "\n".join(sink.lines)
    assert "无可压缩" in text or "Nothing to compact" in text


@pytest.mark.asyncio
async def test_cmd_compact_unavailable_reason(ctx, dispatcher) -> None:
    await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key,
        agent_id=ctx.agent_id,
        user_id=ctx.user_id,
        channel_type=ctx.channel_type,
    )
    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(ok=False, reason="unavailable", error="graph not ready")
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)

    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)
    text = "\n".join(sink.lines)
    assert "不可用" in text or "unavailable" in text.lower()
    assert "graph not ready" not in text


@pytest.mark.asyncio
async def test_compact_pins_selected_thread_and_reports_saved_tokens(ctx, dispatcher):
    from octop.infra.gateway.slash.catalog import spec_for

    args = {"session_key": ctx.session_key, "agent_id": "a1", "user_id": 1, "channel_type": "ui"}
    bound = await ctx.thread_registry.get_or_create_by_key(**args)
    target = ctx.thread_registry.create_thread(**args)
    ctx.thread_id = target
    harness = MagicMock()
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(ok=True, summarized_count=8, removed_tokens=700)
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)
    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)
    assert harness.acompact_conversation.await_args.args == (target,)
    assert bound != target
    assert sink.actions == [{"action": "context_compacted", "removed_tokens": 700}]
    assert not spec_for("compact").persist_checkpoint
    ctx.user_id = 2
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, BufferSink())
    assert harness.acompact_conversation.await_count == 1


@pytest.mark.asyncio
async def test_compact_reports_live_snapshot_when_delta_exceeds_conversation(ctx, dispatcher):
    from octop_harness.context_usage import ContextUsage

    tid = await ctx.thread_registry.get_or_create_by_key(
        session_key=ctx.session_key, agent_id="a1", user_id=1, channel_type="ui"
    )
    harness = MagicMock()
    harness._context_usage_mw.get_snapshot.side_effect = [
        ContextUsage(max_tokens=1000, used_tokens=850),
        ContextUsage(max_tokens=1000, used_tokens=160),
    ]
    harness.acompact_conversation = AsyncMock(
        return_value=CompactResult(ok=True, removed_tokens=900)
    )
    ctx.agent_manager.get_agent = MagicMock(return_value=harness)
    sink = BufferSink()
    await cmd_compact(dispatcher, SlashCommand("compact", ""), ctx, sink)
    assert sink.actions[0]["before_tokens"] == 850
    assert sink.actions[0]["after_tokens"] == 160
    assert sink.actions[0]["max_tokens"] == 1000
    assert harness.acompact_conversation.await_args.args == (tid,)
