"""Revoke SOP evidence in the same transaction that changes a task's code binding."""

from __future__ import annotations

import json
from typing import Any

from octop.infra.utils.ulid import new_ulid

from .common import AiTeamInputError, _now, batch_person_names
from .sop_models import SopFlow, sop_progress


def _has_checks(graph: dict[str, Any], node: dict[str, Any]) -> bool:
    if node["kind"] == "sub":
        child = graph["subflows"][node["id"]]["graph"]
        return any(_has_checks(child, n) for n in child["nodes"])
    return node["kind"] in ("check", "preview")


def invalidate_sop_code_receipts(conn: Any, group_id: str, user_id: int) -> bool:
    """The caller holds the task row lock. Keep receipts for audit, reset their routes."""
    row = conn.execute("SELECT * FROM task_sop_runs WHERE group_id = ?", (group_id,)).fetchone()
    if row is None:
        return False
    if row["status"] == "signed_off":
        raise AiTeamInputError("已完成任务不可再修改关联代码项目")
    flow = SopFlow(json.loads(row["graph_json"]), json.loads(row["node_states_json"]))
    if any(state["status"] == "running" for state in flow.states.values()):
        raise AiTeamInputError("请先结束当前执行流程后再调整代码项目")
    revoked = False
    for key, node in flow.nodes.items():
        state = flow.states[key]
        if (
            state["status"] in ("done", "failed", "overridden") or state.get("sub_decisions")
        ) and _has_checks(flow.graph, node):
            flow.reset(key)
            revoked = True
    now = _now()
    if revoked:
        status, active = sop_progress(flow.graph, flow.states)
        # Changing a binding doesn't dispatch a worker. The waiting check needs a manual restart.
        if status == "running":
            status = "blocked"
        conn.execute(
            """UPDATE task_sop_runs SET node_states_json=?, status=?, active_node_id=?, updated_at=?
               WHERE run_id=?""",
            (json.dumps(flow.states), status, active, now, row["run_id"]),
        )
    # Even a first check can be computing outside the transaction on the old workspace.
    conn.execute(
        """INSERT INTO sop_transitions
           (transition_id, run_id, group_id, action, actor_user_id, actor_name, reason, created_at)
           VALUES (?, ?, ?, 'code_context_updated', ?, ?, ?, ?)""",
        (
            new_ulid(),
            row["run_id"],
            group_id,
            user_id,
            batch_person_names(conn, {user_id})[user_id],
            "代码项目关联已变更，原检查和预览需重新执行" if revoked else "代码项目关联已变更",
            now,
        ),
    )
    return True


def detach_deleted_code_source(conn: Any, source_id: str, user_id: int) -> None:
    rows = conn.execute(
        """UPDATE bot_groups SET code_source_id = NULL WHERE code_source_id = ?
           AND NOT EXISTS (SELECT 1 FROM task_sop_runs r WHERE r.group_id = bot_groups.group_id
                           AND (r.status = 'signed_off' OR bot_groups.archived_at IS NOT NULL))
           RETURNING group_id""",
        (source_id,),
    ).fetchall()
    for row in rows:
        if invalidate_sop_code_receipts(conn, row["group_id"], user_id):
            conn.execute(
                """UPDATE bot_groups SET code_branch='', code_subdirectory='', code_context_json=NULL
                   WHERE group_id=?""",
                (row["group_id"],),
            )
