"""Resolve version-bound execution evidence for personal task cards."""

from pydantic import BaseModel, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import Snapshot

from .adaptive import REVIEWS, Assignment, control_outputs, resolve_nodes, review
from .goals import Goal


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


class ExecutionStep(BaseModel):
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


def execution_steps(goal: Goal, snap: Snapshot, db: DatabasePool) -> list[ExecutionStep]:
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
        if step.node_id in REVIEWS and step.node_id in outputs:
            verdict = review(outputs[step.node_id])
            info.feedback = verdict.fixed_gap or verdict.summary
        result.append(info)
    return result
