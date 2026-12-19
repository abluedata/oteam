"""Standalone unit tests for team speaker stamping and model override routing."""

from __future__ import annotations

from unittest.mock import MagicMock

from octop.infra.gateway.process.processor import GlobalProcessor


def test_resolve_harness_model_drops_unusable_dashboard_override() -> None:
    """Stale composer/expert refs must not bypass catalog usability checks."""
    processor = GlobalProcessor(
        agent_manager=MagicMock(),
        thread_registry=MagicMock(),
        audit_repo=MagicMock(),
        agent_repo=MagicMock(),
        user_repo=MagicMock(),
        connector_repo=MagicMock(),
        dispatcher=MagicMock(),
        usage_repo=MagicMock(),
        gateway=MagicMock(),
    )
    processor._agent_manager.get_thread_model.return_value = None
    processor._agent_repo.get.return_value = MagicMock(default_model="p/deleted")
    processor._agent_manager.get_config.return_value = {}
    processor._agent_manager.providers.is_model_ref_usable.return_value = False
    processor._agent_manager.providers.resolve_explicit_default_model.return_value = None

    assert (
        processor._resolve_harness_model(
            "a1",
            "t1",
            {"model": "p/deleted"},
            needs_multimodal=False,
        )
        is None
    )
    processor._agent_manager.providers.resolve_model_for_multimodal_turn.assert_not_called()


def test_composer_model_precedes_sticky_and_legacy_slash_model() -> None:
    assert (
        GlobalProcessor._model_ref_from_meta(
            "p/slash",
            {"model": "p/composer"},
            "p/sticky",
        )
        == "p/composer"
    )
    assert GlobalProcessor._model_ref_from_meta("p/slash", None, "p/sticky") == "p/sticky"


def test_stamp_stream_speaker_sets_agent_alias() -> None:
    from octop.infra.agents.teams.team_manager import (
        stamp_stream_speaker as _stamp_stream_speaker,
    )
    from octop.infra.agents.teams.team_manager import (
        stamp_team_host_chunk as _maybe_stamp_team_host,
    )

    token = _stamp_stream_speaker({"type": "token", "content": "hi"}, "host")
    assert token == {
        "type": "token",
        "content": "hi",
        "agent_id": "host",
        "agent": "host",
    }
    host_done = _stamp_stream_speaker({"type": "done"}, "host")
    assert host_done == {"type": "done"}
    member_done = _stamp_stream_speaker({"type": "done"}, "child", include_done=True)
    assert member_done["agent"] == "child"
    assert member_done["agent_id"] == "child"
    usage = _stamp_stream_speaker({"type": "usage", "usage": {}}, "host")
    assert "agent_id" not in usage
    solo = _maybe_stamp_team_host({"type": "token", "content": "hi"}, "host", False)
    assert solo == {"type": "token", "content": "hi"}
    team = _maybe_stamp_team_host({"type": "token", "content": "hi"}, "host", True)
    assert team["agent"] == "host"
    team_done = _maybe_stamp_team_host({"type": "done"}, "host", True)
    assert team_done["agent_id"] == "host"
    assert team_done["agent"] == "host"
    member = _maybe_stamp_team_host(
        {"type": "token", "content": "hi", "agent_id": "doctor", "agent": "doctor"},
        "host",
        True,
    )
    assert member["agent_id"] == "doctor"
    assert member["agent"] == "doctor"


def test_is_async_room_invoke_includes_ask_agent_with_thread() -> None:
    from octop.infra.agents.teams.team_manager import _is_async_room_invoke

    assert _is_async_room_invoke(source="ask_agent", job_id=None, source_thread_id="thr_1") is True
    assert _is_async_room_invoke(source="inbox", job_id=None, source_thread_id="thr_1") is True
    assert _is_async_room_invoke(source="ask_agent", job_id=None, source_thread_id="") is False
