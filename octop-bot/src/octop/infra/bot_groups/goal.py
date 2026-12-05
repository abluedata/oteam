"""Group Goals (v2): stages in order, parallel tasks with deliverables and checks.

A stage passes when each of its tasks passed its program checks (and review, when it has
one) and the administrator accepted the stage with evidence. The program runs the checks;
the model only states the plan, does the work and judges ``manual`` items.
"""

from __future__ import annotations

import unicodedata
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, Field, StringConstraints, model_validator

from octop.infra.utils.ulid import new_ulid

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Key = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,40}$")]
Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]

GoalStatus = Literal["draft", "active", "paused", "waiting_user", "done", "stopped"]
StageStatus = Literal["pending", "active", "review", "passed"]
TaskStatus = Literal["pending", "working", "fixing", "blocked", "reviewing", "passed"]
CheckKind = Literal["exists", "opens", "sections", "table_columns", "manual", "review"]
FileKind = Literal["md", "docx", "xlsx", "pptx", "csv", "any"]

AUTOMATIC = frozenset({"exists", "opens", "sections", "table_columns"})
# Which file kinds a content check can read; other checks read any file.
CHECK_KINDS: dict[str, frozenset[str]] = {
    "sections": frozenset({"md", "docx"}),
    "table_columns": frozenset({"md", "csv", "xlsx"}),
}
MAX_STAGES = 10
MAX_TASKS = 6
MAX_GOAL_JSON = 32_000
# Times a proposal may be refused before the administrator must ask the owner instead.
MAX_REWRITES = 2


class Deliverable(BaseModel):
    id: Key
    path: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    kind: FileKind = "any"
    sections: list[Label] | None = Field(default=None, max_length=20)

    def file_kind(self) -> str:
        if self.kind != "any":
            return self.kind
        return self.path.rsplit(".", 1)[-1].lower() if "." in self.path else ""


class Check(BaseModel):
    id: Key
    kind: CheckKind
    deliverable: Key | None = None
    columns: list[Label] | None = Field(default=None, max_length=20)
    text: Line | None = None
    reviewer_id: str | None = None


class CheckResult(BaseModel):
    check_id: str
    passed: bool | None = Field(description="None while a manual item or review is pending.")
    detail: str = Field(default="", max_length=500)


class GoalTask(BaseModel):
    id: Key
    assignee_id: str | None = Field(default=None, description="None: the administrator.")
    task: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    deliverables: list[Deliverable] = Field(default_factory=list, max_length=5)
    checks: list[Check] = Field(min_length=1, max_length=10)
    max_fix_rounds: int = Field(default=2, ge=0, le=2)
    status: TaskStatus = "pending"
    fix_rounds: int = Field(default=0, ge=0)
    failures: list[str] = Field(default_factory=list, max_length=10)
    results: list[CheckResult] = Field(default_factory=list, max_length=20)
    result_message_ids: list[str] = Field(default_factory=list, max_length=20)
    verdict: Literal["pass", "fail"] | None = None

    def reviewer(self) -> str | None:
        return next((c.reviewer_id for c in self.checks if c.kind == "review"), None)


class GoalStage(BaseModel):
    id: Key
    title: Name
    status: StageStatus = "pending"
    evidence: str = Field(default="", max_length=8000)
    tasks: list[GoalTask] = Field(min_length=1, max_length=MAX_TASKS)


class GoalRevision(BaseModel):
    """A change the administrator proposed while the Goal ran; the owner confirms it."""

    reason: Line
    stages: list[GoalStage] = Field(min_length=1, max_length=MAX_STAGES)


class Goal(BaseModel):
    version: Literal[2] = 2
    goal_id: str = Field(default_factory=new_ulid, description="Names the Goal's file folder.")
    title: Name
    criteria: str = Field(default="", max_length=8000)
    constraints: list[Line] = Field(default_factory=list, max_length=20)
    status: GoalStatus = "draft"
    stages: list[GoalStage] = Field(default_factory=list, max_length=MAX_STAGES)
    summary: str = Field(default="", max_length=8000)
    revision: GoalRevision | None = None

    @model_validator(mode="before")
    @classmethod
    def upgrade_v1(cls, data: Any) -> Any:
        """A v1 Goal: stages with one assignee and free-text evidence, reviewed by hand."""
        if not isinstance(data, dict) or data.get("version") == 2:
            return data
        stages = []
        for index, stage in enumerate(data.get("stages") or []):
            if not isinstance(stage, dict) or "tasks" in stage:
                stages.append(stage)
                continue
            done = stage.get("status") == "done"
            key = f"s{index + 1}"
            stages.append(
                {
                    "id": key,
                    "title": stage.get("title"),
                    "status": {"done": "passed", "active": "active"}.get(
                        str(stage.get("status")), "pending"
                    ),
                    "evidence": stage.get("evidence") or "",
                    "tasks": [
                        {
                            "id": key + "t1",
                            "assignee_id": stage.get("assignee_id"),
                            "task": stage.get("title"),
                            "checks": [{"id": "review", "kind": "manual", "text": "Reviewed"}],
                            "status": "passed" if done else "pending",
                            "result_message_ids": [stage["evidence"]]
                            if done and stage.get("evidence")
                            else [],
                        }
                    ],
                }
            )
        return {**data, "version": 2, "stages": stages}

    @model_validator(mode="after")
    def check_progress(self) -> Self:
        if self.status != "draft" and (not self.criteria.strip() or not self.stages):
            raise ValueError("An active Goal needs acceptance criteria and stages.")
        if any(stage.status == "passed" and not stage.evidence.strip() for stage in self.stages):
            raise ValueError("Passed stages need evidence.")
        if self.status == "done" and any(stage.status != "passed" for stage in self.stages):
            raise ValueError("Every stage must pass before the Goal is done.")
        return self

    def folder(self) -> str:
        return f"goal/{self.goal_id}"

    def current(self) -> GoalStage | None:
        return next((s for s in self.stages if s.status != "passed"), None)

    def task(self, task_id: str) -> tuple[GoalStage, GoalTask] | None:
        for stage in self.stages:
            for task in stage.tasks:
                if task.id == task_id:
                    return stage, task
        return None


