"""Owner-scoped Octop Bot rooms and durable, evidence-based Goals."""

from __future__ import annotations

import json
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, Field, StringConstraints

from octop.infra.agents.bot_workspace import can_join_bot_group
from octop.infra.bot_groups.goal import Goal as Goal
from octop.infra.db.repos.agents import AgentRow
from octop.infra.db.repos.bot_groups import ImportedTimeline
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
ReplyMode = Literal["admin_first", "all_members"]
MAX_GROUP_MEMBERS = 64
DEFAULT_MAX_HOPS = 8


class Group(BaseModel):
    group_id: str
    name: str
    admin_id: str
    member_ids: list[str]
    reply_mode: ReplyMode
    max_hops: int = Field(
        default=DEFAULT_MAX_HOPS,
        ge=1,
        le=10,
        description="Member turns that hand-offs may start per owner message before pausing.",
    )
    group_kind: Literal["chat", "task"] = "chat"

    @classmethod
    def from_record(cls, row: dict[str, Any]) -> Self:
        kind = row.get("group_kind") or "chat"
        return cls.model_validate(
            {
                **row,
                "member_ids": json.loads(row["member_ids"]),
                "group_kind": kind if kind in ("chat", "task") else "chat",
            }
        )


class CallSummary(BaseModel):
    from_agent: str | None = Field(description="Member who handed this work over (None: Goal).")
    task: str = Field(description="The hand-off's task, shortened for display.")
    stage_number: int | None = Field(
        default=None, description="One-based Goal stage, for Goal work.", exclude=True
    )


class Message(BaseModel):
    message_id: str
    role: Literal["user", "assistant", "error", "event"]
    agent_id: str | None
    text: str
    created_at: int
    request_id: str
    thread_id: str | None = None
    attachment_paths: list[str] = Field(default_factory=list)
    is_wrap_up: bool = Field(
        default=False, description="Administrator's synthesis or stage review."
    )
    stage_number: int | None = Field(
        default=None, description="One-based Goal stage, when assigned."
    )
    event: str | None = Field(
        default=None,
        description="For role=event: limit, no_progress, stopped or continued.",
    )
    reply_to: CallSummary | None = Field(
        default=None, description="The hand-off this reply answers, when a member delegated it."
    )

    @classmethod
    def from_record(cls, row: dict[str, Any], calls: dict[str, CallSummary] | None = None) -> Self:
        # The scheduler persists the slot before delivering a reply, including on retries.
        slot = str(row["slot"])
        event = slot.split(":")[1] if slot.startswith("event:") else None
        reply_to = (
            (calls or {}).get(slot.removeprefix("call:")) if slot.startswith("call:") else None
        )
        stage = None
        if slot.startswith("stage-"):
            prefix, _, slot = slot.partition(":")
            index = prefix.removeprefix("stage-")
            if index.isdecimal():
                stage = int(index) + 1
        if reply_to is not None and reply_to.stage_number is not None:
            stage = reply_to.stage_number
        return cls.model_validate(
            {
                **row,
                "is_wrap_up": slot.startswith("wrap:"),
                "stage_number": stage,
                "event": event,
                "reply_to": reply_to,
            }
        )


def list_groups(services: SharedServices, user_id: int) -> list[Group]:
    return [
        Group.from_record(row) for row in services.repos.bot_group_repo.list_chat_by_owner(user_id)
    ]


def group_row(
    services: SharedServices,
    user_id: int,
    group_id: str,
    *,
    owner_only: bool = False,
) -> dict[str, Any]:
    row = services.repos.bot_group_repo.get(group_id, user_id)
    if row and not row.get("control_scope"):
        return row
    if not owner_only and row is None:
        candidate = services.repos.bot_group_repo.get_by_id(group_id)
        if (
            candidate
            and candidate.get("group_kind") == "task"
            and not candidate.get("control_scope")
        ):
            from octop.infra.bot_groups.ai_team_domain import same_team_user_ids

            team_id = str(candidate.get("user_group_id") or "") or None
            try:
                teammates = same_team_user_ids(services.db, user_id, team_id=team_id)
            except OctopError:
                teammates = set()
            if int(candidate["user_id"]) in teammates:
                return candidate
    raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)


def eligible_members(services: SharedServices, user_id: int, ids: list[str]) -> dict[str, AgentRow]:
    rows = {}
    for agent_id in ids:
        row = services.agent_repo.get(agent_id)
        if row is None or row.user_id != user_id or not can_join_bot_group(row):
            raise OctopError.localized(ErrorCode.TEAM_MEMBER_INVALID)
        rows[agent_id] = row
    return rows


