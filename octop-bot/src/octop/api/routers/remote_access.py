"""Dashboard JWT management and a separate device-proof-only WebSocket."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from octop.api.deps import current_user, get_server
from octop.api.routers.remote_access_models import (
    RemoteApproval,
    RemoteDevices,
    RemoteOk,
    RemotePairing,
    RemotePairingRequest,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.remote_access.contracts import (
    Identifier,
    RemoteCommand,
    RemoteRuns,
    RunId,
    TargetType,
    authorize,
    submit,
    verify_scope,
)
from octop.infra.remote_access.devices import DeviceAccess
from octop.infra.remote_access.transport import allowed_origin, serve
from octop.infra.remote_access.views import (
    RemoteEvents,
    RemoteLookup,
    RemoteReceipt,
    RemoteSnapshot,
    RemoteTargetList,
)
from octop.infra.server import OctopServer
from octop.infra.users.identity import User

router = APIRouter()


def _devices(server: OctopServer = Depends(get_server)) -> DeviceAccess:
    if not server.services:
        raise OctopError(ErrorCode.SETUP_REQUIRED, "setup_required")
    return DeviceAccess(server.services.db)


def _runs(request: Request) -> RemoteRuns:
    runs: RemoteRuns | None = getattr(request.app.state, "remote_runs", None)
    if runs is None:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "remote_unavailable", status=503)
    return runs


async def _owner(response: Response, user: User = Depends(current_user)) -> int:
    response.headers["Cache-Control"] = "no-store"
    return user.id


Owner = Annotated[int, Depends(_owner)]
Devices = Annotated[DeviceAccess, Depends(_devices)]
Runs = Annotated[RemoteRuns, Depends(_runs)]


@router.post(
    "/pairings",
    response_model_exclude_none=True,
    summary="Invite one phone to selected conversations",
)
async def invite(
    body: RemotePairingRequest, uid: Owner, runs: Runs, devices: Devices
) -> RemotePairing:
    targets = [target.model_dump() for target in body.targets]
    await verify_scope(runs, uid, targets)
    return RemotePairing.model_validate(await asyncio.to_thread(devices.invite, uid, targets))


@router.delete("/pairings/{pairing_id}", summary="Cancel an unused or unapproved invitation")
async def cancel(pairing_id: Identifier, uid: Owner, devices: Devices) -> RemoteOk:
    await asyncio.to_thread(devices.cancel, uid, pairing_id)
    return RemoteOk()


@router.get("/devices", summary="List my paired and pending phones")
async def list_phones(uid: Owner, devices: Devices) -> RemoteDevices:
    return RemoteDevices.model_validate(
        {"devices": await asyncio.to_thread(devices.list_devices, uid)}
    )


@router.post(
    "/devices/{device_id}/approve", summary="Approve the phone whose verification code matches"
)
async def approve(
    device_id: Identifier, body: RemoteApproval, uid: Owner, runs: Runs, devices: Devices
) -> RemoteOk:
    targets = await asyncio.to_thread(devices.pending_scope, uid, device_id)
    await verify_scope(runs, uid, targets)
    await asyncio.to_thread(devices.approve, uid, device_id, body.verification_code)
    return RemoteOk()


@router.delete("/devices/{device_id}", summary="Revoke one phone and invalidate its active channel")
async def revoke(device_id: Identifier, uid: Owner, devices: Devices) -> RemoteOk:
    await asyncio.to_thread(devices.revoke, uid, device_id)
    return RemoteOk()


@router.get(
    "/targets", summary="List my permitted control targets", response_model_exclude_none=True
)
async def targets(uid: Owner, runs: Runs) -> RemoteTargetList:
    return RemoteTargetList.model_validate(await runs.targets(uid))


@router.get(
    "/runs/{run_id}",
    summary="Read a run with its committed event cursor",
    response_model_exclude_none=True,
)
async def snapshot(
    run_id: Identifier, target_type: TargetType, target_id: Identifier, uid: Owner, runs: Runs
) -> RemoteSnapshot:
    await authorize(runs, uid, target_type, target_id, run_id)
    return RemoteSnapshot.model_validate(await runs.snapshot(uid, target_type, target_id, run_id))


@router.get(
    "/runs/{run_id}/events", summary="Resume the ordered event stream from a committed cursor"
)
async def events(
    run_id: Identifier,
    target_type: TargetType,
    target_id: Identifier,
    uid: Owner,
    runs: Runs,
    after_seq: int = Query(0, ge=0, le=2**63 - 1),
    epoch: int = Query(1, ge=1, le=2**63 - 1),
) -> RemoteEvents:
    await authorize(runs, uid, target_type, target_id, run_id)
    result = await runs.events(uid, target_type, target_id, run_id, after_seq, epoch)
    return RemoteEvents.model_validate({"events": result})


@router.post("/commands", summary="Submit a run command from this desktop")
async def command(body: RemoteCommand, uid: Owner, runs: Runs) -> RemoteReceipt:
    return RemoteReceipt.model_validate(await submit(runs, uid, "", body))


@router.get("/commands/{command_id}", summary="Check receipt of a desktop command")
async def lookup(
    command_id: Identifier,
    target_type: TargetType,
    target_id: Identifier,
    uid: Owner,
    runs: Runs,
    run_id: RunId = "",
) -> RemoteLookup:
    await authorize(runs, uid, target_type, target_id, run_id)
    receipt = await runs.lookup(uid, "", target_type, target_id, run_id, command_id)
    return RemoteLookup.model_validate({"receipt": receipt})


@router.websocket("/connect")
async def connect(websocket: WebSocket) -> None:
    peer = websocket.client.host if websocket.client else ""
    server: OctopServer = websocket.app.state.octop_server
    runs: RemoteRuns | None = getattr(websocket.app.state, "remote_runs", None)
    if (
        not server.services
        or not server.user_manager
        or runs is None
        or websocket.query_params
        or len(websocket.headers.getlist("origin")) != 1
        or not allowed_origin(websocket.scope["scheme"], websocket.headers.get("origin", ""), peer)
    ):
        await websocket.close(code=1008)
        return
    await websocket.accept()

    async def receive() -> str:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(message["code"])
        text: str | None = message.get("text")
        if text is None:
            raise OctopError(ErrorCode.FORBIDDEN, "binary_frame", status=422)
        return text

    try:
        await serve(
            _devices(server),
            runs,
            peer,
            receive,
            websocket.send_text,
            path="loopback" if websocket.scope["scheme"] == "ws" else "direct",
        )
    except (WebSocketDisconnect, TimeoutError):
        pass
    finally:
        if websocket.application_state == WebSocketState.CONNECTED:
            with suppress(WebSocketDisconnect, RuntimeError):
                await websocket.close()
