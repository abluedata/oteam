"""Small allowlist shared by the desktop HTTP adapter and the phone socket."""

from __future__ import annotations

from typing import Annotated, Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter, model_validator

from octop.infra.remote_access.devices import ACCOUNT, denied

type Payload = dict[str, Any]
type TargetType = Literal["team_task", "thread", "group", "assistant"]
type Identifier = Annotated[str, StringConstraints(min_length=1, max_length=256)]
type RunId = Annotated[str, StringConstraints(max_length=256)]


class RemoteRuns(Protocol):
    async def targets(self, user_id: int) -> Payload: ...
    async def authorize(
        self, user_id: int, target_type: str, target_id: str, run_id: str
    ) -> bool: ...
    async def rule_summaries(
        self, user_id: int, target_id: str, run_id: str
    ) -> tuple[str, ...]: ...
    async def snapshot(
        self, user_id: int, target_type: str, target_id: str, run_id: str
    ) -> Payload: ...
    async def events(
        self,
        user_id: int,
        target_type: str,
        target_id: str,
        run_id: str,
        after_seq: int,
        epoch: int,
    ) -> list[Payload]: ...
    async def command(
        self,
        user_id: int,
        device_id: str,
        target_type: str,
        target_id: str,
        run_id: str,
        command: Payload,
    ) -> Payload: ...
    async def lookup(
        self,
        user_id: int,
        device_id: str,
        target_type: str,
        target_id: str,
        run_id: str,
        command_id: str,
    ) -> Payload | None: ...


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class RemoteScope(Input):
    target_type: TargetType
    target_id: Identifier


class RemoteCommand(RemoteScope):
    reviewed_appends: list[Identifier] = Field(default_factory=list, max_length=512)
    command_id: Identifier
    kind: Literal[
        "start",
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
    run_id: RunId = ""
    generation: int | None = Field(None, ge=0)
    requirements_version: int | None = Field(None, ge=0)
    text: str = Field("", max_length=16000)
    pending_id: RunId = ""
    revision: int | None = Field(None, ge=0)
    seat_id: RunId = ""

    @model_validator(mode="after")
    def valid_target(self) -> RemoteCommand:
        if self.kind != "start" and (not self.run_id or self.generation is None):
            raise ValueError("missing_run")
        return self


class Claim(Input):
    type: Literal["claim"]
    code: str = Field(min_length=1, max_length=40)
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]
    public_key: Identifier
    signature: Identifier


class Authenticate(Input):
    type: Literal["authenticate"]
    device_id: Identifier
    signature: Identifier


class Ping(Input):
    type: Literal["ping"]
    request_id: Identifier
    run_id: RunId = ""


class ScopedRequest(RemoteScope):
    request_id: Identifier
    run_id: RunId = ""


class Read(ScopedRequest):
    type: Literal["snapshot", "unsubscribe"]
    run_id: Identifier


class Subscribe(ScopedRequest):
    type: Literal["subscribe"]
    run_id: Identifier
    after_seq: int = Field(ge=0, le=2**63 - 1)
    epoch: int = Field(ge=1, le=2**63 - 1)


class Lookup(ScopedRequest):
    type: Literal["lookup"]
    command_id: Identifier


class Submit(ScopedRequest):
    type: Literal["command"]
    command: RemoteCommand


handshake: TypeAdapter[Claim | Authenticate] = TypeAdapter(
    Annotated[Claim | Authenticate, Field(discriminator="type")]
)
request: TypeAdapter[Ping | Read | Subscribe | Lookup | Submit] = TypeAdapter(
    Annotated[Ping | Read | Subscribe | Lookup | Submit, Field(discriminator="type")]
)


async def verify_scope(runs: RemoteRuns, uid: int, scopes: list[dict[str, str]]) -> None:
    if scopes == [ACCOUNT]:
        return
    available = {
        (item["target_type"], item["target_id"]) for item in (await runs.targets(uid))["items"]
    }
    if any((scope["target_type"], scope["target_id"]) not in available for scope in scopes):
        raise denied()


async def authorize(runs: RemoteRuns, uid: int, typ: str, tid: str, rid: str) -> None:
    if not await runs.authorize(uid, typ, tid, rid):
        raise denied()


async def submit(runs: RemoteRuns, uid: int, did: str, command: RemoteCommand) -> Payload:
    typ, tid, rid = command.target_type, command.target_id, command.run_id
    await authorize(runs, uid, typ, tid, rid)
    return await runs.command(
        uid, did, typ, tid, rid, command.model_dump(exclude_unset=True, exclude_none=True)
    )