def _roster(
    services: SharedServices, user_id: int, admin_id: str, member_ids: list[str]
) -> list[str]:
    members = list(dict.fromkeys([admin_id, *member_ids]))
    if len(members) > MAX_GROUP_MEMBERS:
        raise OctopError.localized(ErrorCode.TEAM_MEMBER_INVALID)
    eligible_members(services, user_id, members)
    return members


def create_group(
    services: SharedServices,
    user_id: int,
    *,
    name: str,
    admin_id: str,
    member_ids: list[str],
    reply_mode: ReplyMode = "admin_first",
    imported: ImportedTimeline | None = None,
) -> Group:
    members = _roster(services, user_id, admin_id, member_ids)
    group_id = services.repos.bot_group_repo.create(
        user_id, name, admin_id, members, reply_mode, imported=imported
    )
    return Group.from_record(group_row(services, user_id, group_id))


def update_group(
    services: SharedServices, user_id: int, group_id: str, changes: dict[str, Any]
) -> Group:
    row = group_row(services, user_id, group_id, owner_only=True)
    group = Group.model_validate({**Group.from_record(row).model_dump(), **changes})
    group.member_ids = _roster(services, user_id, group.admin_id, group.member_ids)
    services.repos.bot_group_repo.update(
        group_id,
        user_id,
        group.name,
        group.admin_id,
        group.member_ids,
        group.reply_mode,
        group.max_hops,
    )
    return group


def get_goal(services: SharedServices, user_id: int, group_id: str) -> Goal | None:
    raw = group_row(services, user_id, group_id)["goal"]
    return Goal.model_validate_json(raw) if raw else None


def set_goal(services: SharedServices, user_id: int, group_id: str, goal: Goal) -> Goal:
    row = group_row(services, user_id, group_id)
    members = Group.from_record(row).member_ids
    people = [
        person
        for stage in goal.stages
        for task in stage.tasks
        for person in (task.assignee_id, task.reviewer())
        if person is not None
    ]
    if any(person not in members for person in people):
        raise OctopError.localized(ErrorCode.TEAM_MEMBER_INVALID)
    if not services.repos.bot_group_repo.set_goal(
        group_id, user_id, goal.model_dump_json(), row["goal"]
    ):
        raise OctopError.localized(ErrorCode.THREAD_TURN_ACTIVE)
    return goal


def resolve_revision(
    services: SharedServices, user_id: int, group_id: str, *, accept: bool
) -> Goal:
    """Apply or drop the administrator's proposed change; an accepted change resumes."""
    row = group_row(services, user_id, group_id)
    goal = Goal.model_validate_json(row["goal"]) if row["goal"] else None
    if goal is None or goal.revision is None:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    if accept:
        kept = [stage for stage in goal.stages if stage.status == "passed"]
        goal.stages = [*kept, *goal.revision.stages]
        goal.status = "active"
    goal.revision = None
    return set_goal(services, user_id, group_id, Goal.model_validate(goal.model_dump()))


class GroupActivity(BaseModel):
    group_id: str
    unread_count: int = Field(description="Member replies after the owner last read the room.")
    last_message: Message | None = Field(
        default=None, description="Latest visible room message, for previews and notifications."
    )


def group_activity(services: SharedServices, user_id: int) -> list[GroupActivity]:
    return [
        GroupActivity(
            group_id=row["group_id"],
            unread_count=row["unread_count"],
            last_message=Message.from_record(row["last_message"]) if row["last_message"] else None,
        )
        for row in services.repos.bot_group_repo.activity(user_id)
    ]


def mark_group_read(services: SharedServices, user_id: int, group_id: str) -> None:
    group_row(services, user_id, group_id)
    services.repos.bot_group_repo.mark_read(group_id, user_id)


def list_messages(
    services: SharedServices,
    user_id: int,
    group_id: str,
    *,
    after_id: str | None = None,
    request_id: str | None = None,
) -> list[Message]:
    raw_goal = group_row(services, user_id, group_id)["goal"]
    repo = services.repos.bot_group_repo
    stages = (
        {
            task.id: (index + 1, task.task)
            for index, stage in enumerate(Goal.model_validate_json(raw_goal).stages)
            for task in stage.tasks
        }
        if raw_goal
        else {}
    )
    calls = {}
    for c in repo.calls(group_id, request_id):
        stage_number, goal_task = stages.get(c["goal_task_id"] or "", (None, None))
        calls[c["call_id"]] = CallSummary(
            from_agent=c["from_agent"],
            task=(goal_task or c["task"])[:160],
            stage_number=stage_number,
        )
    return [
        Message.from_record(row, calls)
        for row in repo.messages(group_id, after_id=after_id, request_id=request_id)
    ]
