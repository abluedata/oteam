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

from .common import (
    AiTeamInputError,
    _insert_group_message,
    _json_object,
    _now,
    _person_name,
    _sha256,
    _task_row,
)
from .events import spawn_execution_timer, task_event_hub
from .isolation import _assert_group_team_access

_EXEC_COUNTDOWN_SECONDS = 8.0
_EXEC_STEP_SECONDS = 1.0
_EXECUTION_TASKS: dict[tuple[int, str], asyncio.Task[Any]] = {}

# This is a content warning only. No wording authorizes an external action.
_HIGH_RISK_ACTION = re.compile(
    r"(?:^|[，。！？；：\n])\s*(?:请|需要|立即|马上|执行|确认|批准后|审批后|直接){0,4}(?:向[^，。；\n]{1,20})?"
    r"(?:(?:付款|转账|扣款|发券|上线|资金划转)(?!流程|说明|规则|状态|凭证|日期|条件|前|后|时)"
    r"|(?:全量|批量|永久)删除|删除生产(?:数据|环境)|(?:发布|发送|同步)到生产环境"
    r"|对外(?:发送|发布|同步|生效)|(?:将[^，。；\n]{1,40})?(?:发送给?|发给|同步至|推送至|发布给)(?:客户|外部))"
)


def build_execution_plan(group: Any, latest_version: Any | None) -> dict[str, Any]:
    if latest_version is None:
        return {"steps": [], "has_high_risk": False}
    goal = _json_object(group["goal"]).get("goal", group["goal"])
    high_risk = any(
        _HIGH_RISK_ACTION.search(str(text or ""))
        for text in (group["name"], goal, latest_version["content_md"])
    )
    return {
        "steps": [
            _step("verify", "核对待验收版本", "比对版本号和正文摘要"),
            _step("record", "保存验收结果", "记录验收人、时间和任务内通知，不执行外部操作"),
        ],
        "has_high_risk": high_risk,
    }


def _step(step_id: str, label: str, note: str) -> dict[str, Any]:
    return {
        "id": step_id,
        "label": label,
        "risk": "low",
        "reversible": True,
        "status": "pending",
        "risk_note": note,
    }


def visible_execution(raw: Any) -> dict[str, Any] | None:
    execution = _json_object(raw)
    if not execution:
        return None
    # Old simulated steps never had receipts. Do not display them as completed.
    for step in execution.get("steps", []):
        if step.get("id") == "external":
            step.update(
                status="cancelled", label="未执行外部操作", risk_note="旧版模拟步骤，无业务回执"
            )
    return execution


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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        if caller_user_id is not None:
            _assert_group_team_access(db, caller_user_id, group)
            if group["conflict_json"]:
                raise AiTeamInputError("请先解决任务中的意见冲突")
        if group["pipeline_stage"] in ("exec_countdown", "executing_actions", "exec_stopped"):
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
        if lease is not None:
            conn.execute(
                "INSERT INTO deliverable_handoffs(group_id,request_id,version) VALUES(?,?,?)",
                (group_id, lease[0], version),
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


def _assert_approver(group: Any, user_id: int) -> None:
    if int(group["approver_user_id"] or group["user_id"]) != user_id:
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务验收人可以执行此操作")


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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        _assert_approver(group, caller_user_id)
        _assert_group_team_access(db, caller_user_id, group)
        if int(group["current_version"]) != version or version < 1:
            raise AiTeamInputError(f"必须验收最新交付物版本 v{group['current_version']}")
        if group["pipeline_stage"] != "awaiting_human" or group["archived_at"] is not None:
            raise AiTeamInputError("当前任务未处于待验收状态")
        if group["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")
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
            raise AiTeamInputError(f"请等待以下成员确认或回复：{names}")
        latest = conn.execute(
            "SELECT * FROM deliverable_versions WHERE group_id = ? AND version = ?",
            (group_id, version),
        ).fetchone()
        if latest is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        plan = build_execution_plan(group, latest)
        if plan["has_high_risk"] and not confirmed_high_risk:
            raise AiTeamInputError("交付物涉及高风险内容，请先确认本次只保存验收结果")
        seconds = math.ceil(_EXEC_COUNTDOWN_SECONDS)
        execution = {
            **plan,
            "version": version,
            "content_hash": str(latest["content_hash"]),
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
        _execution_message(
            conn, group_id, f"v{version} 已提交验收，{seconds} 秒后核对并保存验收结果。"
        )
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
        version = int(group["current_version"])
        latest = conn.execute(
            "SELECT content_md, content_hash, human_status FROM deliverable_versions "
            "WHERE group_id = ? AND version = ?",
            (group_id, version),
        ).fetchone()
        valid = (
            [step["id"] for step in steps] == ["verify", "record"]
            and execution.get("version") == version
            and latest is not None
            and latest["human_status"] == "pending"
            and execution.get("content_hash")
            == latest["content_hash"]
            == _sha256(latest["content_md"])
        )
        updated: dict[str, Any] | None = execution
        if not valid or (idx == 1 and not execution.get("verified_at")):
            stage = "awaiting_human"
            updated = None
            _execution_message(conn, group_id, "验收版本或步骤已变更，请重新核对后验收。")
        elif idx == 1:
            stage = "approved"
            conn.execute(
                "UPDATE deliverable_versions SET human_status = 'approved', human_reviewer_id = ?, "
                "reviewed_at = ? WHERE group_id = ? AND version = ?",
                (execution["approved_by_user_id"], _now(), group_id, version),
            )
            _execution_message(conn, group_id, f"v{version} 验收结果已保存，未执行外部操作。")
            steps[1]["status"] = "done"
        else:
            stage = "executing_actions"
            if idx == 0:
                execution["verified_at"] = _now()
                steps[0]["status"] = "done"
            execution["current_step_idx"] = idx + 1
            steps[idx + 1]["status"] = "running"
        _store_execution(conn, group_id, stage, updated)
    _publish_execution(group_id, stage, updated)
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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        if action != "stop":
            _assert_approver(group, caller_user_id)
        execution = visible_execution(group["execution_json"])
        if group["pipeline_stage"] != expected or not execution:
            raise AiTeamInputError("当前执行状态不支持此操作")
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
