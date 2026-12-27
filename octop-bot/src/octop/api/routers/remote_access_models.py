"""OpenAPI models for the authenticated desktop interface."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from octop.infra.remote_access.contracts import Input, RemoteScope


class PersonalPhone(Input):
    target_type: Literal["account"]
    target_id: Literal["self"]


class RemotePairingRequest(Input):
    targets: list[RemoteScope | PersonalPhone] = Field(min_length=1, max_length=64)


class RemotePairing(BaseModel):
    code: str
    pairing_id: str
    device_id: str
    expires_at: int
    phone_origin: str | None = None
    phone_route: str | None = None


class PhoneCloudSetting(Input):
    enabled: bool


class PhoneCloudStatus(BaseModel):
    available: bool
    enabled: bool
    online: bool


class RemoteApproval(Input):
    verification_code: str = Field(pattern=r"^[0-9]{6}$")


class RemoteDevice(BaseModel):
    device_id: str
    name: str
    verification_code: str
    status: Literal["pending", "approved", "revoked"]
    last_seen_at: int | None
    targets: list[RemoteScope | PersonalPhone]


class RemoteDevices(BaseModel):
    devices: list[RemoteDevice]


class RemoteOk(BaseModel):
    ok: Literal[True] = True


class RemoteSpace(BaseModel):
    space_id: str
    name: str
    hostname: str
    platform: str
    kind: Literal["desktop", "server"] = "desktop"
    online: bool = True
    remote_ws_enabled: bool = False
    target_count: int = 0
    pending_count: int = 0
    ws_path: str = "/api/remote/connect"


class RemoteSpaces(BaseModel):
    spaces: list[RemoteSpace]


class RemoteSelfRegisterRequest(Input):
    name: str = Field(min_length=1, max_length=64)
    public_key: str = Field(min_length=32, max_length=512)
    targets: list[RemoteScope] | None = Field(default=None, max_length=64)


class RemoteSelfRegisterResponse(BaseModel):
    device_id: str
    name: str
    status: Literal["approved"] = "approved"
    space_id: str
    targets: list[RemoteScope]
