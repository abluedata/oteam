"""Human collaboration, decisions, and task requirement bindings."""

from __future__ import annotations

import json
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
    task_module_allowed,
    task_module_user_ids,
)
from .conflict_detector import detect_opinion_conflict as detect_opinion_conflict
from .events import task_event_hub
from .isolation import (
    _assert_group_team_access,
    _assert_team_member,
    _initial,
    _job_title,
    same_team_user_ids,
)
from .pipeline import _EXEC_STAGES, _launch_pipeline, _prepare_pipeline, _updated_task_detail
from .pipeline_launch import assert_group_unchanged_after_preflight, preflight_task_group_async
from .task_projection import batch_collaborator_rows
from .threads import _insert_requirement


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


def format_collaborator_row(row: Any) -> dict[str, Any]:
    name = str(row["display_name"] or row["username"])
    return {
        "user_id": int(row["user_id"]),
        "user_name": name,
        "role_title": str(row["role_title"] or _job_title(str(row["username"]), str(row["role"]))),
        "initial": _initial(name),
        "focus": str(row["focus"]),
        "status": str(row["status"]),
        "last_comment": str(row["last_comment"]),
    }


def list_task_collaborators(conn: Any, group_id: str) -> list[dict[str, Any]]:
    rows = batch_collaborator_rows(conn, [group_id])[group_id]
    return [format_collaborator_row(row) for row in rows]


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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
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
                if not task_module_allowed(conn, user_id):
                    raise AiTeamInputError("请选择具备团队任务权限的协作者")
                _put_collaborator(conn, group_id, user_id, status="pending", focus=focus)
            else:
                conn.execute(
                    "DELETE FROM task_collaborators WHERE group_id = ? AND user_id = ?",
                    (group_id, user_id),
                )
        collaborators = list_task_collaborators(conn, group_id)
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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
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
            if task_module_allowed(conn, previous):
                _put_collaborator(
                    conn,
                    group_id,
                    previous,
                    status="confirmed" if previous == group["creator_user_id"] else "pending",
                )
        name = _person_name(conn, approver_user_id)
        collaborators = list_task_collaborators(conn, group_id)
    result = {
        "group_id": group_id,
        "approver_user_id": approver_user_id,
        "approver_name": name,
        "collaborators": collaborators,
    }
    task_event_hub.publish(group_id, "collaborators_updated", result)
    return result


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
    with db.connect() as conn:
        snap = _task_row(conn, db, group_id, caller_user_id)
        _assert_group_team_access(db, caller_user_id, snap)
        snap_conflict = _json_object(snap["conflict_json"])
        if not snap_conflict or chosen_option not in snap_conflict.get("options", []):
            raise AiTeamInputError("请选择当前意见冲突中的有效选项")
    plan = await preflight_task_group_async(db, snap, runtime=runtime)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        _assert_group_team_access(db, caller_user_id, group)
        assert_group_unchanged_after_preflight(db, snap, group, plan)
        conflict = _json_object(group["conflict_json"])
        if not conflict or chosen_option not in conflict["options"]:
            raise AiTeamInputError("请选择当前意见冲突中的有效选项")
        note = f"团队已统一「{conflict['topic']}」的口径：{chosen_option}"
        lease = _prepare_pipeline(conn, db, group, note=note)
        conn.execute("UPDATE bot_groups SET conflict_json = NULL WHERE group_id = ?", (group_id,))
        rows = conn.execute(
            "SELECT user_id FROM task_collaborators WHERE group_id = ?", (group_id,)
        ).fetchall()
        eligible = task_module_user_ids(conn, {row["user_id"] for row in rows})
        if eligible:
            placeholders = ",".join("?" for _ in eligible)
            conn.execute(
                "UPDATE task_collaborators SET status = CASE WHEN user_id = ? THEN 'confirmed' ELSE 'pending' END, "
                f"updated_at = ? WHERE group_id = ? AND user_id IN ({placeholders})",
                (caller_user_id, _now(), group_id, *eligible),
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
        frozen_plan=plan,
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
        WHERE g.group_kind = 'task' AND g.control_scope = '' AND {scope}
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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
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
    with db.connect() as conn:
        req_snap = conn.execute(
            "SELECT * FROM task_human_requests WHERE request_id = ?", (request_id,)
        ).fetchone()
        if req_snap is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        if int(req_snap["target_user_id"]) != caller_user_id:
            raise OctopError(ErrorCode.FORBIDDEN, "仅被咨询的成员可以回复")
        if str(req_snap["status"]) != "pending":
            raise AiTeamInputError("该问题已回复")
        gid = str(req_snap["group_id"])
        snap = _task_row(conn, db, gid, caller_user_id)
        _assert_group_team_access(db, caller_user_id, snap)
        _assert_collaboration_open(snap)
        want_rerun = bool(snap["current_version"] and not snap["conflict_json"])

    plan = None
    auto_rerun_error = ""
    if want_rerun:
        try:
            plan = await preflight_task_group_async(db, snap, runtime=runtime)
        except OctopError as exc:
            auto_rerun_error = str(exc.message or exc)

    lease = None
    saved_req_id = None
    with db.transaction() as conn:
        group = _task_row(conn, db, gid, caller_user_id, lock=True)
        team = _assert_group_team_access(db, caller_user_id, group)
        _assert_collaboration_open(group)
        request = conn.execute(
            "SELECT * FROM task_human_requests WHERE request_id = ?", (request_id,)
        ).fetchone()
        if request is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        updated = conn.execute(
            "UPDATE task_human_requests SET status = 'answered', answer = ?, answered_at = ? "
            "WHERE request_id = ? AND status = 'pending'",
            (answer, _now(), request_id),
        )
        if not updated.rowcount:
            raise AiTeamInputError("该问题已回复")
        note = f"同事确认：{request['question']}\n答复：{answer}"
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
        if plan is not None and group["current_version"] and not group["conflict_json"]:
            try:
                assert_group_unchanged_after_preflight(db, snap, group, plan)
                lease = _prepare_pipeline(conn, db, group, note=note)
            except OctopError as exc:
                auto_rerun_error = str(exc.message or exc)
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
            frozen_plan=plan,
        )
    return {
        "request_id": request_id,
        "status": "answered",
        "saved_req_id": saved_req_id,
        "auto_rerun_error": auto_rerun_error or None,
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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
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
    with db.connect() as conn:
        snap = _task_row(conn, db, group_id, caller_user_id)
        _task_requirement(db, conn, snap, caller_user_id, req_id)
        if snap["conflict_json"]:
            raise AiTeamInputError("请先解决任务中的意见冲突")
        if not conn.execute(
            "SELECT 1 FROM group_requirement_bindings WHERE group_id = ? AND req_id = ?",
            (group_id, req_id),
        ).fetchone():
            raise AiTeamInputError("任务尚未关联该项目要求")
    plan = await preflight_task_group_async(db, snap, runtime=runtime)
    with db.transaction() as conn:
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
        req = _task_requirement(db, conn, group, caller_user_id, req_id)
        assert_group_unchanged_after_preflight(db, snap, group, plan)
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
        frozen_plan=plan,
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
        group = _task_row(conn, db, group_id, caller_user_id, lock=True)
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
