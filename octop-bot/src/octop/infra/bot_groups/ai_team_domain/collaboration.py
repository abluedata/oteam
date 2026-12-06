"""Human collaboration, decisions, and task requirement bindings."""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import (
    AiTeamInputError,
    _clean_title,
    _hhmm,
    _insert_group_message,
    _json_object,
    _now,
    _person_name,
    _task_row,
)
from .events import task_event_hub
from .isolation import (
    _assert_group_team_access,
    _assert_team_member,
    _initial,
    _job_title,
    same_team_user_ids,
)
from .pipeline import (
    _EXEC_STAGES,
    _launch_pipeline,
    _prepare_pipeline,
    _updated_task_detail,
)
from .threads import _insert_requirement

_CONFLICT_PATTERNS = (
    (
        "积分是否允许为负",
        r"严禁负|不能为负|不记负|禁止负|禁止记录负|冻结[^。\n]*抵扣",
        r"直接记负|允许记负|负积分|先兑后扣",
    ),
    (
        "优惠券与双倍积分是否叠加",
        r"不可叠加|不享双倍(?:积分)?|按单倍|禁止叠加|不叠加|不能叠加",
        r"叠加|双倍积分",
    ),
    ("接口一致性与阻塞策略", r"必须同步阻塞|实时强一致", r"异步队列|最终一致"),
)


def _member_title(conn: Any, user_id: int, team_id: str | None) -> str:
    row = conn.execute(
        """
        SELECT u.username, u.role, m.role_title FROM users u
        LEFT JOIN user_group_member m ON m.user_id = u.id AND m.user_group_id = ?
        WHERE u.id = ?
        """,
        (team_id, user_id),
    ).fetchone()
    return (
        str(row["role_title"] or _job_title(str(row["username"]), str(row["role"]))) if row else ""
    )


def _put_collaborator(
    conn: Any,
    group_id: str,
    user_id: int,
    *,
    status: str,
    focus: str | None = None,
    comment: str | None = None,
) -> None:
    now = _now()
    conn.execute(
        """
        INSERT INTO task_collaborators(group_id, user_id, focus, status, last_comment, created_at, updated_at)
        VALUES (?, ?, COALESCE(?, ''), ?, COALESCE(?, ''), ?, ?)
        ON CONFLICT (group_id, user_id) DO UPDATE SET
          status = excluded.status, focus = COALESCE(?, task_collaborators.focus),
          last_comment = COALESCE(?, task_collaborators.last_comment), updated_at = excluded.updated_at
        """,
        (group_id, user_id, focus, status, comment, now, now, focus, comment),
    )


