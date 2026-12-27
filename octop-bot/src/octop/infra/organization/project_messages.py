"""Conversation projections for project tasks. Expose only the matching version."""

from __future__ import annotations

from typing import Any

from octop.infra.bot_groups.ai_team_domain.common import task_module_allowed
from octop.infra.bot_groups.ai_team_domain.isolation import assert_group_team_access
from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.remote_access.views import RemoteSnapshot


def project_failure_reason(view: RemoteSnapshot) -> str:
    if view.status != "failed":
        return ""
    for step in reversed(view.steps):
        if (
            step.error
            and step.requirements_version == view.requirements_version
            and step.generation == view.generation
        ):
            return step.error
    return ""


def ordinary_messages(db: DatabasePool, user_id: int, thread_id: str) -> list[dict[str, Any]]:
    with db.connect() as conn:
        if not task_module_allowed(conn, user_id):
            return []
        rows = conn.execute(
            """SELECT s.id, s.created_at, s.agent_id, s.source_message_id, g.group_id, g.name,
                      g.project_id, g.user_id, g.user_group_id, g.control_scope, g.approver_user_id,
                      g.pipeline_stage, g.current_version,
                      CASE WHEN g.pipeline_stage='approved' AND d.human_status='approved'
                           THEN SUBSTR(d.content_md,1,601) END AS excerpt
               FROM task_chat_sources s
               JOIN threads t ON t.thread_id=s.source_id AND t.agent_id=s.agent_id AND t.user_id=s.created_by
               JOIN bot_groups g ON g.group_id=s.group_id AND g.creator_user_id=s.created_by
               LEFT JOIN deliverable_versions d ON d.group_id=g.group_id AND d.version=g.current_version
               WHERE s.created_by=? AND s.source_id=? AND t.channel_type='dashboard' AND t.contributed=0
                 AND g.group_kind='task' AND g.control_scope='' AND g.archived_at IS NULL
               ORDER BY s.created_at,s.id""",
            (user_id, thread_id),
        ).fetchall()
    items = []
    for row in rows:
        try:
            assert_group_team_access(db, user_id, row)
        except OctopError as exc:
            if exc.code != ErrorCode.FORBIDDEN:
                raise
            continue
        status = {
            "need_info": "waiting",
            "awaiting_human": "waiting",
            "exec_stopped": "paused",
            "paused": "paused",
            "approved": "completed",
            "halted": "failed",
        }.get(row["pipeline_stage"], "running")
        text = row["excerpt"] or ""
        items.append(
            {
                "ordinary": True,
                "link_id": -row["id"],
                "group_id": row["group_id"],
                "source_kind": "chat_thread",
                "source_id": thread_id,
                "source_message_id": row["source_message_id"],
                "agent_id": row["agent_id"],
                "title": row["name"],
                "workspace_id": "",
                "project_id": row["project_id"],
                "status": status,
                "generation": 0,
                "requirements_version": row["current_version"],
                "decider_id": row["approver_user_id"] or row["user_id"],
                "revoked": False,
                "run_id": "",
                "can_stop": False,
                "personal_chat": False,
                "can_guide": False,
                "guidance": None,
                "pending": [],
                "created_at": row["created_at"],
                "result_excerpt": text[:600] + "…" if len(text) > 600 else text or None,
            }
        )
    return items
