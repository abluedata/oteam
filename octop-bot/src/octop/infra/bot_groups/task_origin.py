"""Bind a project publication to its owner's chat in the creation transaction."""

from __future__ import annotations

import time
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.errors import ErrorCode, OctopError


class TaskOrigin(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    source_id: str = Field(min_length=1, max_length=256)
    agent_id: str = Field(min_length=1, max_length=256)
    source_message_id: str | None = Field(default=None, max_length=256)

    def bind(self, conn: Any, owner: int, group_id: str, *, controlled: bool) -> None:
        thread = conn.execute(
            """SELECT 1 FROM threads WHERE thread_id=? AND agent_id=? AND user_id=?
               AND channel_type='dashboard' AND contributed=0""",
            (self.source_id, self.agent_id, owner),
        ).fetchone()
        if not thread:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        values = (
            group_id,
            self.source_id,
            self.agent_id,
            self.source_message_id or None,
            owner,
            int(time.time()),
        )
        if controlled:
            conn.execute(
                """INSERT INTO organization_message_links
                   (group_id, source_id, agent_id, source_message_id, created_by, created_at, source_kind)
                   VALUES (?,?,?,?,?,?,'chat_thread')
                   ON CONFLICT (group_id, source_kind, source_id) DO NOTHING""",
                values,
            )
        else:
            conn.execute(
                """INSERT INTO task_chat_sources
                   (group_id, source_id, agent_id, source_message_id, created_by, created_at)
                   VALUES (?,?,?,?,?,?)""",
                values,
            )
