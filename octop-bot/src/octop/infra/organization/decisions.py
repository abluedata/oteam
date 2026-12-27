"""Keep human decisions and accepted versions in the same transaction as the run command."""

from __future__ import annotations

import json
import time
from typing import Any, Literal, cast

from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import ControlError, Pending, Principal, RunControl, Snapshot

from .adaptive import resolve_nodes
from .execution import digest, draft, finished
from .goals import Goal
from .policy import RULE_NODE, resource_refs, rules_for
from .routing import Node


def validate_decision(conn: Any, goal: Goal, before: Snapshot, item: Pending) -> None:
    """Both outcomes require the same live resource grant and current rule proposal."""
    resource_refs(conn, goal)
    rules = rules_for(conn, goal, before)
    if item.node_id == RULE_NODE:
        if not rules.selectable or item.summary != rules.summary:
            raise ControlError("stale")
    else:
        rules.ensure_current()


def record(conn: Any, goal: Goal, snapshot: Snapshot) -> None:
    for item in snapshot.confirmations:
        result = conn.execute(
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

        if result.rowcount:
            # Reject stale confirmation and its receipt in the *same* transaction.
            before = snapshot.model_copy(
                update={"confirmations": [p for p in snapshot.confirmations if p is not item]}
            )
            validate_decision(conn, goal, before, item)


def hold_for_rules(
    db: DatabasePool, control: RunControl, actor: Principal, goal: Goal, snap: Snapshot
) -> bool:
    """Interrupt accepted work at a checkpoint. Polling never approves a proposal."""
    with db.transaction() as conn:
        rules = rules_for(conn, goal, snap)
        try:
            resource_refs(conn, goal)
        except ControlError:
            summary = "任务的资源授权已撤销。请恢复授权后追加要求，或停止任务。"
        else:
            if not rules.outdated and not rules.conflicts:
                return False
            summary = rules.summary
        # One explicit choice should satisfy the corresponding decision node.
        # A separate unrelated business decision still needs its own approval.
        pending_key = "decision" if rules.covers_decision else RULE_NODE
        latest = control.snapshot(actor, snap.run_id, conn=conn)
        if latest.status != "accepted" or latest.through_seq != snap.through_seq:
            raise ControlError("stale")
        control.request(
            actor,
            snap.run_id,
            kind="decision",
            node_id=RULE_NODE,
            assignee_id=goal.plan.decider,
            pending_id=f"{snap.run_id}:{pending_key}",
            summary=summary,
            generation=snap.generation,
            requirements_version=snap.requirements_version,
            conn=conn,
        )
        project(conn, control.snapshot(actor, snap.run_id, conn=conn))
    return True


def publish(conn: Any, goal: Goal, snapshot: Snapshot) -> None:
    body = draft(snapshot)
    if not body.strip():
        raise ControlError("stale")
    resource_refs(conn, goal)
    rules = rules_for(conn, goal, snapshot)
    rules.ensure_current()
    if goal.plan.personal_chat:
        # The checked text stays in the run. No human decision or approved version is fabricated.
        required = {n.node_id for n in resolve_nodes(goal.plan, snapshot) if n.kind != "Goal"}
        if not required <= finished(snapshot, current_generation=True).keys():
            raise ControlError("stale")
        return
    ticket = next((x for x in snapshot.confirmations if x.kind == "delivery"), None)
    if not ticket or digest(body) not in ticket.summary:
        raise ControlError("stale")
    drafts = {step for key, step in finished(snapshot).items() if key != "review"}
    author = next(
        m.speaker_id
        for m in reversed(snapshot.messages)
        if m.message_id in drafts and m.text == body
    )
    conn.execute(
        """INSERT INTO deliverable_versions(group_id,version,title,content_md,content_hash,
               page_summary,input_doc_name,author_agent_id,checker_verdict,human_status,
               human_reviewer_id,created_at,reviewed_at,citations_json)
               VALUES(?,1,?,?,?,?,'',?,'pending','approved',?,?,?,?)""",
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
            json.dumps([r.citation() for r in rules.rules], ensure_ascii=False),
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
        "completed": "approved"
        if any(t.kind == "delivery" for t in snapshot.confirmations)
        else "completed",
        "failed": "error",
    }.get(snapshot.status, "executing")
    conn.execute(
        "UPDATE bot_groups SET pipeline_stage=?,error_message=? WHERE group_id=? AND control_scope<>''",
        (stage, reason, snapshot.target_id),
    )


def ask_for_decision(
    control: RunControl, actor: Principal, goal: Goal, snap: Snapshot, node: Node
) -> None:
    kind = cast(Literal["prototype", "delivery", "decision", "execution"], node.action)
    text = draft(snap)
    summary = (
        goal.plan.intent.decision
        if kind == "decision"
        else (f"{kind} · v{snap.requirements_version} · SHA256 {digest(text)}\n{text[:280]}")
    )
    if kind != "decision" and not text:
        raise ControlError("blocked")
    with control.pool.transaction() as conn:
        latest = control.snapshot(actor, snap.run_id, conn=conn)
        if latest.through_seq != snap.through_seq:
            raise ControlError("stale")
        # The approval guards the NEXT action rather than the message that requested it.
        control.request(
            actor,
            snap.run_id,
            kind=kind,
            assignee_id=goal.owner_id if kind == "execution" else goal.plan.decider,
            pending_id=f"{snap.run_id}:{node.node_id}",
            summary=summary,
            generation=snap.generation,
            requirements_version=snap.requirements_version,
            conn=conn,
        )
        project(conn, control.snapshot(actor, snap.run_id, conn=conn))
