"""Shared collaboration and content gates for task approval."""

from __future__ import annotations

import re
from typing import Any

from octop.infra.errors import ErrorCode, OctopError

from .common import AiTeamInputError, _json_object, _person_name
from .task_projection import batch_collaborator_rows

# This is a content warning only. No wording authorizes an external action.
_HIGH_RISK_ACTION = re.compile(
    r"(?:^|[，。！？；：\n])\s*(?:请|需要|立即|马上|执行|确认|批准后|审批后|直接){0,4}(?:向[^，。；\n]{1,20})?"
    r"(?:(?:付款|转账|扣款|发券|上线|资金划转)(?!流程|说明|规则|状态|凭证|日期|条件|前|后|时)"
    r"|(?:全量|批量|永久)删除|删除生产(?:数据|环境)|(?:发布|发送|同步)到生产环境"
    r"|对外(?:发送|发布|同步|生效)|(?:将[^，。；\n]{1,40})?(?:发送给?|发给|同步至|推送至|发布给)(?:客户|外部))"
)


def build_execution_plan(group: Any, latest_version: Any | None) -> dict[str, Any]:
    goal = _json_object(group["goal"]).get("goal", group["goal"])
    content = latest_version["content_md"] if latest_version is not None else ""
    high_risk = any(
        _HIGH_RISK_ACTION.search(str(text or "")) for text in (group["name"], goal, content)
    )
    if latest_version is None:
        return {"steps": [], "has_high_risk": high_risk}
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


def validate_task_approval(
    conn: Any, group: Any, *, confirmed_high_risk: bool
) -> tuple[Any, dict[str, Any]]:
    group_id, version = group["group_id"], group["current_version"]
    if group["conflict_json"]:
        raise AiTeamInputError("请先解决任务中的意见冲突")
    collaborators = batch_collaborator_rows(conn, [group_id])[group_id]
    blocked = {int(row["user_id"]) for row in collaborators if row["status"] != "confirmed"}
    requests = conn.execute(
        "SELECT target_user_id FROM task_human_requests WHERE group_id = ? AND status = 'pending'",
        (group_id,),
    ).fetchall()
    blocked.update(int(row["target_user_id"]) for row in requests)
    if blocked:
        names = "、".join(_person_name(conn, uid) for uid in sorted(blocked))
        raise AiTeamInputError(f"请等待以下成员确认或回复：{names}")
    latest = conn.execute(
        "SELECT * FROM deliverable_versions WHERE group_id = ? AND version = ?",
        (group_id, version),
    ).fetchone()
    if version and latest is None:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    plan = build_execution_plan(group, latest)
    if plan["has_high_risk"] and not confirmed_high_risk:
        raise AiTeamInputError("交付物涉及高风险内容，请先确认本次只保存验收结果")
    return latest, plan
