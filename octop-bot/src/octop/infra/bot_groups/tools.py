"""Tools a member gets in group turns. They act only on the turn the scheduler registered."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any, Literal

from langchain_core.tools import StructuredTool
from langgraph.config import get_config
from pydantic import BaseModel, Field, ValidationError

from octop.infra.bot_groups.calls import MAX_DEPTH, MAX_OPEN_CALLS, current_turn, waits_on
from octop.infra.bot_groups.goal import (
    MAX_REWRITES,
    Check,
    Deliverable,
    Goal,
    GoalRevision,
    GoalStage,
    GoalTask,
    draft_issues,
)

if TYPE_CHECKING:
    from octop.infra.db.repos.bot_groups import BotGroupRepo

DELEGATE_DESCRIPTION = """Hand work to another member of this group chat. They work on it \
in this group and you are woken with their result; several calls in one reply run in \
parallel. Writing @Name in your reply does not notify anyone: use this tool.

member: the member's name or id. task: what to do, complete on its own (the member sees \
this and the group context, not your reasoning). expect: what to hand back, e.g. "a table \
of 5 competitors with prices". After calling it, end your reply briefly; do not wait."""

GOAL_DESCRIPTION = """Read or change this group's Goal. Only the group administrator may \
change it; others may only `show`.

action:
- show: the Goal with each task's status and check results.
- propose: save `plan` as a draft for the owner to review and start. Each task names its \
assignee, the files it delivers (paths inside the Goal folder) and at least one check the \
program can run on every file (exists, opens, sections, table_columns); add `manual` items \
for what only you can judge and `review` (with reviewer_id, not the assignee) when another \
member should review. Refused plans come back with problem codes to fix.
- accept_stage: the current stage passed; `evidence` says what you verified.
- rework: send `task_id` back to its assignee with `reason`.
- complete: every stage passed; `summary` for the owner, checked against the criteria.
- wait_user: you need the owner's decision; then ask them in your reply.
- revise: while the Goal runs, replace the stages that have not passed with `plan.stages` \
and say why (`reason`). The Goal pauses until the owner accepts the change."""

REVIEW_DESCRIPTION = """Record your review of the Goal task you were asked to review: \
verdict pass or fail, and for fail 1-10 concrete failures the assignee must fix."""

TASK_MAX = 4000
EXPECT_MAX = 500


def _thread_id() -> str:
    try:
        return str((get_config().get("configurable") or {}).get("thread_id") or "")
    except RuntimeError:  # outside a graph run
        return ""


def resolve_member(names: dict[str, str], member: str) -> str | None:
    wanted = member.strip().removeprefix("@").strip().casefold()
    if not wanted:
        return None
    if member.strip().removeprefix("@").strip() in names:
        return member.strip().removeprefix("@").strip()
    matches = [key for key, name in names.items() if name.casefold() == wanted]
    return matches[0] if len(matches) == 1 else None


def group_tools(repo: BotGroupRepo) -> list[StructuredTool]:
    def group_delegate(member: str, task: str, expect: str = "") -> str:
        context = current_turn(_thread_id())
        if context is None:
            return "Refused: group_delegate works only in a group chat turn."
        if not context.may_delegate:
            return (
                "Refused: during a Goal stage the system assigns the work. "
                "Finish your part yourself and reply with the result."
            )
        target = resolve_member(context.names, member)
        if target is None:
            roster = ", ".join(f"{name} ({key})" for key, name in context.names.items())
            return f"Refused: '{member}' is not a member of this group. Members: {roster}."
        if target == context.agent_id:
            return "Refused: you cannot hand work to yourself."
        task = task.strip()
        if not task:
            return "Refused: describe the task."
        if len(task) > TASK_MAX or len(expect) > EXPECT_MAX:
            return f"Refused: keep task under {TASK_MAX} and expect under {EXPECT_MAX} characters."
        depth = context.depth + 1
        if depth > MAX_DEPTH:
            return (
                "Refused: this work was already handed down twice. "
                "Do it yourself and reply with the result."
            )
        open_calls = repo.open_calls(context.group_id)
        if waits_on(open_calls, target, context.agent_id):
            return (
                f"Refused: {context.names[target]} is waiting for your result. "
                f"Give the result in your reply instead of handing it back to them."
            )
        if len(open_calls) >= MAX_OPEN_CALLS:
            return (
                f"Refused: {MAX_OPEN_CALLS} hand-offs are already open in this group. "
                "Wait for results or do the work yourself."
            )
        call_id = repo.add_call(
            context.group_id,
            context.request_id,
            context.token,
            batch_id=context.batch_id,
            kind="delegate",
            from_agent=context.agent_id,
            to_agent=target,
            parent_call_id=context.serving_call_id,
            depth=depth,
            task=task,
            expect=expect.strip(),
        )
        if call_id is None:
            return "Refused: this group turn has ended."
        return (
            f"Handed to {context.names[target]} (call {call_id}). End your reply now; "
            "you will be woken with the results."
        )

    return [
        StructuredTool.from_function(
            func=group_delegate, name="group_delegate", description=DELEGATE_DESCRIPTION
        ),
        *goal_tools(repo),
    ]


