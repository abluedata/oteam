"""Versioned deliverables and guarded post-approval execution."""

from __future__ import annotations

import asyncio
import json
import math
import re
import secrets
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .common import _insert_group_message, _json_object, _now, _sha256, _task_row
from .events import spawn_execution_timer, task_event_hub
from .isolation import _assert_group_team_access

_EXEC_COUNTDOWN_SECONDS = 8.0
_EXEC_STEP_SECONDS = 1.0
_EXECUTION_TASKS: dict[tuple[int, str], asyncio.Task[Any]] = {}

_HIGH_RISK_ACTION = re.compile(
    r"高风险|不可撤回|不可逆|对外(?:发送|发布|同步|生效)|(?:发送|发给|同步至|推送至|发布给)(?:客户|外部)|"
    r"(?:全量|批量|永久)删除|生产(?:环境|数据)|资金划转|付款|转账|扣款|发券|上线"
)


def build_execution_plan(group: Any, latest_version: Any | None) -> dict[str, Any]:
    if latest_version is None:
        return {"steps": [], "has_high_risk": False}
    source = "\n".join(
        str(value or "")
        for value in (
            group["name"],
            group["goal"],
            latest_version["content_md"],
        )
    )
    high_risk = _HIGH_RISK_ACTION.search(source)
    steps = [
        _step("lock", "锁定已验收交付物", "low", True, "可恢复为待验收状态"),
        _step("archive", "归档任务执行记录", "low", True, "可撤回本次归档记录"),
    ]
    if high_risk:
        steps.append(
            _step(
                "external",
                "执行高风险动作",
                "high",
                False,
                f"涉及「{high_risk[0]}」，执行后不可自动撤回",
            )
        )
    steps.append(_step("notify", "记录团队交付结果", "medium", True, "仅限团队内部"))
    return {"steps": steps, "has_high_risk": bool(high_risk)}


def _step(step_id: str, label: str, risk: str, reversible: bool, note: str) -> dict[str, Any]:
    return {
        "id": step_id,
        "label": label,
        "risk": risk,
        "reversible": reversible,
        "status": "pending",
        "risk_note": note,
    }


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
    reviewer_id: int | None = None,
    reviewer_comment: str = "",
) -> dict[str, Any]:
    ts = _now()
    content_hash = _sha256(content_md)
    stored_verdict = "passed" if checker_verdict == "self_fixed" else checker_verdict
    next_stage = "awaiting_human" if stored_verdict == "passed" else "checking"
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        if caller_user_id is not None:
            _assert_group_team_access(db, caller_user_id, group)
            if group["conflict_json"]:
                raise ValueError("请先解决任务中的意见冲突")
        if group["pipeline_stage"] in ("exec_countdown", "executing_actions", "exec_stopped"):
            raise ValueError("请先结束当前执行流程")
        active = conn.execute(
            "SELECT request_id, lease_token FROM bot_group_turns "
            "WHERE group_id = ? AND finished = 0 AND lease_until > ?",
            (group_id, ts),
        ).fetchone()
        if lease is not None:
            if active is None or (active["request_id"], active["lease_token"]) != lease:
                raise ValueError("当前流水线已失去执行权限")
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
        conn.execute(
            "UPDATE bot_groups SET current_version = ?, revision_count = revision_count + ?, "
            "pipeline_stage = ?, error_message = '', execution_json = NULL WHERE group_id = ?",
            (version, int(previous > 0), next_stage, group_id),
        )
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


async def reject_deliverable_version_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    version: int,
    comment: str,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    from .pipeline import _submit_task_feedback

    return await _submit_task_feedback(
        db,
        caller_user_id=caller_user_id,
        group_id=group_id,
        comment=comment,
        version=version,
        runtime=runtime,
        caller_user=caller_user,
    )


def _assert_approver(group: Any, user_id: int) -> None:
    if int(group["approver_user_id"] or group["user_id"]) != user_id:
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务验收人可以执行此操作")


