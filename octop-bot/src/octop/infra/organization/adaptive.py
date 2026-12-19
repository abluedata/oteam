"""Compile a validated planner reply into the same steps on every wake and replay."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.bot_groups.ai_team_domain.review_contract import CodeReview, structured_result
from octop.infra.run_control import ControlError, Snapshot

from .personal_routing import External, TaskOptions, assignments, code_task
from .routing import Node, Plan, flatten

REVIEWS = {"code-review", "recheck"}


class Job(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    role: Literal["executor", "checker"]
    task: str = Field(min_length=1, max_length=800)
    after: list[int] = Field(default_factory=list, max_length=4)
    runner: Literal["auto", "antigravity", "codex"] = "auto"


class Breakdown(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    tasks: list[Job] = Field(min_length=1, max_length=5)
    review_code: bool = False


class Assignment(Node):
    job: Job | None = None
    inputs: tuple[str, ...] = ()


def breakdown(text: str, options: TaskOptions) -> Breakdown:
    try:
        raw = structured_result(text)
        if isinstance(raw, dict) and set(raw) == {"ai-executor", "ai-checker"}:
            # A running v1 planner can finish after the server has upgraded.
            old = assignments(text)
            return Breakdown(
                tasks=[
                    Job(role="executor", task=old["ai-executor"]),
                    Job(role="checker", task=old["ai-checker"]),
                ]
            )
        plan = Breakdown.model_validate(raw)
        if options.collaboration == "team" and len(plan.tasks) < 2:
            raise ValueError("team needs two jobs")
        seen = set()
        for number, job in enumerate(plan.tasks, 1):
            if (
                job.task in seen
                or len(set(job.after)) != len(job.after)
                or any(not 1 <= i < number for i in job.after)
            ):
                raise ValueError("invalid dependency or duplicate job")
            if job.runner != "auto" and job.runner not in options.external:
                raise ValueError("runner outside user choice")
            seen.add(job.task)
        return plan
    except ValueError as exc:
        raise ControlError("invalid_decomposition") from exc


def review(text: str) -> CodeReview:
    try:
        result = CodeReview.model_validate(structured_result(text))
        if result.executor is not None:
            raise ValueError("personal review cannot change assignee")
        return result
    except ValueError as exc:
        raise ControlError("invalid_review") from exc


def validate_output(plan: Plan, node_id: str, text: str) -> None:
    if node_id == "decompose":
        if "adaptive_decomposition" in plan.reasons and plan.execution:
            breakdown(text, plan.execution)
        else:
            assignments(text)
    if node_id in REVIEWS:
        checked = review(text)
        if node_id == "recheck" and checked.verdict != "passed":
            raise ControlError("review_unresolved")


def control_outputs(snap: Snapshot, conn: Any = None) -> dict[str, str]:
    """Projections only need decisions, never the entire transcript."""
    keys = {
        s.step_id: s.node_id
        for s in snap.steps
        if s.requirements_version == snap.requirements_version
        and s.generation == snap.generation
        and s.node_id in {"decompose", *REVIEWS}
        and (
            s.status == "completed" or (s.status == "failed" and s.evidence == "review_unresolved")
        )
    }
    if not keys:
        return {}
    if conn is None:
        return {keys[m.message_id]: m.text for m in snap.messages if m.message_id in keys}
    placeholders = ", ".join("?" for _ in keys)
    rows = conn.execute(
        f"SELECT message_id,content FROM control_messages WHERE run_id=? AND message_id IN ({placeholders})",
        (snap.run_id, *keys),
    ).fetchall()
    return {keys[r["message_id"]]: r["content"] for r in rows}


def resolve_nodes(plan: Plan, snap: Snapshot, outputs: dict[str, str] | None = None) -> list[Node]:
    nodes = flatten(plan)
    if not plan.personal_chat or not plan.execution or "adaptive_decomposition" not in plan.reasons:
        return nodes
    if outputs is None:
        outputs = control_outputs(snap)
    # Only the server creates IDs, actions, roles and terminal steps.
    start = [n for n in nodes if n.node_id in {"goal", "decompose"}]
    if "decompose" not in outputs:
        if any(
            s.node_id == "decompose"
            and s.status == "completed"
            and s.generation == snap.generation
            and s.requirements_version == snap.requirements_version
            for s in snap.steps
        ):
            raise ControlError("incomplete_output")
        return start
    work = breakdown(outputs["decompose"], plan.execution)
    for step in snap.steps:
        if (
            step.node_id in REVIEWS
            and step.generation == snap.generation
            and step.requirements_version == snap.requirements_version
            and step.status == "completed"
        ):
            validate_output(plan, step.node_id, outputs.get(step.node_id, ""))
    for i, job in enumerate(work.tasks):
        start.append(
            Assignment(
                node_id=f"draft-{i}",
                kind="Agent",
                action="draft",
                agent="ai-" + job.role,
                job=job,
                inputs=tuple(f"draft-{j - 1}" for j in job.after),
            )
        )
    start.append(
        Assignment(
            node_id="synthesis",
            kind="Agent",
            action="draft",
            agent="ai-planner",
            inputs=tuple(f"draft-{i}" for i in range(len(work.tasks))),
        )
    )
    if work.review_code or code_task(
        "\n".join([plan.intent.goal, *(a.text for a in snap.appends)])
    ):
        start.append(
            Assignment(
                node_id="code-review",
                kind="Agent",
                action="draft",
                agent="ai-checker",
                inputs=("synthesis",),
            )
        )
        if "code-review" in outputs and review(outputs["code-review"]).verdict == "needs_fix":
            start.extend(
                [
                    Assignment(
                        node_id="revision",
                        kind="Agent",
                        action="draft",
                        agent="ai-executor",
                        inputs=("synthesis", "code-review"),
                    ),
                    Assignment(
                        node_id="recheck",
                        kind="Agent",
                        action="draft",
                        agent="ai-checker",
                        inputs=("code-review", "revision"),
                    ),
                ]
            )
    return [*start, *(n for n in nodes if n.kind != "Agent" and n.kind != "Goal")]


def preferred_runner(node: Node) -> External | None:
    if isinstance(node, Assignment) and node.job and node.job.runner != "auto":
        return node.job.runner
    return None
