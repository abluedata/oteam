"""OpenAPI models for the authenticated desktop interface."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from octop.infra.remote_access.contracts import Input, RemoteScope, TargetType


class RemotePairingRequest(Input):
    targets: list[RemoteScope] = Field(min_length=1, max_length=64)


class RemotePairing(BaseModel):
    code: str
    pairing_id: str
    expires_at: int


class RemoteApproval(Input):
    verification_code: str = Field(pattern=r"^[0-9]{6}$")


class RemoteDevice(BaseModel):
    device_id: str
    name: str
    verification_code: str
    status: Literal["pending", "approved", "revoked"]
    last_seen_at: int | None
    targets: list[RemoteScope]


class RemoteDevices(BaseModel):
    devices: list[RemoteDevice]


class RemoteOk(BaseModel):
    ok: Literal[True] = True


class RemoteTarget(BaseModel):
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


class RemoteLookup(BaseModel):
    receipt: RemoteReceipt | None


class RemoteSnapshot(RemoteRun):
    stream_id: str
    epoch: int
    through_seq: int
    messages: list[dict[str, Any]]
    steps: list[dict[str, Any]]
    pending: list[dict[str, Any]]
    appends: list[dict[str, Any]]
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


class RemoteEvents(BaseModel):
    events: list[RemoteEvent]
