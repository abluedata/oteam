"""Public run projections. Worker leases and internal action evidence stay on the computer."""

from __future__ import annotations

from pydantic import BaseModel

from octop.infra.organization.policy import RULE_NODE
from octop.infra.remote_access.contracts import Payload, ScopedRequest, TargetType
from octop.infra.remote_access.devices import denied


class RemoteTarget(BaseModel):
    parent_task_id: str | None = None
    is_follow_up: bool | None = None
    target_type: TargetType
    target_id: str
    title: str
    run_id: str | None = None
    status: str
    capabilities: list[str]
    updated_at: str | int | None = None
    pending_count: int | None = None


class RemoteTargetList(BaseModel):
    items: list[RemoteTarget]


class RemoteRun(BaseModel):
    target_type: TargetType
    target_id: str
    run_id: str
    generation: int
    requirements_version: int
    status: str


class RemoteReceipt(RemoteRun):
    command_id: str
    kind: str
    received_at: int
    seq: int | None = None


class RemoteLookup(BaseModel):
    receipt: RemoteReceipt | None


class RemoteMessage(BaseModel):
    message_id: str
    speaker_id: str
    text: str


class RemoteStep(BaseModel):
    error: str | None = None
    step_id: str
    node_id: str
    status: str
    generation: int
    requirements_version: int
    started_at: int = 0
    finished_at: int = 0


class RemotePending(BaseModel):
    pending_id: str
    kind: str
    seat_id: str
    revision: int
    summary: str
    assignee_id: int
    expires_at: int
    node_id: str = ""
    requirements_version: int = 1
    confirmed_at: int = 0


class RemoteRejection(RemotePending):
    rejected_at: int
    generation: int
    command_id: str


class RemoteAppend(BaseModel):
    command_id: str
    text: str
    requirements_version: int
    applied_step_id: str = ""


class RemoteSnapshot(RemoteRun):
    server_timezone: str | None = None
    review_required: bool = False
    review_append_ids: list[str] = []
    stream_id: str
    epoch: int
    through_seq: int
    messages: list[RemoteMessage]
    steps: list[RemoteStep]
    pending: list[RemotePending]
    appends: list[RemoteAppend]
    confirmations: list[RemotePending] = []
    rejections: list[RemoteRejection] = []
    capabilities: list[str] | None = None


class RemoteEvent(RemoteRun):
    stream_id: str
    epoch: int
    seq: int
    kind: str
    message_id: str = ""
    speaker_id: str = ""
    offset: int = 0
    delta: str = ""
    command_id: str = ""
    step_id: str = ""
    occurred_at: int | None = None
    pending: RemotePending | None = None


class RemoteEvents(BaseModel):
    events: list[RemoteEvent]


def visible_rules(snapshot: Payload) -> tuple[str, ...]:
    """Only previously disclosed text needs checking before the next chunk."""
    return tuple(
        ticket["summary"]
        for key in ("pending", "confirmations")
        for ticket in snapshot.get(key, ())
        if ticket.get("node_id") == RULE_NODE and ticket.get("summary")
    )


def project(op: ScopedRequest, row: Payload, model: type[RemoteRun]) -> Payload:
    if (
        row.get("target_type") != op.target_type
        or row.get("target_id") != op.target_id
        or (op.run_id and row.get("run_id") != op.run_id)
    ):
        raise denied()
    return model.model_validate(row).model_dump(exclude_none=True)
