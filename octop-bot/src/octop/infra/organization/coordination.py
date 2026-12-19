"""Separate human, workspace and agent queues projected from durable task records."""

from __future__ import annotations

import time
from typing import Any, Literal

from pydantic import BaseModel, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import OctopError
from octop.infra.run_control import ControlError, Event, Snapshot
from octop.infra.run_control.commands import APPROVAL
from octop.infra.run_control.journal import State

from .adaptive import control_outputs, resolve_nodes
from .execution import consultations, finished
from .goals import Goal, Goals, IntakeTransaction
from .policy import RULE_NODE, resource_refs, rules_for

RouterKind = Literal["personal", "organization", "agent"]
RouterEvent = Literal[
    "assignment",
    "decision",
    "prototype",
    "execution",
    "delivery",
    "consultation",
    "approved",
    "rejected",
    "expired",
    "revoked",
    "blocked",
    "rule_changed",
    "rule_conflict",
    "rerouted",
    "completed",
]


class RouterItem(BaseModel):
    entry_id: str
    router_id: str
    kind: RouterKind
    group_id: str
    workspace_id: str
    run_id: str
    title: str
    status: str
    event: RouterEvent
    summary: str = ""
    owner_id: int
    assignee_id: int | None = None
    agent_id: str = ""
    node_id: str = ""
    pending_id: str = ""
    revision: int = 0
    requirements_version: int
    seq: int
    can_act: bool = False
    updated_at: int
    rule_ids: list[str] = Field(default_factory=list)


class RouterInbox(BaseModel):
    items: list[RouterItem]