class PlanTask(BaseModel):
    id: str = Field(description="Short key, unique in the plan: letters, digits, _ or -.")
    assignee: str = Field(description="Member name or id who does the task.")
    task: str = Field(description="What to do, complete on its own.")
    deliverables: list[Deliverable] = Field(default_factory=list)
    checks: list[Check]
    max_fix_rounds: int = Field(default=2, ge=0, le=2)


class PlanStage(BaseModel):
    id: str
    title: str
    tasks: list[PlanTask]


class Plan(BaseModel):
    title: str
    criteria: str = Field(description="How to tell the whole Goal is done.")
    constraints: list[str] = Field(default_factory=list)
    stages: list[PlanStage]


class GoalArgs(BaseModel):
    action: Literal["show", "propose", "accept_stage", "rework", "complete", "wait_user", "revise"]
    plan: Plan | None = None
    evidence: str = ""
    task_id: str = ""
    reason: str = ""
    summary: str = ""


class ReviewArgs(BaseModel):
    task_id: str
    verdict: Literal["pass", "fail"]
    failures: list[str] = Field(default_factory=list, max_length=10)


_REFUSED: dict[tuple[str, str], int] = {}


def _issues_of(error: ValidationError) -> list[str]:
    return [
        f"invalid at {'.'.join(str(p) for p in item['loc'])}: {item['msg']}"
        for item in error.errors()[:10]
    ]


def stages_of(context: Any, stages: list[PlanStage]) -> list[GoalStage]:
    """Plan stages as Goal stages, with member names resolved to ids."""

    def person(value: str | None) -> str | None:
        return resolve_member(context.names, value) or value if value else value

    return [
        GoalStage(
            id=stage.id,
            title=stage.title,
            tasks=[
                GoalTask(
                    id=task.id,
                    assignee_id=person(task.assignee),
                    task=task.task,
                    deliverables=task.deliverables,
                    checks=[
                        c.model_copy(update={"reviewer_id": person(c.reviewer_id)})
                        for c in task.checks
                    ],
                    max_fix_rounds=task.max_fix_rounds,
                )
                for task in stage.tasks
            ],
        )
        for stage in stages
    ]


