"""Parallel contributions can join at signoff without renewing unrelated evidence."""

from __future__ import annotations

from typing import Any

import pytest
from tests.unit.ai_team.test_sop_runtime_and_checks import db as db

from octop.infra.bot_groups.ai_team_domain import sop_dispatch, sop_runtime, sop_store
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.deliverable_store import create_deliverable_version
from octop.infra.db.pool import SqlitePool


def _start(pool: SqlitePool, nodes: list[dict[str, Any]], edges: list[tuple[str, str]]) -> None:
    template = sop_store.create_sop_template(
        pool,
        1,
        name="联合验收",
        team_id="team",
        publish=True,
        graph={
            "nodes": [*nodes, {"id": "sign", "kind": "human"}],
            "edges": [{"id": f"{a}-{b}", "from": a, "to": b} for a, b in edges],
        },
    )
    sop_runtime.init_task_sop_run(
        pool, group_id="task", caller_user_id=1, sop_id=template["sop_id"]
    )


def _parallel(pool: SqlitePool, experts: str) -> None:
    _start(
        pool,
        [{"id": key, "kind": "agent"} for key in sorted(experts)],
        [(key, "sign") for key in sorted(experts)],
    )


@pytest.mark.parametrize("order", ["ab", "ba", "cab"])
async def test_parallel_experts_can_sign_after_all_outputs_arrive(
    db: SqlitePool, order: str
) -> None:
    _parallel(db, order)
    for version, key in enumerate(order, 1):
        run = await sop_dispatch.execute_sop_node(
            db, 1, "task", key, payload={"content": f"专家 {key} 的报告"}
        )
        if version < len(order):
            assert run["status"] == "running"
            assert not run["signoff_gate"]["allowed"]
            with pytest.raises(AiTeamInputError):
                sop_runtime.signoff_task_sop_run(db, 2, "task")

    assert run["signoff_gate"]["allowed"] and run["active_node_id"] == "sign"
    assert set(run["node_states"]["sign"]["input_node_ids"]) == set(order)
    signed = sop_runtime.signoff_task_sop_run(db, 2, "task")
    assert signed["status"] == "signed_off"
    for version, key in enumerate(order, 1):
        [receipt] = signed["receipts_by_node"][key]
        assert (
            receipt["deliverable_version"]
            == signed["node_states"][key]["deliverable_version"]
            == version
        )
        assert receipt["artifact_content"] == f"专家 {key} 的报告"


async def test_external_revision_after_join_requires_both_experts_to_refresh(
    db: SqlitePool,
) -> None:
    _parallel(db, "ab")
    for key in "ab":
        await sop_dispatch.execute_sop_node(db, 1, "task", key, payload={"content": f"初稿 {key}"})
    first = sop_runtime.signoff_task_sop_run(db, 2, "task")
    create_deliverable_version(db, group_id="task", title="需求变更", content_md="改按新口径统计")
    stale = sop_runtime.get_task_sop_run(db, 2, "task")
    assert stale and set(stale["signoff_gate"]["blocking_node_ids"]) == {"a", "b"}
    assert stale["receipts_by_node"] == first["receipts_by_node"]
    with pytest.raises(AiTeamInputError):
        sop_runtime.signoff_task_sop_run(db, 2, "task")
    partial = await sop_dispatch.rerun_sop_from_node(
        db, 1, "task", "b", payload={"content": "修订稿 b"}
    )
    assert partial["signoff_gate"]["blocking_node_ids"] == ["a"]
    with pytest.raises(AiTeamInputError):
        sop_runtime.signoff_task_sop_run(db, 2, "task")
    await sop_dispatch.rerun_sop_from_node(db, 1, "task", "a", payload={"content": "修订稿 a"})
    signed = sop_runtime.signoff_task_sop_run(db, 2, "task")
    assert signed["status"] == "signed_off" and signed["deliverable_version"] == 5
    for key, versions in (("a", [1, 5]), ("b", [2, 4])):
        assert signed["node_states"][key]["deliverable_version"] == versions[-1]
        assert [r["deliverable_version"] for r in signed["receipts_by_node"][key]] == versions


async def test_external_revision_between_experts_invalidates_earlier_output(db: SqlitePool) -> None:
    _parallel(db, "ab")
    await sop_dispatch.execute_sop_node(db, 1, "task", "a", payload={"content": "先前的结论"})
    create_deliverable_version(db, group_id="task", title="新需求", content_md="改按新口径统计")
    run = await sop_dispatch.execute_sop_node(db, 1, "task", "b", payload={"content": "新结论"})
    assert "a" in run["signoff_gate"]["blocking_node_ids"]
    with pytest.raises(AiTeamInputError):
        sop_runtime.signoff_task_sop_run(db, 2, "task")


async def test_revision_requires_fresh_upstream_check_and_downstream_preview(
    db: SqlitePool,
) -> None:
    _start(
        db,
        [
            {"id": "check", "kind": "check", "check_id": "deliverable_quality"},
            {"id": "edit", "kind": "agent"},
            {"id": "preview", "kind": "preview"},
        ],
        [("check", "edit"), ("edit", "preview"), ("preview", "sign")],
    )
    await sop_dispatch.execute_sop_node(db, 1, "task", "check", payload={"content": "合格初稿"})
    await sop_dispatch.execute_sop_node(db, 1, "task", "edit", payload={"content": "第一版报告"})
    await sop_dispatch.execute_sop_node(db, 1, "task", "preview")
    ready = await sop_dispatch.execute_sop_node(db, 1, "task", "check")
    assert ready["signoff_gate"]["allowed"]

    changed = await sop_dispatch.rerun_sop_from_node(
        db, 1, "task", "edit", payload={"content": "改稿后的报告"}
    )
    assert {"check", "preview"} <= set(changed["signoff_gate"]["blocking_node_ids"])
    with pytest.raises(AiTeamInputError):
        sop_runtime.signoff_task_sop_run(db, 2, "task")
    checked = await sop_dispatch.execute_sop_node(db, 1, "task", "check")
    assert "preview" in checked["signoff_gate"]["blocking_node_ids"]
    ready = await sop_dispatch.execute_sop_node(db, 1, "task", "preview")
    assert ready["signoff_gate"]["allowed"]
    for key in ("check", "preview"):
        latest = ready["receipts_by_node"][key][-1]
        assert latest["deliverable_version"] == changed["deliverable_version"]
        assert latest["artifact_content"] == "改稿后的报告"
    assert sop_runtime.signoff_task_sop_run(db, 2, "task")["status"] == "signed_off"
