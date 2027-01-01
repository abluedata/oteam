"""Automatic rechecks preserve each submitted revision and its evidence."""

from __future__ import annotations

import asyncio
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest
from tests.unit.ai_team.test_sop_expert import db as db

from octop.infra.bot_groups.ai_team_domain import (
    events,
    pipeline,
    sop_dispatch,
    sop_runtime,
    sop_store,
)
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from octop.infra.db.pool import SqlitePool


def _start(db: SqlitePool, experts: list[str], check_id: str, params: dict[str, Any]) -> None:
    template = sop_store.create_sop_template(
        db,
        1,
        name="修复后复验",
        team_id="team",
        publish=True,
        graph={
            "nodes": [
                *[{"id": key, "kind": "agent"} for key in experts],
                {"id": "test", "kind": "check", "check_id": check_id, "check_params": params},
            ],
            "edges": [
                *[
                    {"id": f"e{i}", "from": key, "to": target}
                    for i, (key, target) in enumerate(pairwise([*experts, "test"]))
                ],
                {"id": "back", "from": "test", "to": "author", "type": "rework"},
            ],
        },
    )
    sop_runtime.init_task_sop_run(
        db, caller_user_id=1, group_id="shared", sop_id=template["sop_id"]
    )


async def _failed_pytest(db: SqlitePool) -> dict[str, Any]:
    _start(db, ["author"], "pytest_subset_gate", {"paths": ["test_subset.py"]})
    draft = await sop_dispatch.execute_sop_node(
        db, 1, "shared", "author", payload={"content": "原始稿"}
    )
    await sop_dispatch.dispatch_sop_async(db, 1, draft, runtime=None, caller_user=None)
    await events.drain_background_tasks()
    failed = sop_store.get_task_sop_run(db, 1, "shared")
    assert failed and failed["node_states"]["test"]["status"] == "failed"
    assert "工作区" in failed["receipts_by_node"]["test"][0]["summary"]
    return failed


async def test_missing_pytest_workspace_on_recheck_keeps_saved_fix_and_fails_check(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    failed = await _failed_pytest(db)
    first = failed["receipts_by_node"]["test"][0]
    directory = sop_runtime.task_check_directory
    observed: list[tuple[int, str, str, bool]] = []

    def observe_recheck(task: dict[str, Any]) -> Path:
        saved = sop_store.get_task_sop_run(db, 1, "shared")
        assert saved
        observed.append(
            (
                saved["deliverable_version"],
                saved["node_states"]["author"]["status"],
                saved["receipts_by_node"]["author"][-1]["artifact_content"],
                events.has_active_task_lease(db, "shared"),
            )
        )
        return directory(task)

    monkeypatch.setattr(sop_runtime, "task_check_directory", observe_recheck)
    result = await sop_dispatch.trigger_sop_rework(
        db, 1, "shared", "test", fix_payload={"content": "修复稿"}
    )
    assert observed == [(2, "done", "修复稿", True)]
    assert not events.has_active_task_lease(db, "shared")
    saved = sop_store.get_task_sop_run(db, 1, "shared")
    assert saved and saved == result
    with db.connect() as conn:
        versions = conn.execute(
            "SELECT version, content_md FROM deliverable_versions WHERE group_id='shared' ORDER BY version"
        ).fetchall()
    assert [(r["version"], r["content_md"]) for r in versions] == [(1, "原始稿"), (2, "修复稿")]
    assert saved["rework_counts"] == {"back": 1}
    assert saved["status"] == "blocked" and saved["active_node_id"] == "test"
    assert saved["node_states"]["author"]["status"] == "done"
    assert saved["node_states"]["test"]["status"] == "failed"
    assert [r["passed"] for r in saved["receipts_by_node"]["author"]] == [True, True]
    original, recheck = saved["receipts_by_node"]["test"]
    assert original == first
    assert not recheck["passed"] and recheck["summary"] == first["summary"]
    assert recheck["attempt"] == recheck["deliverable_version"] == 2
    assert saved["node_states"]["test"]["last_receipt_id"] == recheck["receipt_id"]
    assert "interrupted" not in [t["action"] for t in saved["transitions"]]


async def test_cancelled_recheck_interrupts_only_the_active_check(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    failed = await _failed_pytest(db)

    def cancel_on_check(task: dict[str, Any]) -> Path:
        raise asyncio.CancelledError

    monkeypatch.setattr(sop_runtime, "task_check_directory", cancel_on_check)
    with pytest.raises(asyncio.CancelledError):
        await sop_dispatch.trigger_sop_rework(
            db, 1, "shared", "test", fix_payload={"content": "修复稿"}
        )
    assert not events.has_active_task_lease(db, "shared")
    saved = sop_store.get_task_sop_run(db, 1, "shared")
    assert saved and saved["status"] == "blocked" and saved["active_node_id"] == "test"
    assert saved["deliverable_version"] == 2
    assert saved["node_states"]["author"]["status"] == "done"
    assert saved["receipts_by_node"]["author"][-1]["artifact_content"] == "修复稿"
    assert saved["node_states"]["test"]["status"] == "failed"
    original, interrupted = saved["receipts_by_node"]["test"]
    assert original == failed["receipts_by_node"]["test"][0]
    assert not interrupted["passed"] and interrupted["attempt"] == 2
    assert interrupted["deliverable_version"] == 2
    event = saved["transitions"][-1]
    assert event["action"] == "interrupted" and event["from_node_id"] == "test"
    assert event["receipt_id"] == interrupted["receipt_id"]


async def test_recheck_through_another_expert_keeps_distinct_version_handoffs(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    _start(db, ["author", "edit"], "deliverable_quality", {"required_keywords": ["已复核"]})
    for key, content in [("author", "初稿"), ("edit", "初次编辑")]:
        await sop_dispatch.execute_sop_node(db, 1, "shared", key, payload={"content": content})
    failed = await sop_dispatch.execute_sop_node(db, 1, "shared", "test")
    assert failed["status"] == "blocked"

    async def edit(*args: Any, **kwargs: Any) -> LLMCallResult:
        return LLMCallResult("修订后已复核", True, "live")

    monkeypatch.setattr(pipeline, "call_llm_chat_async", edit)
    result = await sop_dispatch.trigger_sop_rework(
        db, 1, "shared", "test", fix_payload={"content": "作者修订"}
    )
    assert not events.has_active_task_lease(db, "shared")
    assert result["signoff_gate"]["allowed"] and result["deliverable_version"] == 4
    with db.connect() as conn:
        versions = conn.execute(
            """SELECT version, content_md FROM deliverable_versions
               JOIN deliverable_handoffs USING (group_id, version)
               WHERE group_id='shared' ORDER BY version"""
        ).fetchall()
    assert [r["content_md"] for r in versions] == ["初稿", "初次编辑", "作者修订", "修订后已复核"]
    for key, version in [("author", 3), ("edit", 4), ("test", 4)]:
        first, second = result["receipts_by_node"][key]
        assert first == failed["receipts_by_node"][key][0]
        assert second["attempt"] == 2 and second["passed"]
        assert second["deliverable_version"] == version
        assert second["artifact_content"] == versions[version - 1]["content_md"]
