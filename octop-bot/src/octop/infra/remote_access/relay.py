"""Local reverse relay with a private, opt-in phone listener, never installed in the dashboard app.

A desktop registers idle connections with mutual TLS. Browser TLS records are
carried inside that WSS connection without terminating browser TLS at the relay.
The only destination is a dedicated, ephemeral phone endpoint, created here with
its own certificate. No arbitrary destination, HTTP forwarding or offline queue.
"""

from __future__ import annotations

import asyncio
import ipaddress
import socket
import ssl
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

from websockets.asyncio.client import connect
from websockets.asyncio.connection import Connection
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed, InvalidHandshake

from octop.infra.remote_access.contracts import RemoteRuns
from octop.infra.remote_access.devices import DeviceAccess, enabled
from octop.infra.remote_access.relay_site import phone_endpoint

_LOCAL = "127.0.0.1"
_BLOCK = 32768
_SLOTS = 12


@dataclass(frozen=True)
class LoopbackRoute:
    registration_port: int
    phone_port: int
    phone_bind: str = _LOCAL
    registration_bind: str = _LOCAL

    @property
    def registration_url(self) -> str:
        return f"wss://{self.registration_bind}:{self.registration_port}/desktop"

    @property
    def phone_url(self) -> str:
        return f"wss://{self.phone_bind}:{self.phone_port}"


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


def phone_address(host: str) -> str:
    """Leave registration on loopback. A phone can use one explicitly selected LAN interface."""
    if host == _LOCAL:
        return host
    try:
        ip = ipaddress.IPv4Address(host)
    except ValueError as exc:
        raise ValueError("Invalid phone interface") from exc
    if not any(
        ip in ipaddress.ip_network(cidr)
        for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    ):
        raise ValueError("A private phone interface is required")
    return str(ip)


@asynccontextmanager
async def loopback_relay(
    registration_tls: ssl.SSLContext,
    *,
    phone_port: int = 0,
    phone_bind: str = _LOCAL,
    registration_bind: str = _LOCAL,
    registration_port: int = 0,
) -> AsyncIterator[LoopbackRoute]:
    """One computer, bounded idle outbound registrations under a private test CA."""
    address = phone_address(phone_bind)
    registration = phone_address(registration_bind)
    if registration_tls.verify_mode != ssl.CERT_REQUIRED:
        raise ValueError("mTLS required")
    idle: set[ServerConnection] = set()

    async def register(ws: ServerConnection) -> None:
        if not ws.request or ws.request.path != "/desktop" or len(idle) >= _SLOTS:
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
            registration,
            registration_port,
            ssl=registration_tls,
            compression=None,
            max_size=_BLOCK,
            max_queue=4,
            close_timeout=1,
        ) as registrations,
        await asyncio.start_server(pair, address, phone_port, limit=_BLOCK) as incoming,
    ):
        yield LoopbackRoute(
            next(iter(registrations.sockets)).getsockname()[1],
            incoming.sockets[0].getsockname()[1],
            address,
            registration,
        )


@asynccontextmanager
async def _outbound(
    port: int, tls: ssl.SSLContext, host: str = _LOCAL
) -> AsyncIterator[Connection]:
    # A pre-connected socket also disallows environment proxies and redirects.
    with socket.socket() as sock:
        sock.setblocking(False)
        await asyncio.get_running_loop().sock_connect(sock, (host, port))
        async with connect(
            f"wss://{host}:{port}/desktop",
            sock=sock,
            ssl=tls,
            max_size=_BLOCK,
            max_queue=4,
            compression=None,
            close_timeout=1,
        ) as channel:
            yield channel


async def _registration(
    registration_port: int,
    outbound_tls: ssl.SSLContext,
    port: int,
    ready: asyncio.Event,
    host: str,
) -> None:
    """Replenish a slot after its phone disconnects. Never replay client data."""
    delay = 0.1
    while True:
        try:
            async with _outbound(registration_port, outbound_tls, host) as channel:
                if await asyncio.wait_for(channel.recv(), timeout=5) != "ready":
                    raise ConnectionError("registration failed")
                ready.set()
                delay = 0.1
                first = await channel.recv()
                if not isinstance(first, bytes):
                    raise ConnectionError("unexpected relay frame")
                reader, writer = await asyncio.open_connection(_LOCAL, port, limit=_BLOCK)
                writer.write(first)
                await _exchange(channel, reader, writer)
        except (ConnectionClosed, InvalidHandshake, OSError):
            if not ready.is_set():
                raise
            await asyncio.sleep(delay)
            delay = min(5, delay * 2)


@asynccontextmanager
async def desktop_link(
    registration_port: int,
    outbound_tls: ssl.SSLContext,
    gateway_tls: ssl.SSLContext,
    devices: DeviceAccess,
    runs: RemoteRuns,
    *,
    assets: Path | None = None,
    registration_host: str = _LOCAL,
) -> AsyncIterator[None]:
    """Hold outgoing links to the phone-only site, or a WS-only link without assets."""
    if (
        not enabled()
        or not outbound_tls.check_hostname
        or outbound_tls.verify_mode != ssl.CERT_REQUIRED
    ):
        raise ValueError("device access and verified TLS required")

    host = phone_address(registration_host)
    async with (
        phone_endpoint(gateway_tls, devices, runs, assets) as port,
        asyncio.TaskGroup() as group,
    ):
        signals = [asyncio.Event() for _ in range(_SLOTS if assets else 1)]
        tasks = [
            group.create_task(_registration(registration_port, outbound_tls, port, ready, host))
            for ready in signals
        ]
        try:
            async with asyncio.timeout(15):
                await asyncio.gather(*(signal.wait() for signal in signals))
            yield
        finally:
            for task in tasks:
                task.cancel()
