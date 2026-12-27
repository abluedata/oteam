"""Opt-in Oteam message client. No listener, HTTP forwarding or desktop access token."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import re
import secrets
import stat
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import WebSocketException

from octop.infra.remote_access.contracts import RemoteRuns
from octop.infra.remote_access.devices import DeviceAccess, enabled, set_cloud_origin
from octop.infra.remote_access.transport import serve
from octop.infra.utils.desktop_shell import desktop_shell_enabled

log = logging.getLogger(__name__)
LIMIT = 8


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


@dataclass(frozen=True, repr=False)
class Host:
    private: ec.EllipticCurvePrivateKey
    token: str

    @property
    def digest(self) -> str:
        return hashlib.sha256(self.token.encode()).hexdigest()

    @property
    def pin(self) -> str:
        return _b64(
            self.private.public_key().public_bytes(
                serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
            )
        )


def initialize(folder: Path) -> None:
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    private = ec.generate_private_key(ec.SECP256R1())
    pem = private.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode("ascii")
    fd = os.open(folder / "host.json", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w") as out:
        json.dump({"private": pem, "token": secrets.token_urlsafe(32)}, out)


def load(folder: Path) -> Host:
    path = folder / "host.json"
    if path.is_symlink() or (os.name != "nt" and stat.S_IMODE(path.stat().st_mode) & 0o077):
        raise PermissionError("Oteam host credentials must be private")
    data = json.loads(path.read_text())
    private = serialization.load_pem_private_key(data["private"].encode(), password=None)
    if not isinstance(private, ec.EllipticCurvePrivateKey) or not isinstance(
        private.curve, ec.SECP256R1
    ):
        raise ValueError("Invalid host key")
    if not re.fullmatch("[A-Za-z0-9_-]{43}", data["token"]):
        raise ValueError("Invalid registration credential")
    return Host(private, data["token"])


class Cipher:
    """Paired with dashboard/api/modules/remote/cloud.ts. Fresh salt and phone key per connection."""

    def __init__(
        self, private: ec.EllipticCurvePrivateKey, peer: bytes, salt: bytes, *, client: bool = False
    ):
        public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), peer)
        secret = private.exchange(ec.ECDH(), public)
        material = HKDF(
            algorithm=hashes.SHA256(), length=64, salt=salt, info=b"oteam-phone-v1"
        ).derive(secret)
        desktop, phone = AESGCM(material[:32]), AESGCM(material[32:])
        self.sender, self.receiver = (phone, desktop) if client else (desktop, phone)
        self.sent = self.received = 0

    def seal(self, text: str) -> str:
        nonce = self.sent.to_bytes(12, "big")
        self.sent += 1
        return _b64(self.sender.encrypt(nonce, text.encode(), None))

    def open(self, data: str) -> str:
        nonce = self.received.to_bytes(12, "big")
        plain = self.receiver.decrypt(nonce, base64.b64decode(data, validate=True), None)
        self.received += 1
        return plain.decode()


async def _session(
    ws: ClientConnection,
    host: Host,
    devices: DeviceAccess,
    runs: RemoteRuns,
    sid: str,
    key: str,
    queue: asyncio.Queue[str],
) -> None:
    try:
        salt = secrets.token_bytes(32)
        cipher = Cipher(host.private, base64.b64decode(key, validate=True), salt)
        await ws.send(json.dumps([sid, "salt", _b64(salt)]))

        async def receive() -> str:
            return cipher.open(await asyncio.wait_for(queue.get(), 45))

        async def send(text: str) -> None:
            await ws.send(json.dumps([sid, "sealed", cipher.seal(text)]))

        await serve(devices, runs, "cloud", receive, send, path="relay")
    except (TimeoutError, InvalidTag, ValueError, WebSocketException):
        pass
    except Exception as exc:
        log.warning("Oteam phone session stopped (%s)", type(exc).__name__)
    finally:
        with suppress(WebSocketException, TimeoutError):
            async with asyncio.timeout(2):
                await ws.send(json.dumps([sid, "close", ""]))


async def exchange(
    ws: ClientConnection, host: Host, devices: DeviceAccess, runs: RemoteRuns
) -> None:
    sessions: dict[str, tuple[asyncio.Task[None], asyncio.Queue[str]]] = {}
    try:
        async for raw in ws:
            if not isinstance(raw, str):
                return
            sid, kind, value = json.loads(raw)
            if not re.fullmatch("[a-f0-9-]{36}", sid) or not isinstance(value, str):
                return
            if kind == "key" and sid not in sessions and len(sessions) < LIMIT and len(value) == 88:
                q: asyncio.Queue[str] = asyncio.Queue(maxsize=16)
                task = asyncio.create_task(_session(ws, host, devices, runs, sid, value, q))
                sessions[sid] = (task, q)

                def retire(_: asyncio.Task[None], channel: str = sid) -> None:
                    sessions.pop(channel, None)

                task.add_done_callback(retire)
            elif sid in sessions:
                task, q = sessions[sid]
                if kind == "sealed" and not q.full() and len(value) <= 87500:
                    q.put_nowait(value)
                else:
                    task.cancel()
            elif kind != "close":
                await ws.send(json.dumps([sid, "close", ""]))
    finally:
        pending = [item[0] for item in sessions.values()]
        for job in pending:
            job.cancel()
        await asyncio.gather(*pending, return_exceptions=True)


async def run(
    host: Host, origin: str, devices: DeviceAccess, runs: RemoteRuns, online: asyncio.Event
) -> None:
    # No redirects: a host credential is scoped to exactly one service.
    from websockets.exceptions import InvalidStatus

    class Registration(connect):
        def process_redirect(self, exc: Exception) -> Exception | str:
            return exc

    delay = 1
    while enabled():
        try:
            async with Registration(
                "wss://" + origin.removeprefix("https://") + "/api/remote/host",
                additional_headers={"Authorization": "Bearer " + host.token},
                compression=None,
                max_size=100000,
                open_timeout=12,
                close_timeout=3,
            ) as socket:
                log.info("Oteam phone host connected to %s", origin)
                delay = 1
                online.set()
                try:
                    await exchange(socket, host, devices, runs)
                finally:
                    online.clear()
        except (OSError, WebSocketException, ValueError, TypeError) as exc:
            status = (
                exc.response.status_code if isinstance(exc, InvalidStatus) else type(exc).__name__
            )
            log.warning("Oteam phone host offline (%s), retrying", status)
        await asyncio.sleep(delay + secrets.randbelow(500) / 1000)
        delay = min(30, delay * 2)


ORIGIN = "https://oteam.ablue.top"


class DesktopLink:
    def __init__(self, root: Path, devices: DeviceAccess, runs: RemoteRuns):
        self.folder = root / "phone-host"
        self.devices = devices
        self.runs = runs
        self.online = asyncio.Event()
        self.lock = asyncio.Lock()
        self.job: asyncio.Task[None] | None = None
        self.route: str | None = None

    @property
    def available(self) -> bool:
        return desktop_shell_enabled() and os.getenv("OCTOP_REMOTE_ACCESS") is None

    @property
    def marker(self) -> Path:
        return self.folder / "enabled"

    def _prepare(self, restore: bool) -> Host | None:
        if restore and (not self.marker.is_file() or self.marker.read_text().strip() != ORIGIN):
            return None
        if not (self.folder / "host.json").exists():
            initialize(self.folder)
        host = load(self.folder)
        if not restore:
            self.marker.write_text(ORIGIN)
        return host

    async def enable(self, *, restore: bool = False) -> None:
        async with self.lock:
            if self.job or not self.available:
                return
            host = await asyncio.to_thread(self._prepare, restore)
            if host is None:
                return
            self.route = (
                host.digest + "." + host.pin.rstrip("=").replace("+", "-").replace("/", "_")
            )
            set_cloud_origin(ORIGIN)
            self.job = asyncio.create_task(run(host, ORIGIN, self.devices, self.runs, self.online))

    async def stop(self, *, disable: bool = False) -> None:
        async with self.lock:
            if disable:
                await asyncio.to_thread(self.marker.unlink, missing_ok=True)
            if self.job:
                set_cloud_origin(None)
                self.route = None
                self.job.cancel()
                await asyncio.gather(self.job, return_exceptions=True)
                self.job = None
                self.online.clear()