def _person_name(conn: Any, user_id: int) -> str:
    user = conn.execute(
        "SELECT display_name, username FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    return str(user["display_name"] or user["username"]) if user else f"成员-{user_id}"


def _store_execution(
    conn: Any, group_id: str, stage: str, execution: dict[str, Any] | None
) -> None:
    conn.execute(
        "UPDATE bot_groups SET pipeline_stage = ?, execution_json = ? WHERE group_id = ?",
        (
            stage,
            json.dumps(execution, ensure_ascii=False) if execution is not None else None,
            group_id,
        ),
    )


def _publish_execution(group_id: str, stage: str, execution: dict[str, Any] | None) -> None:
    payload = {"pipeline_stage": stage, "execution": execution}
    task_event_hub.publish(group_id, "execution_updated", payload)
    task_event_hub.publish(group_id, "stage_changed", payload)


def _execution_message(conn: Any, group_id: str, text: str) -> None:
    _insert_group_message(
        conn, group_id, role="system", agent_id="ai-executor", slot="system:execution", text=text
    )


async def approve_deliverable_version_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    version: int,
    confirmed_high_risk: bool = False,
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_approver(group, caller_user_id)
        _assert_group_team_access(db, caller_user_id, group)
        if int(group["current_version"]) != version or version < 1:
            raise ValueError(f"必须验收最新交付物版本 v{group['current_version']}")
        if group["pipeline_stage"] != "awaiting_human" or group["archived_at"] is not None:
            raise ValueError("当前任务未处于待验收状态")
        if group["conflict_json"]:
            raise ValueError("请先解决任务中的意见冲突")
        blocked = conn.execute(
            """
            SELECT user_id FROM task_collaborators WHERE group_id = ? AND status <> 'confirmed'
            UNION SELECT target_user_id FROM task_human_requests WHERE group_id = ? AND status = 'pending'
            ORDER BY user_id
            """,
            (group_id, group_id),
        ).fetchall()
        if blocked:
            names = "、".join(_person_name(conn, int(row["user_id"])) for row in blocked)
            raise ValueError(f"请等待以下成员确认或回复：{names}")
        latest = conn.execute(
            "SELECT * FROM deliverable_versions WHERE group_id = ? AND version = ?",
            (group_id, version),
        ).fetchone()
        if latest is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        plan = build_execution_plan(group, latest)
        if plan["has_high_risk"] and not confirmed_high_risk:
            raise ValueError("包含高风险不可撤回动作，请先勾选确认影响范围")
        seconds = math.ceil(_EXEC_COUNTDOWN_SECONDS)
        execution = {
            **plan,
            "approved_by_user_id": caller_user_id,
            "approved_by_name": _person_name(conn, caller_user_id),
            "countdown_seconds": seconds,
            "countdown_until": _now() + seconds,
            "countdown_left": seconds,
            "current_step_idx": -1,
            "run_token": secrets.randbits(52),
            "stopped_by_user_id": None,
            "stopped_by_name": None,
            "rolled_back": False,
        }
        _store_execution(conn, group_id, "exec_countdown", execution)
        _execution_message(conn, group_id, f"v{version} 已通过验收，{seconds} 秒后开始执行。")
    _publish_execution(group_id, "exec_countdown", execution)
    _schedule_execution(db, group_id, int(execution["run_token"]), countdown=True)
    return {
        "group_id": group_id,
        "version": version,
        "human_status": "pending",
        "content_hash": str(latest["content_hash"]),
        "pipeline_stage": "exec_countdown",
        "execution": execution,
    }


def _cancel_execution_timer(db: DatabasePool, group_id: str) -> None:
    task = _EXECUTION_TASKS.pop((id(db), group_id), None)
    if task is not None:
        task.cancel()


def _schedule_execution(db: DatabasePool, group_id: str, token: int, *, countdown: bool) -> None:
    key = (id(db), group_id)
    _cancel_execution_timer(db, group_id)
    task = spawn_execution_timer(_run_execution(db, group_id, token, countdown=countdown))
    _EXECUTION_TASKS[key] = task

    def finished(done: asyncio.Task[Any]) -> None:
        if _EXECUTION_TASKS.get(key) is done:
            _EXECUTION_TASKS.pop(key)

    task.add_done_callback(finished)


def _advance_execution(
    db: DatabasePool,
    group_id: str,
    token: int,
    expected_stage: str,
) -> str | None:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        execution = _json_object(group["execution_json"])
        if group["pipeline_stage"] != expected_stage or execution.get("run_token") != token:
            return None
        execution["countdown_left"] = 0
        steps = execution["steps"]
        idx = int(execution["current_step_idx"])
        if idx >= 0:
            steps[idx]["status"] = "done"
        idx += 1
        stage = "executing_actions"
        if idx >= len(steps):
            stage = "approved"
            conn.execute(
                "UPDATE deliverable_versions SET human_status = 'approved', human_reviewer_id = ?, "
                "reviewed_at = ? WHERE group_id = ? AND version = ?",
                (execution["approved_by_user_id"], _now(), group_id, group["current_version"]),
            )
            _execution_message(conn, group_id, "执行步骤已全部完成，交付物已锁定。")
        else:
            execution["current_step_idx"] = idx
            steps[idx]["status"] = "running"
        _store_execution(conn, group_id, stage, execution)
    _publish_execution(group_id, stage, execution)
    return stage


async def _run_execution(db: DatabasePool, group_id: str, token: int, *, countdown: bool) -> None:
    if countdown:
        await asyncio.sleep(_EXEC_COUNTDOWN_SECONDS)
        stage = _advance_execution(db, group_id, token, "exec_countdown")
    else:
        stage = "executing_actions"
    while stage == "executing_actions":
        await asyncio.sleep(_EXEC_STEP_SECONDS)
        stage = _advance_execution(db, group_id, token, stage)


async def change_task_execution(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    action: str,
) -> dict[str, Any]:
    transitions = {
        "start-now": ("exec_countdown", "executing_actions", "已跳过倒计时，开始执行。"),
        "cancel": ("exec_countdown", "awaiting_human", "已撤销执行，任务恢复为待验收。"),
        "stop": ("executing_actions", "exec_stopped", "已停止执行，剩余步骤已取消。"),
        "rollback": ("exec_stopped", "awaiting_human", "已回退可撤回步骤，任务恢复为待验收。"),
    }
    expected, stage, message = transitions[action]
    counts: dict[str, int] = {}
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        if action != "stop":
            _assert_approver(group, caller_user_id)
        execution = _json_object(group["execution_json"])
        if group["pipeline_stage"] != expected or not execution:
            raise ValueError("当前执行状态不支持此操作")
        execution["run_token"] += 1
        execution["countdown_left"] = 0
        updated: dict[str, Any] | None = execution
        if action == "start-now":
            execution["current_step_idx"] = 0
            execution["steps"][0]["status"] = "running"
        elif action == "cancel":
            updated = None
        elif action == "stop":
            execution["stopped_by_user_id"] = caller_user_id
            execution["stopped_by_name"] = _person_name(conn, caller_user_id)
            for step in execution["steps"]:
                if step["status"] in ("pending", "running"):
                    step["status"] = "cancelled"
        elif action == "rollback":
            counts = {"reverted_count": 0, "irreversible_count": 0}
            for step in execution["steps"]:
                if step["status"] == "done":
                    if step["reversible"]:
                        step["status"] = "reverted"
                        counts["reverted_count"] += 1
                    else:
                        counts["irreversible_count"] += 1
            execution["rolled_back"] = True
        _store_execution(conn, group_id, stage, updated)
        _execution_message(conn, group_id, message)
    _cancel_execution_timer(db, group_id)
    _publish_execution(group_id, stage, updated)
    if action == "start-now":
        _schedule_execution(db, group_id, int(execution["run_token"]), countdown=False)
    return {"group_id": group_id, "pipeline_stage": stage, "execution": updated, **counts}