def list_task_collaborators(conn: Any, group_id: str, team_id: str | None) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.*, u.username, u.display_name, u.role, m.role_title
        FROM task_collaborators c JOIN users u ON u.id = c.user_id
        LEFT JOIN user_group_member m ON m.user_id = c.user_id AND m.user_group_id = ?
        WHERE c.group_id = ? ORDER BY c.created_at, c.user_id
        """,
        (team_id, group_id),
    ).fetchall()
    return [
        {
            "user_id": int(row["user_id"]),
            "user_name": str(row["display_name"] or row["username"]),
            "role_title": str(
                row["role_title"] or _job_title(str(row["username"]), str(row["role"]))
            ),
            "initial": _initial(str(row["display_name"] or row["username"])),
            "focus": str(row["focus"]),
            "status": str(row["status"]),
            "last_comment": str(row["last_comment"]),
        }
        for row in rows
    ]


def _assert_task_manager(group: Any, caller_user_id: int) -> None:
    if caller_user_id not in (group["creator_user_id"], group["approver_user_id"]):
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务创建人或验收人可以管理此任务")


def _assert_collaboration_open(group: Any) -> None:
    if group["archived_at"] is not None or group["pipeline_stage"] in _EXEC_STAGES:
        raise AiTeamInputError("请恢复归档或结束当前执行流程后再修改协作事项")


def manage_task_collaborator(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    action: Literal["add", "remove", "confirm"],
    user_id: int | None = None,
    focus: str | None = None,
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        team = _assert_group_team_access(db, caller_user_id, group)
        _assert_collaboration_open(group)
        if action == "confirm":
            if caller_user_id != group["approver_user_id"]:
                comment = "已核对，我负责的部分没问题 ✓"
                _put_collaborator(
                    conn, group_id, caller_user_id, status="confirmed", comment=comment
                )
                _human_message(conn, group_id, caller_user_id, "human:confirm", comment)
        else:
            _assert_task_manager(group, caller_user_id)
            if user_id is None or user_id not in same_team_user_ids(
                db, caller_user_id, team_id=team
            ):
                raise AiTeamInputError("请选择同团队成员")
            if user_id == group["approver_user_id"]:
                raise AiTeamInputError("验收人已参与任务，无需设为协作者")
            if action == "add":
                _put_collaborator(conn, group_id, user_id, status="pending", focus=focus)
            else:
                conn.execute(
                    "DELETE FROM task_collaborators WHERE group_id = ? AND user_id = ?",
                    (group_id, user_id),
                )
        collaborators = list_task_collaborators(conn, group_id, team)
    task_event_hub.publish(group_id, "collaborators_updated", {"collaborators": collaborators})
    return {"group_id": group_id, "collaborators": collaborators}


def set_task_approver(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    approver_user_id: int,
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        team = _assert_group_team_access(db, caller_user_id, group)
        _assert_task_manager(group, caller_user_id)
        _assert_collaboration_open(group)
        if approver_user_id not in same_team_user_ids(db, caller_user_id, team_id=team):
            raise OctopError(ErrorCode.FORBIDDEN, "验收人必须是同团队成员")
        previous = int(group["approver_user_id"])
        if previous != approver_user_id:
            conn.execute(
                "UPDATE bot_groups SET approver_user_id = ?, user_id = ? WHERE group_id = ?",
                (approver_user_id, approver_user_id, group_id),
            )
            conn.execute(
                "DELETE FROM task_collaborators WHERE group_id = ? AND user_id = ?",
                (group_id, approver_user_id),
            )
            _put_collaborator(
                conn,
                group_id,
                previous,
                status="confirmed" if previous == group["creator_user_id"] else "pending",
            )
        name = _person_name(conn, approver_user_id)
        collaborators = list_task_collaborators(conn, group_id, team)
    result = {
        "group_id": group_id,
        "approver_user_id": approver_user_id,
        "approver_name": name,
        "collaborators": collaborators,
    }
    task_event_hub.publish(group_id, "collaborators_updated", result)
    return result


def _stance(text: str, negative: str, positive: str) -> tuple[bool, str] | None:
    no = re.search(negative, text)
    if no is not None:
        return False, str(no[0])
    yes = re.search(positive, text)
    return (True, str(yes[0])) if yes is not None else None


def detect_opinion_conflict(
    conn: Any,
    g_row: Any,
    latest_ver_content: str,
    caller_user_id: int,
    caller_name: str,
    comment: str,
) -> dict[str, Any] | None:
    collaborators = conn.execute(
        "SELECT user_id, last_comment FROM task_collaborators "
        "WHERE group_id = ? AND user_id <> ? AND last_comment <> '' ORDER BY updated_at DESC, user_id",
        (g_row["group_id"], caller_user_id),
    ).fetchall()
    for topic, negative, positive in _CONFLICT_PATTERNS:
        incoming = _stance(comment, negative, positive)
        if incoming is None:
            continue
        candidates = [(int(row["user_id"]), str(row["last_comment"])) for row in collaborators]
        candidates.append((int(g_row["approver_user_id"]), latest_ver_content))
        for other_id, prior in candidates:
            existing = _stance(prior, negative, positive)
            if existing is None or existing[0] == incoming[0]:
                continue
            return {
                "id": new_ulid(),
                "topic": topic,
                "sides": [
                    {
                        "user_id": other_id,
                        "user_name": _person_name(conn, other_id),
                        "role_title": _member_title(conn, other_id, g_row["user_group_id"]),
                        "stance": existing[1],
                    },
                    {
                        "user_id": caller_user_id,
                        "user_name": caller_name,
                        "role_title": _member_title(conn, caller_user_id, g_row["user_group_id"]),
                        "stance": comment,
                    },
                ],
                "ai_suggestion": "请根据已确认的项目要求和影响范围统一口径，再生成修订版。",
                "options": [f"保留当前方案：{existing[1]}", f"采用新意见：{incoming[1]}"],
            }
    return None


def _human_message(conn: Any, group_id: str, user_id: int, slot: str, text: str) -> None:
    _insert_group_message(
        conn,
        group_id,
        role="user",
        agent_id=f"user:{user_id}:{_person_name(conn, user_id)}",
        slot=slot,
        text=text,
    )


async def resolve_task_conflict_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    chosen_option: str,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        conflict = _json_object(group["conflict_json"])
        if not conflict or chosen_option not in conflict["options"]:
            raise AiTeamInputError("请选择当前意见冲突中的有效选项")
        note = f"团队已统一「{conflict['topic']}」的口径：{chosen_option}"
        lease = _prepare_pipeline(conn, db, group, note=note)
        conn.execute("UPDATE bot_groups SET conflict_json = NULL WHERE group_id = ?", (group_id,))
        conn.execute(
            "UPDATE task_collaborators SET status = CASE WHEN user_id = ? THEN 'confirmed' ELSE 'pending' END, "
            "updated_at = ? WHERE group_id = ?",
            (caller_user_id, _now(), group_id),
        )
        _human_message(conn, group_id, caller_user_id, "human:conflict_resolved", note)
    task_event_hub.publish(group_id, "conflict_resolved", {"conflict": None})
    _launch_pipeline(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=note,
    )
    return {**_updated_task_detail(db, group_id, caller_user_id, running=True), "conflict": None}


def _insert_human_request(
    conn: Any,
    group_id: str,
    from_user_id: int,
    target_user_id: int,
    question: str,
    context: str,
    options: list[str],
) -> str:
    request_id = f"request_{new_ulid().lower()}"
    conn.execute(
        """
        INSERT INTO task_human_requests(request_id, group_id, from_user_id, target_user_id,
            question, context, options_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            request_id,
            group_id,
            from_user_id,
            target_user_id,
            question,
            context,
            json.dumps(options, ensure_ascii=False),
            _now(),
        ),
    )
    return request_id


