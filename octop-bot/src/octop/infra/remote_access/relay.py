"""Loopback-only reverse relay experiment, never installed in the dashboard app.

A desktop registers one idle connection with mutual TLS. Browser TLS records are
carried inside that WSS connection without terminating browser TLS at the relay.
The only destination is a dedicated, ephemeral task socket, created here with
its own certificate. No arbitrary destination, HTTP forwarding or offline queue.
"""

from __future__ import annotations

import asyncio
import ssl
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass

from websockets.asyncio.client import connect
from websockets.asyncio.connection import Connection
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

from octop.infra.remote_access.contracts import RemoteRuns
from octop.infra.remote_access.devices import DeviceAccess, enabled
from octop.infra.remote_access.transport import allowed_origin
from octop.infra.remote_access.transport import serve as serve_device

_LOCAL = "127.0.0.1"
_BLOCK = 32768


@dataclass(frozen=True)
class LoopbackRoute:
    registration_port: int
    phone_port: int

    @property
    def registration_url(self) -> str:
        return f"wss://{_LOCAL}:{self.registration_port}/desktop"

    @property
    def phone_url(self) -> str:
        return f"wss://{_LOCAL}:{self.phone_port}"


async def _exchange(
    ws: Connection, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
) -> None:
    """Bounded buffers. Either disconnect retires both halves of this pair."""

    async def from_stream() -> None:
        while chunk := await reader.read(_BLOCK):
            await ws.send(chunk)

    async def to_stream() -> None:
        async for chunk in ws:
            if not isinstance(chunk, bytes):
                break
            writer.write(chunk)
            await writer.drain()

    tasks = [asyncio.create_task(from_stream()), asyncio.create_task(to_stream())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        writer.close()
        await ws.close()


@asynccontextmanager
async def loopback_relay(registration_tls: ssl.SSLContext) -> AsyncIterator[LoopbackRoute]:
    """One computer, up to four idle outbound registrations under a private test CA."""
    if registration_tls.verify_mode != ssl.CERT_REQUIRED:
        raise ValueError("mTLS required")
    idle: set[ServerConnection] = set()

    async def register(ws: ServerConnection) -> None:
        if not ws.request or ws.request.path != "/desktop" or len(idle) >= 4:
            await ws.close(1008)
            return
        idle.add(ws)
        try:
            await ws.send("ready")
            await ws.wait_closed()
        finally:
            idle.discard(ws)

    async def pair(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if not idle:
            writer.close()
            return
        await _exchange(idle.pop(), reader, writer)

    async with (
        serve(
            register,
            _LOCAL,
            0,
            ssl=registration_tls,
            compression=None,
            max_size=_BLOCK,
            max_queue=4,
            close_timeout=1,
        ) as registrations,
        await asyncio.start_server(pair, _LOCAL, 0, limit=_BLOCK) as incoming,
    ):
        yield LoopbackRoute(
            next(iter(registrations.sockets)).getsockname()[1], incoming.sockets[0].getsockname()[1]
        )


def _restrict(ws: ServerConnection, request: Request) -> Response | None:
    origins = request.headers.get_all("Origin")
    if (
        request.path != "/api/remote/connect"
        or len(origins) != 1
        or not allowed_origin("wss", origins[0], _LOCAL)
    ):
        return ws.respond(403, "forbidden")
    return None


@asynccontextmanager
async def desktop_link(
    registration_port: int,
    outbound_tls: ssl.SSLContext,
    gateway_tls: ssl.SSLContext,
    devices: DeviceAccess,
    runs: RemoteRuns,
) -> AsyncIterator[None]:
    """Hold a single-use outgoing link. Reopen for each new phone connection."""
    if (
        not enabled()
        or not outbound_tls.check_hostname
        or outbound_tls.verify_mode != ssl.CERT_REQUIRED
    ):
        raise ValueError("device access and verified TLS required")

    async def gateway(ws: ServerConnection) -> None:
        async def receive() -> str:
            data = await ws.recv()
            return data if isinstance(data, str) else ""

        with suppress(ConnectionClosed, TimeoutError):
            await serve_device(devices, runs, "relay", receive, ws.send, path="relay")

    url = f"wss://{_LOCAL}:{registration_port}/desktop"
    async with (
        serve(
            gateway,
            _LOCAL,
            0,
            ssl=gateway_tls,
            process_request=_restrict,
            max_size=65536,
            max_queue=4,
            compression=None,
            close_timeout=1,
        ) as endpoint,
        connect(
            url, ssl=outbound_tls, max_size=_BLOCK, max_queue=4, compression=None, close_timeout=1
        ) as channel,
    ):
        if await asyncio.wait_for(channel.recv(), timeout=5) != "ready":
            raise ConnectionError("registration failed")
        port = next(iter(endpoint.sockets)).getsockname()[1]

        async def forward() -> None:
            first = await channel.recv()
            if not isinstance(first, bytes):
                return
            reader, writer = await asyncio.open_connection(_LOCAL, port, limit=_BLOCK)
            writer.write(first)
            await _exchange(channel, reader, writer)

        transfer = asyncio.create_task(forward())
        try:
            yield
        finally:
            transfer.cancel()
            with suppress(asyncio.CancelledError, ConnectionClosed):
                await transfer
