"""One device-bound channel. A slow reader only stalls its own bounded journal page."""

from __future__ import annotations

import asyncio
import json
import secrets
import time
from collections import deque
from collections.abc import Awaitable, Callable
from contextlib import suppress
from urllib.parse import urlsplit

from pydantic import ValidationError

from octop.infra.db.repos.remote_devices import DeviceRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.remote_access.contracts import (
    Claim,
    Lookup,
    Payload,
    Ping,
    Read,
    RemoteRuns,
    ScopedRequest,
    Submit,
    Subscribe,
    authorize,
    handshake,
    request,
    submit,
)
from octop.infra.remote_access.devices import DeviceAccess, denied, enabled, phone_origin
from octop.infra.remote_access.views import (
    RemoteEvent,
    RemoteReceipt,
    RemoteSnapshot,
    RemoteTarget,
    project,
)

type Receive = Callable[[], Awaitable[str]]
type Send = Callable[[str], Awaitable[None]]
MAX_FRAME_BYTES = 1024 * 1024
MAX_BACKLOG = 128
EVENT_BATCH = 8
SESSION_SECONDS = 900
_LOOPBACK = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}
_failures: dict[str, deque[float]] = {}


def allowed_origin(scheme: str, origin: str, peer: str) -> bool:
    if not enabled() or not origin:
        return False
    if scheme == "wss":
        return origin == phone_origin()
    if scheme != "ws" or peer not in _LOOPBACK:
        return False
    try:
        parsed = urlsplit(origin)
        return (
            parsed.scheme == "http"
            and parsed.hostname in (_LOOPBACK | {"localhost"})
            and not (
                parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment
            )
        )
    except ValueError:
        return False


def _attempts(peer: str) -> deque[float]:
    cutoff = time.monotonic() - 60
    if len(_failures) >= 1024:
        for host, attempts in list(_failures.items()):
            if not attempts or attempts[-1] <= cutoff:
                del _failures[host]
        if len(_failures) >= 1024 and peer not in _failures:
            raise OctopError(ErrorCode.INVITE_RATE_LIMITED, "rate_limited")
    history = _failures.setdefault(peer, deque(maxlen=16))
    while history and history[0] <= cutoff:
        history.popleft()
    if len(history) >= 16:
        raise OctopError(ErrorCode.INVITE_RATE_LIMITED, "rate_limited")
    return history


async def _read(receive: Receive) -> str:
    raw = await receive()
    if len(raw.encode()) > 65536:
        raise OctopError(ErrorCode.FORBIDDEN, "frame_size", status=413)
    return raw


async def _send(send: Send, frame: Payload) -> None:
    raw = json.dumps(frame, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode()) > MAX_FRAME_BYTES:
        raise OctopError(
            ErrorCode.FORBIDDEN, "frame_size", status=413, details={"reason": "frame_size"}
        )
    async with asyncio.timeout(5):
        await send(raw)


def _error(exc: OctopError, request_id: str = "") -> Payload:
    return {
        "type": "error",
        "request_id": request_id,
        "status": exc.status,
        "code": exc.details.get("reason", exc.code.value.lower()),
    }


async def _authorize(
    devices: DeviceAccess, receive: Receive, send: Send, peer: str
) -> DeviceRow | None:
    failures = _attempts(peer)
    challenge = "oteam-device-v1." + secrets.token_urlsafe(32)
    await _send(send, {"type": "challenge", "challenge": challenge})
    try:
        async with asyncio.timeout(15):
            proof = handshake.validate_json(await _read(receive))
        if isinstance(proof, Claim):
            claimed = await asyncio.to_thread(
                devices.claim, proof.code, proof.name, proof.public_key, challenge, proof.signature
            )
            await _send(send, claimed)
            return None
        session = await asyncio.to_thread(
            devices.authenticate, proof.device_id, challenge, proof.signature
        )
        if session is None:
            await _send(send, {"type": "pending"})
        return session
    except (ValidationError, OctopError, TimeoutError):
        failures.append(time.monotonic())
        raise


