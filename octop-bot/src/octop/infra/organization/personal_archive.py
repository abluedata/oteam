"""Reversible, owner-only archival of the complete private task conversation."""

from __future__ import annotations

import time
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow
from octop.infra.db.repos.run_control import ControlRepo
from octop.infra.run_control import ControlError
from octop.infra.run_control.journal import State

from .personal_actions import check_latest
from .personal_experts import private_chief_thread

if TYPE_CHECKING:
    from .message_links import LinkedTaskMessage, LinkedTaskMessageList, MessageLinks


def personal_link_rows(
    db: DatabasePool,
    owner: int,
    *,
    source_id: str = "",
    chief: str = "",
    limit: int | None = None,
    include_archived: bool = False,
) -> list[DbRow]:
    """Filter before the context limit, so archived rounds never consume live slots."""
    sql = """SELECT l.id, l.group_id, l.source_kind, l.source_id, l.agent_id,
                    l.source_message_id, l.created_at
             FROM organization_message_links l
             JOIN organization_goals o ON o.group_id=l.group_id
             JOIN organization_workspaces w ON w.workspace_id=o.workspace_id
             JOIN bot_groups g ON g.group_id=o.group_id
             WHERE w.scope_key=? AND o.owner_id=? AND l.source_kind='chat_thread'"""
    if not include_archived:
        sql += " AND g.archived_at IS NULL"
    with db.connect() as conn:
        if limit is not None:
            sql += """ AND l.source_id=? AND l.agent_id=? AND o.revoked_at IS NULL
                       ORDER BY l.created_at DESC, l.id DESC LIMIT ?"""
            return list(conn.execute(sql, (f"xiao-o:{owner}", owner, source_id, chief, limit)))
        return list(conn.execute(sql + " ORDER BY l.id DESC", (f"xiao-o:{owner}", owner)))


class PrivateArchiveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)

    source_id: str = Field(min_length=1, max_length=256)
    task_id: str = Field(min_length=1, max_length=256)
    link_id: int = Field(ge=1)
    run_id: str = Field(min_length=1, max_length=256)
    generation: int = Field(ge=1)
    requirements_version: int = Field(ge=1)
    archived: bool


def archive_private_task(
    links: MessageLinks, owner: int, body: PrivateArchiveRequest
) -> LinkedTaskMessageList:
    from .message_links import LinkedTaskMessageList

    db = links.db
    with db.transaction() as conn:
        # Same lock order as Goals.create. A concurrent reopen either sees an
        # archived parent or commits first, making the submitted tip stale.
        if db.dialect == "postgresql":
            conn.execute("SELECT id FROM users WHERE id=? FOR UPDATE", (owner,))
        chief = private_chief_thread(db, owner, body.source_id).agent_id
        control = ControlRepo(conn, db.dialect)
        rounds: list[LinkedTaskMessage] = []
        task_id = body.task_id
        while task_id:
            if any(item.group_id == task_id for item in rounds):
                raise ControlError("stale")
            raw = control.current("local", "team_task", task_id)
            if not raw:
                raise ControlError("forbidden")
            item = links.read_link(
                owner, task_id, "chat_thread", body.source_id, include_archived=True
            )
            if (
                not item.personal_chat
                or item.revoked
                or item.agent_id != chief
                or item.decider_id != owner
            ):
                raise ControlError("forbidden")
            if not rounds and (
                item.link_id != body.link_id
                or item.version_snapshot()
                != body.model_dump(include={"run_id", "generation", "requirements_version"})
            ):
                raise ControlError("stale")
            snap = State.model_validate_json(raw).view
            if (
                snap.status not in {"completed", "failed", "stopped"}
                or snap.pending
                or item.workspace_conflicts
            ):
                raise ControlError("blocked")
            if rounds and (
                item.link_id >= rounds[-1].link_id
                or item.strategy != "single"
                or item.selected_expert_ids != rounds[-1].selected_expert_ids
                or item.archived_at != rounds[-1].archived_at
            ):
                raise ControlError("stale")
            check_latest(db, owner, body.source_id, task_id, rounds[-1].group_id if rounds else "")
            rounds.append(item)
            task_id = item.parent_task_id
        archived_at = (rounds[0].archived_at or int(time.time())) if body.archived else None
        for item in rounds:
            if item.archived_at == archived_at:
                continue
            changed = conn.execute(
                """UPDATE bot_groups SET archived_at=? WHERE group_id=? AND user_id=?
                   AND creator_user_id=? AND user_group_id IS NULL AND control_scope='private'
                   AND group_kind='task'""",
                (archived_at, item.group_id, owner, owner),
            )
            if changed.rowcount != 1:
                raise ControlError("forbidden")
            item.archived_at = archived_at
        return LinkedTaskMessageList(items=rounds)