def _normal(path: str) -> str:
    return unicodedata.normalize("NFKC", path).casefold()


def _bad_path(path: str) -> bool:
    parts = path.replace("\\", "/").split("/")
    return (
        path.startswith(("/", "\\"))
        or ":" in path
        or any(ord(c) < 32 for c in path)
        or any(p in {"", ".", ".."} or p.startswith(".") for p in parts)
    )


def draft_issues(goal: Goal, members: list[str]) -> list[str]:
    """Problems in a proposed plan as ``code at location`` lines the administrator can fix."""
    issues: list[str] = []
    seen_ids: set[str] = set()
    paths: set[str] = set()

    def unique(key: str, where: str) -> None:
        if key in seen_ids:
            issues.append(f"duplicate_id at {where}: {key}")
        seen_ids.add(key)

    if len(goal.model_dump_json()) > MAX_GOAL_JSON:
        issues.append(f"too_large: the plan exceeds {MAX_GOAL_JSON // 1000} KB")
    if not goal.stages:
        issues.append("stages_missing: add at least one stage")
    for s_index, stage in enumerate(goal.stages, 1):
        unique(stage.id, f"stage {s_index}")
        for t_index, task in enumerate(stage.tasks, 1):
            where = f"stage {s_index} task {t_index}"
            unique(task.id, where)
            if task.assignee_id is not None and task.assignee_id not in members:
                issues.append(f"assignee_not_member at {where}: {task.assignee_id}")
            files = {d.id: d for d in task.deliverables}
            for deliverable in task.deliverables:
                spot = f"{where} deliverable {deliverable.id}"
                if len(files) != len(task.deliverables):
                    issues.append(f"duplicate_id at {spot}")
                if _bad_path(deliverable.path):
                    issues.append(f"deliverable_path_invalid at {spot}: {deliverable.path}")
                key = _normal(deliverable.path)
                if key in paths:
                    issues.append(f"deliverable_path_collision at {spot}: {deliverable.path}")
                paths.add(key)
                if not any(
                    c.kind in AUTOMATIC and c.deliverable == deliverable.id for c in task.checks
                ):
                    issues.append(f"automatic_check_required at {spot}")
            check_ids = [c.id for c in task.checks]
            if len(set(check_ids)) != len(check_ids):
                issues.append(f"duplicate_id at {where} checks")
            for check in task.checks:
                spot = f"{where} check {check.id}"
                if check.kind in AUTOMATIC:
                    target = files.get(check.deliverable or "")
                    if target is None:
                        issues.append(f"check_target_missing at {spot}")
                        continue
                    kinds = CHECK_KINDS.get(check.kind)
                    if kinds is not None and target.file_kind() not in kinds:
                        issues.append(
                            f"check_kind_mismatch at {spot}: {check.kind} cannot read "
                            f"{target.file_kind() or 'this file'}"
                        )
                    if check.kind == "sections" and not target.sections:
                        issues.append(f"sections_missing at {spot}: list the deliverable sections")
                    if check.kind == "table_columns" and not check.columns:
                        issues.append(f"columns_missing at {spot}")
                elif check.kind == "manual" and not check.text:
                    issues.append(f"manual_text_required at {spot}")
                elif check.kind == "review":
                    if check.reviewer_id is None or check.reviewer_id not in members:
                        issues.append(f"assignee_not_member at {spot}: reviewer")
                    elif check.reviewer_id == task.assignee_id:
                        issues.append(f"reviewer_is_assignee at {spot}")
    return issues


def member_turn_budget(goal: Goal) -> int:
    """Most member turns the Goal's tasks, fixes and reviews may take."""
    total = 0
    for stage in goal.stages:
        for task in stage.tasks:
            rounds = 1 + task.max_fix_rounds
            total += rounds * (2 if task.reviewer() else 1)
    return total


def model_call_estimate(goal: Goal) -> int:
    """Upper bound shown on the confirmation card: member turns plus the administrator's."""
    return member_turn_budget(goal) + 2 * len(goal.stages) + 1