def goal_tools(repo: BotGroupRepo) -> list[StructuredTool]:
    def load(context: Any) -> tuple[str | None, Goal | None]:
        row = repo.get(context.group_id, context.owner_id)
        raw = row["goal"] if row else None
        return raw, Goal.model_validate_json(raw) if raw else None

    def save(context: Any, previous: str | None, goal: Goal) -> bool:
        return repo.set_goal(context.group_id, context.owner_id, goal.model_dump_json(), previous)

    def propose(context: Any, raw: str | None, current: Goal | None, plan: Plan) -> str:
        if current is not None and current.status in {"active", "paused", "waiting_user"}:
            return "Refused: a Goal is running. Finish it, or ask the owner to stop it first."
        key = (context.group_id, context.request_id)
        try:
            goal = Goal(
                title=plan.title,
                criteria=plan.criteria,
                constraints=plan.constraints,
                stages=stages_of(context, plan.stages),
            )
            issues = draft_issues(goal, list(context.names))
        except ValidationError as error:
            issues = _issues_of(error)
        if issues:
            _REFUSED[key] = _REFUSED.get(key, 0) + 1
            if _REFUSED[key] > MAX_REWRITES:
                return (
                    "Refused again. Stop proposing; tell the owner these problems and ask how "
                    "to proceed:\n" + "\n".join(issues)
                )
            return "Refused, fix and propose again:\n" + "\n".join(issues)
        _REFUSED.pop(key, None)
        if current is not None and current.status == "draft":
            goal.goal_id = current.goal_id
        if not save(context, raw, goal):
            return "Refused: the Goal changed meanwhile. Call show and try again."
        return (
            "Saved as a draft. The owner sees the plan with its checks and must click Start; "
            "summarize it briefly and ask them to review it. Do not start the work yourself."
        )

    def revise(
        context: Any, raw: str | None, goal: Goal | None, plan: Plan | None, reason: str
    ) -> str:
        if goal is None or goal.status not in {"active", "paused", "waiting_user"}:
            return "Refused: only a running Goal can be revised."
        if plan is None or not plan.stages or not reason.strip():
            return "Refused: revise needs plan.stages (the stages still to do) and a reason."
        kept = [s for s in goal.stages if s.status == "passed"]
        try:
            stages = stages_of(context, plan.stages)
            proposal = goal.model_copy(update={"stages": [*kept, *stages], "status": "draft"})
            issues = draft_issues(Goal.model_validate(proposal.model_dump()), list(context.names))
            revision = GoalRevision(reason=reason.strip()[:300], stages=stages)
        except ValidationError as error:
            issues = _issues_of(error)
        if issues:
            return "Refused, fix and revise again:\n" + "\n".join(issues)
        goal.revision, goal.status = revision, "paused"
        if not save(context, raw, goal):
            return "Refused: the Goal changed meanwhile. Call show and try again."
        return (
            "The Goal is paused until the owner accepts your change. Explain the change and "
            "why in your reply; do not continue the work meanwhile."
        )

    def group_goal(
        action: str,
        plan: Plan | None = None,
        evidence: str = "",
        task_id: str = "",
        reason: str = "",
        summary: str = "",
    ) -> str:
        context = current_turn(_thread_id())
        if context is None:
            return "Refused: group_goal works only in a group chat turn."
        raw, goal = load(context)
        if action == "show":
            return goal.model_dump_json() if goal else "This group has no Goal."
        if context.agent_id != context.admin_id:
            return "Refused: only the group administrator changes the Goal."
        if action == "propose":
            if plan is None:
                return "Refused: propose needs a plan."
            return propose(context, raw, goal, plan)
        if action == "revise":
            return revise(context, raw, goal, plan, reason)
        if goal is None or goal.status != "active":
            return "Refused: there is no active Goal."
        stage = goal.current()
        if action == "accept_stage":
            if stage is None or stage.status != "review":
                return (
                    "Refused: the current stage is not ready for acceptance; its tasks are "
                    "still running or blocked."
                )
            if not evidence.strip():
                return "Refused: say what you verified (evidence)."
            stage.status, stage.evidence = "passed", evidence.strip()[:8000]
        elif action == "rework":
            found = goal.task(task_id)
            if stage is None or found is None or found[0].id != stage.id:
                return "Refused: rework a task of the current stage (task_id)."
            if not reason.strip():
                return "Refused: say what the assignee must change (reason)."
            task = found[1]
            task.status, task.fix_rounds, task.verdict = "pending", 0, None
            task.failures = [reason.strip()[:500]]
            stage.status = "active"
        elif action == "complete":
            if stage is not None:
                return "Refused: not every stage has passed yet."
            if not summary.strip():
                return "Refused: write the summary for the owner."
            goal.status, goal.summary = "done", summary.strip()[:8000]
        elif action == "wait_user":
            goal.status = "waiting_user"
        else:
            return f"Refused: unknown action {action}."
        if not save(context, raw, goal):
            return "Refused: the Goal changed meanwhile. Call show and try again."
        return json.dumps({"saved": action, "status": goal.status}, ensure_ascii=False)

    def group_review(task_id: str, verdict: str, failures: list[str] | None = None) -> str:
        context = current_turn(_thread_id())
        if context is None or context.goal_review_task != task_id:
            return "Refused: you can only record a verdict on the task you were asked to review."
        raw, goal = load(context)
        found = goal.task(task_id) if goal else None
        if goal is None or found is None or found[1].status != "reviewing":
            return "Refused: that task is not waiting for a review."
        items = [f.strip()[:200] for f in failures or [] if f.strip()][:10]
        if verdict == "fail" and not items:
            return "Refused: list what the assignee must fix."
        found[1].verdict = "pass" if verdict == "pass" else "fail"
        if verdict == "fail":
            found[1].failures = items
        if not save(context, raw, goal):
            return "Refused: the Goal changed meanwhile. Try again."
        return f"Recorded {verdict}. End your reply with a short summary of the review."

    return [
        StructuredTool.from_function(
            func=group_goal, name="group_goal", description=GOAL_DESCRIPTION, args_schema=GoalArgs
        ),
        StructuredTool.from_function(
            func=group_review,
            name="group_review",
            description=REVIEW_DESCRIPTION,
            args_schema=ReviewArgs,
        ),
    ]