class PhoneChannel:
    def __init__(
        self, devices: DeviceAccess, session: DeviceRow, runs: RemoteRuns, send: Send, path: str
    ):
        self.path = path
        self.devices = devices
        self.session = session
        self.uid = session.user_id
        self.runs = runs
        self.send = send
        self.expires = time.monotonic() + SESSION_SECONDS
        self.subscription: Subscribe | None = None
        self.summary: list[Payload] | None = None

    async def check(self) -> None:
        if time.monotonic() >= self.expires:
            raise OctopError(
                ErrorCode.TOKEN_EXPIRED, "renew", status=401, details={"reason": "renew"}
            )
        await asyncio.to_thread(self.devices.check, self.session)

    async def summaries(self) -> None:
        available = await self.runs.targets(self.uid)
        targets = [
            RemoteTarget.model_validate(item).model_dump(exclude_none=True)
            for item in available["items"]
            if {"target_type": item["target_type"], "target_id": item["target_id"]}
            in self.session.targets
        ]
        if targets != self.summary:
            await self.check()
            await _send(
                self.send,
                {
                    "type": "ready" if self.summary is None else "targets",
                    "targets": targets,
                    "path": self.path,
                },
            )
            self.summary = targets

    async def verify(self, op: ScopedRequest) -> None:
        if {"target_type": op.target_type, "target_id": op.target_id} not in self.session.targets:
            raise denied()
        await authorize(self.runs, self.uid, op.target_type, op.target_id, op.run_id)

    async def handle(self, raw: str) -> None:
        try:
            op = request.validate_json(raw)
        except ValidationError:
            await _send(self.send, {"type": "error", "status": 422, "code": "invalid_request"})
            return
        try:
            await self.check()
            payload: Payload = {"request_id": op.request_id, "run_id": op.run_id}
            if isinstance(op, Ping):
                await _send(self.send, {**payload, "type": "pong"})
                return
            if isinstance(op, Read) and op.type == "unsubscribe":
                if self.subscription and self.subscription.request_id == op.request_id:
                    self.subscription = None
                return
            await self.verify(op)
            if isinstance(op, Subscribe):
                self.subscription = op
                return
            if isinstance(op, Submit):
                cmd = op.command
                if (op.target_type, op.target_id, op.run_id) != (
                    cmd.target_type,
                    cmd.target_id,
                    cmd.run_id,
                ):
                    raise denied()
                receipt = await submit(self.runs, self.uid, self.session.id, cmd)
                payload.update(type="receipt", receipt=project(op, receipt, RemoteReceipt))
            elif isinstance(op, Lookup):
                found = await self.runs.lookup(
                    self.uid,
                    self.session.id,
                    op.target_type,
                    op.target_id,
                    op.run_id,
                    op.command_id,
                )
                payload.update(
                    type="receipt",
                    receipt=project(op, found, RemoteReceipt) if found is not None else None,
                )
            else:
                snapshot = await self.runs.snapshot(
                    self.uid, op.target_type, op.target_id, op.run_id
                )
                payload.update(type="snapshot", snapshot=project(op, snapshot, RemoteSnapshot))
            await self.check()
            await _send(self.send, payload)
        except OctopError as exc:
            if exc.details.get("reason") in ("revoked", "renew", "superseded"):
                raise
            await _send(self.send, _error(exc, op.request_id))

    async def events(self) -> None:
        op = self.subscription
        if op is None:
            return
        try:
            await self.verify(op)
            events = await self.runs.events(
                self.uid, op.target_type, op.target_id, op.run_id, op.after_seq, op.epoch
            )
            # The durable journal is the queue. Never buffer a growing backlog in the socket.
            batch = events[:EVENT_BATCH]
            if len(events) > MAX_BACKLOG or any(
                event["epoch"] != op.epoch or event["seq"] != op.after_seq + index
                for index, event in enumerate(batch, start=1)
            ):
                raise OctopError(
                    ErrorCode.FORBIDDEN,
                    "snapshot_required",
                    status=409,
                    details={"reason": "snapshot_required"},
                )
            for event in batch:
                await self.check()
                await self.verify(op)
                await _send(
                    self.send,
                    {
                        "type": "event",
                        "request_id": op.request_id,
                        "run_id": op.run_id,
                        "event": project(op, event, RemoteEvent),
                    },
                )
                op.after_seq = event["seq"]
        except OctopError as exc:
            if exc.details.get("reason") in ("revoked", "renew", "superseded"):
                raise
            self.subscription = None
            await _send(self.send, _error(exc, op.request_id))

    async def run(self, receive: Receive) -> None:
        await self.summaries()
        next_summary = time.monotonic() + 1
        read = asyncio.create_task(_read(receive))
        try:
            while True:
                # Keep one input pending. Controls preempt the next small event batch.
                done, _ = await asyncio.wait({read}, timeout=0.05 if self.subscription else 0.25)
                if done:
                    await self.handle(read.result())
                    read = asyncio.create_task(_read(receive))
                await self.check()
                if time.monotonic() >= next_summary:
                    await self.summaries()
                    next_summary = time.monotonic() + 1
                if not read.done():
                    await self.events()
        finally:
            read.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await read


async def serve(
    devices: DeviceAccess, runs: RemoteRuns, peer: str, receive: Receive, send: Send, *, path: str
) -> None:
    try:
        session = await _authorize(devices, receive, send, peer)
        if session is not None:
            await PhoneChannel(devices, session, runs, send, path).run(receive)
    except ValidationError:
        await _send(send, {"type": "error", "status": 422, "code": "invalid_request"})
    except OctopError as exc:
        await _send(send, _error(exc))
