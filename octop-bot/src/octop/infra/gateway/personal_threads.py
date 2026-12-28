"""One durable ordinary dashboard conversation per owned OTeam assistant."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.security.hitl_session import parse_hitl_session_policy
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow
from octop.infra.db.repos.sessions import SessionRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.threads import ThreadRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

if TYPE_CHECKING:
    from octop.infra.gateway.threads import ThreadRegistry


# A real personal assistant provisioned for this owner identifies OTeam.
# Whether a local expert is running or shared outward doesn't change ownership.
_OWNED_ASSISTANT = """
    FROM settings s
    JOIN agents chief ON chief.agent_id=s.value AND chief.kind='expert'
    JOIN agents a ON a.user_id=chief.user_id AND a.kind IN ('expert','managed')
        AND substr(a.agent_id,1,7)<>'bridge:'
    """
_OWNER_FILTER = " WHERE s.key=? AND a.agent_id=? AND a.user_id=?"


def uses_single_dashboard_thread(db: DatabasePool, agent: str, owner: int) -> bool:
    with db.connect() as conn:
        return (
            conn.execute(
                "SELECT 1 " + _OWNED_ASSISTANT + _OWNER_FILTER, (chief_key(owner), agent, owner)
            ).fetchone()
            is not None
        )


def _existing(conn: Any, agent: str, owner: int, sk: str, bound: str, fixed: str) -> str:
    # A tab title or the mere presence of an empty projection does not prove
    # there was a conversation. Older checkpoints can still be awaiting backfill.
    rows = conn.execute(
        """SELECT t.thread_id, t.hitl_policy,
                  CASE WHEN EXISTS(SELECT 1 FROM thread_messages m WHERE m.thread_id=t.thread_id)
                         OR t.last_turn_id IS NOT NULL
                         OR (t.last_active>0 AND COALESCE(p.status,'')<>'ready')
                       THEN 1 ELSE 0 END AS active_chat
           FROM threads t LEFT JOIN thread_history_projection p ON p.thread_id=t.thread_id
           WHERE t.agent_id=? AND t.user_id=? AND t.channel_type='dashboard'
             AND t.session_key=? AND t.contributed=0
           ORDER BY CASE WHEN t.thread_id=? THEN 0 ELSE 1 END,
                    active_chat DESC, CASE WHEN t.thread_id=? THEN 0 ELSE 1 END,
                    t.last_active DESC, t.thread_id DESC""",
        (agent, owner, sk, fixed, bound),
    ).fetchall()
    for row in rows:
        tid = str(row["thread_id"])
        if tid == fixed:
            return tid
        # Old embedded panels shared the DM key and may have bypass policies.
        # Never adopt an unbound empty tab or its unattended approvals.
        if tid != bound and (
            not row["active_chat"]
            or parse_hitl_session_policy(row["hitl_policy"]).mode in {"allow_all", "allow_tools"}
        ):
            continue
        return tid
    return ""


def _slot_key(agent: str, owner: int) -> str:
    return f"octop_bot:personal_thread:{owner}:{agent}"


def personal_binding(db: DatabasePool, agent: str, owner: int, sk: str) -> DbRow | None:
    """Inspect the current fixed slot and session without opening or rebinding a thread."""
    # A normal send needs one indexed read. Validate both the assistant and
    # the destination on every open, even after the initial choice is fixed.
    with db.connect() as conn:
        binding: DbRow | None = conn.execute(
            "SELECT f.value AS fixed, t.thread_id, a.enabled "
            + _OWNED_ASSISTANT
            + """LEFT JOIN settings f ON f.key=?
               LEFT JOIN sessions b ON b.session_key=? AND b.thread_id=f.value
                   AND b.agent_id=a.agent_id AND b.user_id=a.user_id
               LEFT JOIN threads t ON t.thread_id=b.thread_id AND t.session_key=b.session_key
                   AND t.agent_id=a.agent_id AND t.user_id=a.user_id
                   AND t.channel_type='dashboard' AND t.contributed=0"""
            + _OWNER_FILTER,
            (_slot_key(agent, owner), sk, chief_key(owner), agent, owner),
        ).fetchone()
        return binding


def resolve_personal_thread(db: DatabasePool, agent: str, owner: int, sk: str) -> str | None:
    current = personal_binding(db, agent, owner, sk)
    if current is None:
        return None
    if current["thread_id"]:
        return str(current["thread_id"])
    key = _slot_key(agent, owner)
    if current["fixed"] is None:
        SettingsRepo(db).get_or_insert(key, "")
    # The stable slot serializes first opens across processes, including when
    # there is no session yet. SQLite transactions already use BEGIN IMMEDIATE.
    with db.transaction() as conn:
        lock = " FOR UPDATE" if db.dialect == "postgresql" else ""
        slot = conn.execute(
            "SELECT f.value "
            + _OWNED_ASSISTANT
            + " JOIN settings f ON f.key=?"
            + _OWNER_FILTER
            + lock,
            (key, chief_key(owner), agent, owner),
        ).fetchone()
        if slot is None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        fixed = slot["value"]
        session = conn.execute(
            "SELECT thread_id,agent_id,user_id FROM sessions WHERE session_key=?", (sk,)
        ).fetchone()
        if session and (session["agent_id"] != agent or session["user_id"] != owner):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        bound = session["thread_id"] if session else ""
        tid = _existing(conn, agent, owner, sk, bound, fixed)
        if not tid:
            tid = "thr_" + new_ulid()
            ThreadRepo(db).insert(
                thread_id=tid,
                agent_id=agent,
                user_id=owner,
                session_key=sk,
                channel_type="dashboard",
                last_active=0,
                connection=conn,
            )
        if fixed != tid:
            conn.execute("UPDATE settings SET value=? WHERE key=?", (tid, key))
        if tid != bound:
            SessionRepo(db).upsert(
                session_key=sk,
                agent_id=agent,
                user_id=owner,
                channel_type="dashboard",
                chat_type="dm",
                thread_id=tid,
                channel_subject_id=str(owner),
                channel_metadata={"channel_type": "dashboard", "user_id": owner},
                connection=conn,
            )
        return tid


async def open_dashboard_thread(
    registry: ThreadRegistry,
    agent: str,
    owner: int,
    *,
    rebind: bool = True,
    personal_only: bool = False,
) -> dict[str, str]:
    sk = registry.dashboard_key(agent_id=agent, user_id=owner)
    if rebind:
        tid = await registry.personal_thread(agent, owner, sk)
        if tid is None:
            if personal_only:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            tid = await registry.reset(
                agent_id=agent,
                user_id=owner,
                channel_type="dashboard",
                channel_subject_id=str(owner),
            )
    else:
        if await registry.uses_single_dashboard_thread(agent, owner):
            sk = registry.make_key(
                agent_id=agent,
                channel_type="dashboard",
                channel_subject_id=str(owner),
                channel_chat_type="panel-" + new_ulid(),
            )
        tid = await asyncio.to_thread(
            registry.create_thread,
            agent_id=agent,
            user_id=owner,
            channel_type="dashboard",
            session_key=sk,
        )
    return {"thread_id": tid, "session_key": sk}
