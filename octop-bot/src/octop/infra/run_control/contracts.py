"""v1 computer-owned command, execution and stream contracts. Times are Unix seconds."""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from octop.infra.utils.ulid import new_ulid

Identifier = Annotated[str, StringConstraints(min_length=1, max_length=256, pattern=r"\S")]
PendingKind = Literal["prototype", "decision", "execution", "delivery"]
CommandKind = Literal[
    "stop",
    "pause",
    "resume",
    "append",
    "reply",
    "reject",
    "confirm_prototype",
    "confirm_decision",
    "authorize_execution",
    "accept_delivery",
]
RunStatus = Literal[
    "accepted",
    "running",
    "waiting",
    "paused",
    "stopping",
    "stop_unconfirmed",
    "stopped",
    "completed",
    "failed",
]
Outcome = Literal["completed", "cancelled", "failed", "unknown"]


class ControlError(Exception):
    """Machine code to be mapped by the transport to a localized error."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


class Principal(BaseModel):
    """From the authenticated connection only. Empty device_id denotes the computer."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    user_id: int = Field(gt=0)
    computer_id: Identifier
    device_id: str = Field(default="", max_length=256)


Authorize = Callable[[Principal, str, str, str], bool]


class Target(BaseModel):
    target_type: Identifier
    target_id: Identifier
    run_id: Identifier


class Command(Target):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    command_id: Identifier
    kind: CommandKind
    generation: int = Field(ge=1)
    requirements_version: int | None = Field(default=None, ge=1)
    text: str = Field(default="", max_length=65536)
    question_id: str = Field(default="", max_length=256, exclude_if=lambda x: not x)
    pending_id: str = ""
    revision: int | None = Field(default=None, ge=1)
    seat_id: str = ""
    # An empty list must preserve pre-review command digests on retries.
    reviewed_appends: list[Identifier] = Field(default_factory=list, exclude_if=lambda x: not x)


class RunVersion(Target):
    generation: int = 1
    requirements_version: int = 1
    status: RunStatus = "accepted"


class Receipt(RunVersion):
    command_id: Identifier
    kind: str
    received_at: int
    seq: int


class Message(BaseModel):
    message_id: Identifier
    speaker_id: Identifier
    text: str


class Pending(BaseModel):
    pending_id: Identifier = Field(default_factory=new_ulid)
    kind: PendingKind = "prototype"
    seat_id: Identifier = "owner"
    revision: int = Field(default=1, ge=1)
    summary: str = Field(min_length=1)
    assignee_id: int = Field(gt=0)
    expires_at: int = 0
    node_id: str = ""
    requirements_version: int = 1
    confirmed_at: int = 0


class Rejection(Pending):
    """A denial stays in history even if the device that sent it is later removed."""

    rejected_at: int
    generation: int
    command_id: Identifier


class ExecutionBinding(BaseModel):
    runner: Identifier
    model: Identifier
    session_id: str = Field(default="", max_length=256)
    effort: str = Field(default="", max_length=64)
    assignment: str = Field(default="", max_length=800)


class Step(BaseModel):
    execution: ExecutionBinding | None = Field(default=None, exclude_if=lambda v: v is None)
    step_id: Identifier
    node_id: Identifier
    status: Literal["claimed", "running", "completed", "failed", "cancelled", "unknown"]
    generation: int
    requirements_version: int
    action: Identifier
    operation_id: Identifier
    started_at: int = 0
    finished_at: int = 0
    evidence: str = ""
    claim_id: str = ""
    lease_until: int = 0


class Append(BaseModel):
    interrupt_targets: list[str] | None = Field(default=None, exclude_if=lambda x: x is None)
    materials: str = Field(default="", exclude_if=lambda x: not x)
    question: str = Field(default="", exclude_if=lambda x: not x)
    command_id: Identifier
    text: str
    requirements_version: int
    applied_step_id: str = ""


class StreamVersion(RunVersion):
    stream_id: Identifier
    epoch: int = 1


class ExpertQuestion(BaseModel):
    id: str = Field(default_factory=new_ulid)
    text: str
    step_id: str
    agent_id: str
    owner: int
    expires_at: int
    generation: int
    requirements_version: int


class Snapshot(StreamVersion):
    question: ExpertQuestion | None = Field(default=None, exclude_if=lambda x: x is None)
    review_required: bool = False
    review_append_ids: list[Identifier] = Field(default_factory=list)
    through_seq: int = 0
    messages: list[Message] = Field(default_factory=list)
    pending: list[Pending] = Field(default_factory=list)
    confirmations: list[Pending] = Field(default_factory=list)
    rejections: list[Rejection] = Field(default_factory=list)
    appends: list[Append] = Field(default_factory=list)
    steps: list[Step] = Field(default_factory=list)

    @property
    def rejected(self) -> bool:
        return any(
            item.requirements_version == self.requirements_version for item in self.rejections
        )


class Event(StreamVersion):
    seq: int
    kind: str
    occurred_at: int
    command_id: str = ""
    step_id: str = ""
    pending: Pending | None = None
    message_id: str = ""
    speaker_id: str = ""
    offset: int = 0
    delta: str = ""
    reviewed_appends: list[Identifier] = Field(default_factory=list, exclude_if=lambda x: not x)
