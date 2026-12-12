"""Keep human decisions and accepted versions in the same transaction as the run command."""

from __future__ import annotations

import time
from typing import Any

from octop.infra.run_control import ControlError, Snapshot

from .execution import digest, draft
from .goals import Goal


def record(conn: Any, goal: Goal, snapshot: Snapshot) -> None:
    for item in snapshot.confirmations:
        conn.execute(
            """INSERT INTO organization_decisions
                        (pending_id, seat_id, group_id, requirements_version, revision, kind,
                         summary, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?,?,?,?)
                         ON CONFLICT(group_id,pending_id,seat_id,revision) DO NOTHING""",
            (
                item.pending_id,
                item.seat_id,
                goal.group_id,
                item.requirements_version,
                item.revision,
                item.kind,
                item.summary,
                item.assignee_id,
                item.confirmed_at,
            ),
        )


def publish(conn: Any, goal: Goal, snapshot: Snapshot) -> None:
    body = draft(snapshot)
    ticket = next((x for x in snapshot.confirmations if x.kind == "delivery"), None)
    if not body or not ticket or digest(body) not in ticket.summary:
        raise ControlError("stale")
    # Acceptance records the version. It never installs a countdown or authorizes a new operation.
    author = next(m.speaker_id for m in reversed(snapshot.messages) if m.text == body)
    conn.execute(
        """INSERT INTO deliverable_versions(group_id,version,title,content_md,content_hash,
               page_summary,input_doc_name,author_agent_id,checker_verdict,human_status,
               human_reviewer_id,created_at,reviewed_at)
               VALUES(?,1,?,?,?,?,'',?,'pending','approved',?,?,?)""",
        (
            goal.group_id,
            goal.name,
            body,
            digest(body),
            body[:120],
            author,
            ticket.assignee_id,
            int(time.time()),
            ticket.confirmed_at,
        ),
    )
    conn.execute("UPDATE bot_groups SET current_version=1 WHERE group_id=?", (goal.group_id,))


def project(conn: Any, snapshot: Snapshot, reason: str = "") -> None:
    stage = {
        "paused": "paused",
        "stopping": "paused",
        "stopped": "paused",
        "stop_unconfirmed": "paused",
        "waiting": "awaiting_human",
        "completed": "approved",
        "failed": "error",
    }.get(snapshot.status, "executing")
    conn.execute(
        "UPDATE bot_groups SET pipeline_stage=?,error_message=? WHERE group_id=? AND control_scope<>''",
        (stage, reason, snapshot.target_id),
    )