def _format_human_request(row: Any) -> dict[str, Any]:
    created = int(row["created_at"])
    return {
        "request_id": str(row["request_id"]),
        "group_id": str(row["group_id"]),
        "task_title": str(row["task_title"]),
        "from_user_id": int(row["from_user_id"]),
        "from_user_name": str(row["from_user_name"]),
        "target_user_id": int(row["target_user_id"]),
        "target_user_name": str(row["target_user_name"]),
        "target_role_title": str(
            row["role_title"] or _job_title(str(row["target_username"]), str(row["target_role"]))
        ),
        "question": str(row["question"]),
        "context": str(row["context"]),
        "options": json.loads(row["options_json"]),
        "status": str(row["status"]),
        "answer": str(row["answer"]),
        "saved_req_id": row["saved_req_id"],
        "time_label": _hhmm(created),
        "created_at": created,
    }


def _list_human_requests(conn: Any, scope: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
    rows = conn.execute(
        f"""
        SELECT r.*, g.name AS task_title,
               COALESCE(NULLIF(f.display_name, ''), f.username) AS from_user_name,
               COALESCE(NULLIF(t.display_name, ''), t.username) AS target_user_name,
               t.username AS target_username, t.role AS target_role, duties.role_title
        FROM task_human_requests r JOIN bot_groups g ON g.group_id = r.group_id
        JOIN users f ON f.id = r.from_user_id JOIN users t ON t.id = r.target_user_id
        LEFT JOIN user_group_member duties ON duties.user_group_id = g.user_group_id AND duties.user_id = t.id
        WHERE g.group_kind = 'task' AND {scope}
        ORDER BY r.created_at DESC, r.id DESC
        """,
        params,
    ).fetchall()
    return [_format_human_request(row) for row in rows]


def list_human_requests(conn: Any, group_id: str) -> list[dict[str, Any]]:
    return _list_human_requests(conn, "r.group_id = ?", (group_id,))


def create_human_request(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    target_user_id: int,
    question: str,
    context: str = "",
    options: list[str] | None = None,
) -> dict[str, Any]:
    question = question.strip()
    if not question:
        raise AiTeamInputError("请填写需同事确认的问题")
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        team = _assert_group_team_access(db, caller_user_id, group)
        _assert_collaboration_open(group)
        if target_user_id not in same_team_user_ids(db, caller_user_id, team_id=team):
            raise OctopError(ErrorCode.FORBIDDEN, "只能向同团队成员发起确认")
        request_id = _insert_human_request(
            conn, group_id, caller_user_id, target_user_id, question, context, options or []
        )
        result = _list_human_requests(conn, "r.request_id = ?", (request_id,))[0]
    task_event_hub.publish(group_id, "human_request_updated", {"request_id": request_id})
    return result


def _bind_requirement(conn: Any, group_id: str, req: Any) -> None:
    conn.execute(
        """
        INSERT INTO group_requirement_bindings(group_id, req_id, bound_version, stale_alerted)
        VALUES (?, ?, ?, 0) ON CONFLICT(group_id, req_id) DO NOTHING
        """,
        (group_id, req["req_id"], req["version"]),
    )


async def reply_human_request_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    request_id: str,
    answer: str,
    save_as_rule: bool = True,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    answer = answer.strip()
    if not answer:
        raise AiTeamInputError("请填写确认回复")
    lease = None
    saved_req_id = None
    with db.transaction() as conn:
        request = conn.execute(
            "SELECT * FROM task_human_requests WHERE request_id = ?", (request_id,)
        ).fetchone()
        if request is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        if int(request["target_user_id"]) != caller_user_id:
            raise OctopError(ErrorCode.FORBIDDEN, "仅被咨询的成员可以回复")
        gid = str(request["group_id"])
        group = _task_row(conn, db, gid, lock=True)
        team = _assert_group_team_access(db, caller_user_id, group)
        _assert_collaboration_open(group)
        updated = conn.execute(
            "UPDATE task_human_requests SET status = 'answered', answer = ?, answered_at = ? "
            "WHERE request_id = ? AND status = 'pending'",
            (answer, _now(), request_id),
        )
        if not updated.rowcount:
            raise AiTeamInputError("该问题已回复")
        note = f"同事确认：{request['question']}\n答复：{answer}"
        if group["current_version"] and not group["conflict_json"]:
            lease = _prepare_pipeline(conn, db, group, note=note)
        if save_as_rule:
            requirement = _insert_requirement(
                conn,
                caller_user_id=caller_user_id,
                caller_name=_person_name(conn, caller_user_id),
                title=_clean_title(str(request["question"])),
                statement=answer,
                project_id=str(group["project_id"]),
                team_id=team,
            )
            saved_req_id = requirement["req_id"]
            conn.execute(
                "UPDATE task_human_requests SET saved_req_id = ? WHERE request_id = ?",
                (saved_req_id, request_id),
            )
            _bind_requirement(conn, gid, requirement)
        if caller_user_id != group["approver_user_id"]:
            _put_collaborator(conn, gid, caller_user_id, status="confirmed", comment=answer)
        _human_message(conn, gid, caller_user_id, "human:request_reply", note)
    task_event_hub.publish(
        gid, "human_request_updated", {"request_id": request_id, "status": "answered"}
    )
    if lease:
        _launch_pipeline(
            db,
            gid,
            lease,
            caller_user_id=caller_user_id,
            runtime=runtime,
            caller_user=caller_user,
            note=note,
        )
    return {
        "request_id": request_id,
        "status": "answered",
        "saved_req_id": saved_req_id,
        **_updated_task_detail(
            db,
            gid,
            caller_user_id,
            running=lease is not None,
            stage="planning" if lease else str(group["pipeline_stage"]),
        ),
    }


def _task_requirement(
    db: DatabasePool, conn: Any, group: Any, caller_user_id: int, req_id: str
) -> Any:
    team = _assert_group_team_access(db, caller_user_id, group)
    req = conn.execute("SELECT * FROM project_requirements WHERE req_id = ?", (req_id,)).fetchone()
    if req is None:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    req_team = req["user_group_id"]
    if (req_team and req_team != team) or (
        not req_team
        and int(req["confirmed_by"]) not in same_team_user_ids(db, caller_user_id, team_id=team)
    ):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return req


def manage_requirement_ref(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    req_id: str,
    action: Literal["attach", "detach"],
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_collaboration_open(group)
        req = _task_requirement(db, conn, group, caller_user_id, req_id)
        if action == "attach":
            if req["status"] != "active":
                raise AiTeamInputError("只能关联已生效的项目要求")
            _bind_requirement(conn, group_id, req)
        else:
            conn.execute(
                "DELETE FROM group_requirement_bindings WHERE group_id = ? AND req_id = ?",
                (group_id, req_id),
            )
            conn.execute(
                "DELETE FROM bot_group_citations WHERE group_id = ? AND requirement_id = ?",
                (group_id, req_id),
            )
    task_event_hub.publish(group_id, "requirements_updated", {"req_id": req_id})
    return {"group_id": group_id, "req_id": req_id, "action": action}


async def sync_task_requirement_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    req_id: str,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        req = _task_requirement(db, conn, group, caller_user_id, req_id)
        if group["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")
        changed = conn.execute(
            "UPDATE group_requirement_bindings SET stale_alerted = 0, bound_version = ? WHERE group_id = ? AND req_id = ?",
            (req["version"], group_id, req_id),
        )
        if not changed.rowcount:
            raise AiTeamInputError("任务尚未关联该项目要求")
        note = f"按新要求自动改一版：{req['title']}（状态：{req['status']}）"
        lease = _prepare_pipeline(conn, db, group, note=note)
        _insert_group_message(
            conn, group_id, role="system", agent_id="ai-planner", slot="system:req_sync", text=note
        )
    _launch_pipeline(
        db,
        group_id,
        lease,
        caller_user_id=caller_user_id,
        runtime=runtime,
        caller_user=caller_user,
        note=note,
    )
    return {**_updated_task_detail(db, group_id, caller_user_id, running=True), "req_id": req_id}


def update_team_member_duties(
    db: DatabasePool,
    *,
    caller_user_id: int,
    team_id: str,
    member_user_id: int,
    role_title: str,
    responsibility: str,
) -> dict[str, Any]:
    members = _assert_team_member(db, caller_user_id, team_id)
    if member_user_id not in members:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    role_title, responsibility = role_title.strip(), responsibility.strip()
    with db.transaction() as conn:
        conn.execute(
            "UPDATE user_group_member SET role_title = ?, responsibility = ? WHERE user_group_id = ? AND user_id = ?",
            (role_title, responsibility, team_id, member_user_id),
        )
    return {
        "team_id": team_id,
        "user_id": member_user_id,
        "role_title": role_title,
        "responsibility": responsibility,
    }


def delete_task(db: DatabasePool, *, caller_user_id: int, group_id: str) -> dict[str, Any]:
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        _assert_task_manager(group, caller_user_id)
        if (
            group["pipeline_stage"] in _EXEC_STAGES
            or conn.execute(
                "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ?",
                (group_id, _now()),
            ).fetchone()
        ):
            raise AiTeamInputError("请等待任务执行结束后再删除")
        conn.execute("DELETE FROM bot_groups WHERE group_id = ?", (group_id,))
    task_event_hub.publish(group_id, "deleted")
    return {"group_id": group_id, "deleted": True}
