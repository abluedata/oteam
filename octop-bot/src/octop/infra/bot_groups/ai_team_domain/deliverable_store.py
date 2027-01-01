"""Store deliverable versions shared by ordinary task runs and SOP nodes."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import AiTeamInputError, _insert_group_message, _now, _sha256, _task_row
from .events import task_event_hub
from .isolation import _assert_group_team_access
from .pipeline_guards import EXEC_STAGES, apply_pipeline_stage
from .sop_models import refresh_sop_states, sop_progress, sop_signoff_node

if TYPE_CHECKING:
    from .sop_runtime import SopExecution


def _reopen_signed_sop(conn: Any, group_id: str, ts: int) -> None:
    """Allow stale checks to be rerun when a new version supersedes a signed one."""
    row = conn.execute(
        "SELECT graph_json, node_states_json FROM task_sop_runs "
        "WHERE group_id = ? AND status = 'signed_off'",
        (group_id,),
    ).fetchone()
    if row is None:
        return
    graph, states = json.loads(row["graph_json"]), json.loads(row["node_states_json"])
    refresh_sop_states(graph, states, reset=sop_signoff_node(graph, states))
    status, active = sop_progress(graph, states)
    conn.execute(
        "UPDATE task_sop_runs SET status = ?, active_node_id = ?, node_states_json = ?, "
        "updated_at = ? WHERE group_id = ?",
        (status, active, json.dumps(states), ts, group_id),
    )


def create_deliverable_version(
    db: DatabasePool,
    *,
    group_id: str,
    title: str,
    content_md: str,
    author_agent_id: str = "ai-executor",
    checker_agent_id: str = "ai-checker",
    checker_verdict: str = "passed",
    checker_summary: str = "",
    author_label: str = "执行 AI",
    check_fixed: str = "",
    check_attention: str = "",
    citations: list[dict[str, Any]] | None = None,
    experiences: list[dict[str, Any]] | None = None,
    page_summary: str = "",
    input_doc_name: str = "任务输入资料.md",
    caller_user_id: int | None = None,
    lease: tuple[str, str] | None = None,
    sop_request_id: str | None = None,
    reviewer_id: int | None = None,
    reviewer_comment: str = "",
) -> dict[str, Any]:
    ts = _now()
    content_hash = _sha256(content_md)
    stored_verdict = "passed" if checker_verdict == "self_fixed" else checker_verdict
    next_stage = "awaiting_human" if stored_verdict == "passed" else "checking"
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        if caller_user_id is not None:
            _assert_group_team_access(db, caller_user_id, group)
            if group["conflict_json"]:
                raise AiTeamInputError("请先解决任务中的意见冲突")
        if group["pipeline_stage"] in EXEC_STAGES:
            raise AiTeamInputError("请先结束当前执行流程")
        active = conn.execute(
            "SELECT request_id, lease_token FROM bot_group_turns "
            "WHERE group_id = ? AND finished = 0 AND lease_until > ?",
            (group_id, ts),
        ).fetchone()
        if lease is not None:
            if active is None or (active["request_id"], active["lease_token"]) != lease:
                raise AiTeamInputError("当前流水线已失去执行权限")
        elif active is not None:
            raise OctopError(ErrorCode.THREAD_TURN_ACTIVE, "请等待任务流水线执行结束")
        previous = int(group["current_version"])
        version = previous + 1
        conn.execute(
            "UPDATE deliverable_versions SET human_status = 'superseded' "
            "WHERE group_id = ? AND human_status = 'approved'",
            (group_id,),
        )
        if reviewer_id is not None:
            conn.execute(
                "UPDATE deliverable_versions SET human_status = 'rejected', human_reviewer_id = ?, "
                "human_comment = ?, reviewed_at = ? WHERE group_id = ? AND version = ? "
                "AND human_status = 'pending'",
                (reviewer_id, reviewer_comment, ts, group_id, previous),
            )
        conn.execute(
            """
            INSERT INTO deliverable_versions(
                group_id, version, title, content_md, content_hash, page_summary, input_doc_name,
                author_agent_id, author_label, checker_agent_id, checker_verdict, checker_summary,
                check_fixed, check_attention, citations_json, experiences_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                group_id,
                version,
                title,
                content_md,
                content_hash,
                page_summary,
                input_doc_name,
                author_agent_id,
                author_label,
                checker_agent_id,
                stored_verdict,
                checker_summary,
                check_fixed,
                check_attention,
                json.dumps(citations or [], ensure_ascii=False),
                json.dumps(experiences or [], ensure_ascii=False),
                ts,
            ),
        )
        if request_id := sop_request_id or (lease and lease[0]):
            conn.execute(
                "INSERT INTO deliverable_handoffs(group_id,request_id,version) VALUES(?,?,?)",
                (group_id, request_id, version),
            )
        conn.execute(
            "UPDATE bot_groups SET current_version = ?, revision_count = revision_count + ?, "
            "pipeline_stage = ?, error_message = '', execution_json = NULL WHERE group_id = ?",
            (version, int(previous > 0), next_stage, group_id),
        )
        _reopen_signed_sop(conn, group_id, ts)
    if not sop_request_id:
        task_event_hub.publish(
            group_id, "deliverable_created", {"version": version, "pipeline_stage": next_stage}
        )
        task_event_hub.publish(group_id, "stage_changed", {"pipeline_stage": next_stage})
    return {
        "group_id": group_id,
        "version": version,
        "title": title,
        "content_hash": content_hash,
        "human_status": "pending",
        "pipeline_stage": next_stage,
        "experiences_snapshot": experiences or [],
    }


def save_sop_delivery(
    db: DatabasePool, conn: Any, run: SopExecution, status: str, now: int
) -> None:

    group = run.group
    version = run.task["current_version"]
    running = any(s["status"] == "running" for s in run.flow.states.values())
    for index, (node, state, output) in enumerate(run.generated, 1):
        # Each turn can hand off just one version. A later recheck can produce another.
        request_id = (
            run.lease[0]
            if run.lease and not running and index == len(run.generated)
            else f"turn-{new_ulid().lower()}"
        )
        _insert_group_message(
            conn,
            group,
            role="assistant",
            agent_id=node["name"],
            slot="sop:" + node["id"] + ":executor",
            text=output,
            request_id=request_id,
        )
        create_deliverable_version(
            db,
            group_id=group,
            title=run.task["name"],
            content_md=output,
            author_agent_id=state["agent_id"],
            author_label=state["role"] or node["name"],
            checker_agent_id="",
            checker_verdict="pending",
            lease=run.lease,
            sop_request_id=request_id,
        )
    if run.task["pipeline_stage"] in EXEC_STAGES:
        return
    if status == "signed_off":
        conn.execute(
            "UPDATE deliverable_versions SET human_status='approved',human_reviewer_id=?,reviewed_at=? WHERE group_id=? AND version=?",
            (run.user, now, group, version),
        )
        stage = "approved"
    else:
        stage = "executing" if running else "awaiting_human"
    apply_pipeline_stage(conn, group, stage)
