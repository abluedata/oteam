"""Resolve version-bound execution evidence for personal task cards."""

import hashlib
import json
from functools import cache

from pydantic import BaseModel, Field

from octop.i18n import SUPPORTED_LOCALES, tr
from octop.infra.db.pool import DatabasePool
from octop.infra.remote_access.views import RemoteSnapshot
from octop.infra.run_control import Snapshot

from .adaptive import REVIEWS, Assignment, control_outputs, resolve_nodes, review
from .goals import Goal


@cache
def _job_headers() -> dict[str, tuple[str, int]]:
    return {
        tr("octop_bot.referenced_job", lang, index=i, request="").rstrip("\n"): (lang, i)
        for lang in SUPPORTED_LOCALES
        for i in range(1, 6)
    }


def personal_request(db: DatabasePool, goal: Goal) -> tuple[str, str]:
    """Project a corrected private batch for its owner, without changing execution input."""
    raw = goal.plan.original_text or goal.plan.intent.goal
    default = goal.name, raw
    header, _, update = raw.partition("\n")
    label = _job_headers().get(header)
    if not label or not update or goal.plan.strategy != "single" or len(goal.plan.experts) != 1:
        return default
    with db.connect() as conn:
        row = conn.execute(
            "SELECT memory FROM bot_groups WHERE group_id=? AND creator_user_id=?",
            (goal.group_id, goal.owner_id),
        ).fetchone()
    # Only a scoped child has a single source with a digest of the *whole*
    # original and a different excerpt. Never expand an ordinary full reference.
    try:
        metadata, marker, excerpt = (row["memory"] if row else "").split("\n", 2)
        sources = json.loads(metadata)
    except ValueError:
        return default
    if not isinstance(sources, dict) or len(sources) != 1 or not excerpt.strip():
        return default
    ref, digest = next(iter(sources.items()))
    if (
        marker != f"[source_message_id={json.dumps(ref, ensure_ascii=False)}]"
        or hashlib.sha256(excerpt.encode()).hexdigest() == digest
    ):
        return default
    lang, index = label
    title = tr(
        "octop_bot.referenced_title",
        lang,
        index=index,
        expert=goal.plan.experts[0].name,
        excerpt=" ".join(excerpt.split()),
    )
    return title[:80], tr("octop_bot.referenced_request", lang, excerpt=excerpt, request=update)


def interruption_status(snap: Snapshot) -> str:
    """An accepted interrupt cannot prove termination of a running executor."""
    targets = snap.appends[-1].interrupt_targets if snap.appends else None
    if targets is None:
        return ""
    if not targets:
        return "not_running"
    states = {step.step_id: step.status for step in snap.steps}
    if any(states.get(key, "unknown") == "unknown" for key in targets):
        return "unconfirmed"
    if any(states[key] == "running" for key in targets):
        return "requested"
    return "stopped"


class WorkspaceActivity(BaseModel):
    count: int
    last_tool: str


class ExecutionStep(BaseModel):
    workspace_activity: WorkspaceActivity | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    node: str
    agent: str
    executor_ack: str = Field(default="", exclude_if=lambda v: not v)
    expert_name: str = Field(default="", exclude_if=lambda name: not name)
    role: str = Field(default="", exclude_if=lambda role: not role)
    status: str
    runner: str = ""
    model: str = ""
    session_id: str = ""
    effort: str = ""
    assignment: str = ""
    error: str = ""
    after: list[int] = Field(default_factory=list, exclude_if=lambda x: not x)
    feedback: str = Field(default="", exclude_if=lambda x: not x)


def execution_steps(
    goal: Goal,
    snap: Snapshot,
    db: DatabasePool,
    activity: dict[str, tuple[int, str]],
    *,
    request: str,
) -> list[ExecutionStep]:
    if goal.revoked or not goal.plan.personal_chat:
        return []
    with db.connect() as conn:
        outputs = control_outputs(snap, conn)
        replies = {
            (row["message_id"], row["speaker_id"])
            for row in conn.execute(
                "SELECT message_id, speaker_id FROM control_messages WHERE run_id=? AND content<>''",
                (snap.run_id,),
            ).fetchall()
        }
    nodes = {n.node_id: n for n in resolve_nodes(goal.plan, snap, outputs) if n.kind == "Agent"}
    experts = {r.agent_id: r.name for r in goal.plan.experts}
    result = []
    for step in snap.steps:
        node = nodes.get(step.node_id)
        if (
            not node
            or step.generation != snap.generation
            or step.requirements_version != snap.requirements_version
        ):
            continue
        info = ExecutionStep(
            node=step.node_id,
            agent=node.agent,
            expert_name=experts.get(node.agent, ""),
            status=step.status,
            error=step.evidence if step.status == "failed" and step.evidence.isidentifier() else "",
            **(step.execution.model_dump() if step.execution else {}),
        )
        if snap.status == "running" and step.status == "running" and step.step_id in activity:
            count, tool = activity[step.step_id]
            info.workspace_activity = WorkspaceActivity(count=count, last_tool=tool)
        if info.expert_name:
            info.executor_ack = (
                "responded"
                if step.execution and (step.step_id, node.agent) in replies
                else "unconfirmed"
            )
        if isinstance(node, Assignment) and node.job:
            info.role = node.job.role
            info.after = node.job.after
            info.assignment = node.job.task
        # A single-expert binding also copies up to 800 characters of its
        # input. Keep that projection consistent with the owner's request.
        if request and goal.plan.strategy == "single":
            original = goal.plan.original_text or goal.plan.intent.goal
            if request != original and info.assignment == original[:800]:
                info.assignment = request
        if step.node_id in REVIEWS and step.node_id in outputs:
            verdict = review(outputs[step.node_id])
            info.feedback = verdict.fixed_gap or verdict.summary
        result.append(info)
    return result


def result_excerpt(db: DatabasePool, view: RemoteSnapshot, *, merged: bool = False) -> str | None:
    """Only expose the present revision's finished draft, not chat or tool logs."""
    delivery_ready = any(
        p.kind == "delivery" and p.requirements_version == view.requirements_version
        for p in view.pending
    )
    if view.status != "completed" and not (view.status == "waiting" and delivery_ready):
        return None
    ready = {
        step.step_id
        for step in view.steps
        if step.status == "completed"
        and step.generation == view.generation
        and step.requirements_version == view.requirements_version
        and (
            step.node_id in {"synthesis", "revision"}
            or (not merged and step.node_id.startswith("draft-"))
        )
    }
    if not ready:
        return None
    placeholders = ", ".join("?" for _ in ready)
    with db.connect() as conn:
        row = conn.execute(
            f"""SELECT SUBSTR(content, 1, 601) AS excerpt FROM control_messages
                WHERE run_id=? AND message_id IN ({placeholders})
                ORDER BY id DESC LIMIT 1""",
            (view.run_id, *sorted(ready)),
        ).fetchone()
    text = row["excerpt"].strip() if row is not None else ""
    return (text[:597].rstrip() + "…" if len(text) > 600 else text) or None