class Coordination:
    """Every read rechecks current module, membership and task grants, including for history."""

    def __init__(self, db: DatabasePool):
        self.db = db

    def inbox(
        self,
        user_id: int,
        *,
        kind: RouterKind | None = None,
        workspace_id: str | None = None,
        group_id: str | None = None,
    ) -> RouterInbox:
        items = []
        with self.db.connect() as conn:
            pool = IntakeTransaction(self.db.dialect, conn)
            goals = Goals(pool)
            if group_id is not None:
                try:
                    visible_goals = [goals.read(user_id, group_id)]
                except OctopError:
                    return RouterInbox(items=[])
            else:
                visible_goals = goals.list_for(user_id)
            for goal in visible_goals:
                if workspace_id is not None and goal.workspace_id != workspace_id:
                    continue
                row = conn.execute(
                    """SELECT state_json FROM control_runs WHERE computer_id='local'
                       AND target_type='team_task' AND target_id=? AND current_run=1""",
                    (goal.group_id,),
                ).fetchone()
                if not row:
                    continue
                snap = State.model_validate_json(row["state_json"]).view
                if snap.target_id != goal.group_id or snap.target_type != "team_task":
                    continue
                items.extend(self._project(pool, user_id, goal, snap, kind))
        items.sort(key=lambda i: (i.can_act, i.updated_at, i.seq, i.entry_id), reverse=True)
        return RouterInbox(items=items)

    def _project(
        self, pool: IntakeTransaction, uid: int, goal: Goal, snap: Snapshot, kind: RouterKind | None
    ) -> list[RouterItem]:
        conn = pool.connection
        owner = uid == goal.owner_id
        personal = kind in (None, "personal") and (owner or uid == goal.plan.decider)
        workspace = (
            kind in (None, "organization") and goal.team_id and goal.plan.visibility == "workspace"
        )
        agent = kind in (None, "agent") and owner
        if not (personal or workspace or agent):
            return []
        latest = conn.execute(
            "SELECT event_json FROM control_events WHERE run_id=? AND epoch=? AND seq=?",
            (snap.run_id, snap.epoch, snap.through_seq),
        ).fetchone()
        updated = (
            Event.model_validate_json(latest["event_json"]).occurred_at
            if latest
            else goal.created_at
        )
        now = int(time.time())
        items = []

        def emit(scope: RouterKind, event: RouterEvent, key: str, **fields: Any) -> None:
            router = {
                "personal": f"personal:{uid}",
                "organization": f"organization:{goal.team_id}",
                "agent": f"agent:{goal.team_id or goal.owner_id}:{fields.get('agent_id', '')}",
            }[scope]
            defaults: dict[str, Any] = {
                "entry_id": f"{snap.run_id}:{router}:{key}",
                "router_id": router,
                "kind": scope,
                "group_id": goal.group_id,
                "workspace_id": goal.workspace_id,
                "run_id": snap.run_id,
                "title": goal.name,
                "status": snap.status,
                "event": event,
                "owner_id": goal.owner_id,
                "requirements_version": snap.requirements_version,
                "seq": snap.through_seq,
                "updated_at": updated,
            }
            items.append(RouterItem(**(defaults | fields)))

        goals = Goals(pool)
        revoked = goal.revoked or not goals.allows(goal.owner_id, goal.group_id, "execute")
        try:
            resource_refs(conn, goal)
        except ControlError:
            revoked = True
        rules = rules_for(conn, goal, snap)
        missing_recipient = not goals.allows(goal.plan.decider, goal.group_id, "read")
        blocked = (
            snap.rejected
            or missing_recipient
            or rules.outdated
            or rules.conflicts
            or goal.plan.missing_tools
        )
        event: RouterEvent = "assignment"
        if revoked or missing_recipient:
            event = "revoked"
        elif snap.status == "completed":
            event = "completed"
        elif rules.outdated:
            event = "rule_changed"
        elif rules.conflicts:
            event = "rule_conflict"
        elif (
            snap.status in {"paused", "stopping", "stopped", "stop_unconfirmed", "failed"}
            or blocked
        ):
            event = "blocked"
        rule_ids = (
            [] if revoked else rules.changed or rules.conflicts or [r.req_id for r in rules.rules]
        )
        if workspace:
            # No private reply, decision body, draft text or action authority in this queue.
            emit(
                "organization",
                event,
                "workspace",
                assignee_id=goal.plan.decider,
                rule_ids=rule_ids,
                updated_at=max(updated, rules.updated_at),
            )
        if agent:
            done = finished(snap, current_generation=goal.plan.personal_chat)
            outputs = control_outputs(snap, conn) if goal.plan.personal_chat else {}
            for node in resolve_nodes(goal.plan, snap, outputs):
                if node.kind != "Agent":
                    continue
                state = snap.status
                notice: RouterEvent = "assignment"
                if revoked or missing_recipient:
                    notice = "revoked"
                elif node.node_id in done:
                    notice = "completed"
                    state = "completed"
                elif blocked or snap.status not in ("accepted", "running"):
                    notice = "blocked"
                emit(
                    "agent",
                    notice,
                    node.node_id,
                    agent_id=node.agent,
                    node_id=node.node_id,
                    status=state,
                    rule_ids=rule_ids,
                )
        if not personal:
            return items
        if revoked or missing_recipient:
            emit("personal", "revoked", "scope")
            return items
        if not snap.pending or event in {"rule_changed", "rule_conflict"}:
            emit(
                "personal",
                event,
                "scope",
                rule_ids=rule_ids,
                updated_at=max(updated, rules.updated_at),
                summary=rules.summary if event in {"rule_changed", "rule_conflict"} else "",
            )
        for p in snap.pending:
            if p.assignee_id != uid and not owner:
                continue
            action = APPROVAL[p.kind]
            expired = bool(p.expires_at and p.expires_at <= now)
            valid = (
                (rules.selectable and p.summary == rules.summary)
                if p.node_id == RULE_NODE
                else not blocked
            )
            assigned = goals.allows(p.assignee_id, goal.group_id, action)
            ticket: RouterEvent = p.kind
            if not assigned:
                ticket = "revoked"
            elif expired:
                ticket = "expired"
            elif snap.rejected or not valid or snap.status != "waiting":
                ticket = "blocked"
            emit(
                "personal",
                ticket,
                f"pending:{p.pending_id}:{p.seat_id}:{p.revision}",
                summary=p.summary if assigned and not rules.outdated else "",
                pending_id=p.pending_id,
                revision=p.revision,
                node_id=p.node_id or p.pending_id.removeprefix(f"{snap.run_id}:"),
                assignee_id=p.assignee_id,
                rule_ids=rule_ids,
                can_act=(
                    p.assignee_id == uid
                    and ticket == p.kind
                    and p.requirements_version == snap.requirements_version
                ),
            )
        for rejected in reversed(snap.rejections[-32:]):
            if owner or uid == rejected.assignee_id:
                emit(
                    "personal",
                    "rejected",
                    f"reject:{rejected.pending_id}:{rejected.seat_id}:{rejected.revision}",
                    pending_id=rejected.pending_id,
                    revision=rejected.revision,
                    node_id=rejected.node_id or rejected.kind,
                    assignee_id=rejected.assignee_id,
                    updated_at=rejected.rejected_at,
                    requirements_version=rejected.requirements_version,
                )
        for reply in consultations(conn, pool.dialect, snap, limit=1):
            emit(
                "personal",
                "consultation",
                f"reply:{reply.seq}",
                summary=reply.delta[:500],
                seq=reply.seq,
                updated_at=reply.occurred_at,
                requirements_version=reply.requirements_version,
            )
        history = conn.execute(
            """SELECT id,pending_id,revision,confirmed_by,confirmed_at,requirements_version,
                      superseded_at,kind,seat_id FROM organization_decisions
               WHERE group_id=? ORDER BY id DESC LIMIT 32""",
            (goal.group_id,),
        ).fetchall()
        active = {(p.pending_id, p.seat_id, p.revision) for p in snap.confirmations}
        for decision in history:
            if not owner and decision["confirmed_by"] != uid:
                continue
            current = (decision["pending_id"], decision["seat_id"], decision["revision"]) in active
            emit(
                "personal",
                "approved" if current else "rerouted",
                f"decision:{decision['id']}",
                pending_id=decision["pending_id"],
                revision=decision["revision"],
                node_id=decision["kind"],
                assignee_id=decision["confirmed_by"],
                updated_at=decision["superseded_at"] or decision["confirmed_at"],
                requirements_version=decision["requirements_version"],
            )
        return items
