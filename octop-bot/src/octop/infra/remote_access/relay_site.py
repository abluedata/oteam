"""Dedicated phone-only HTTPS endpoint for the loopback relay."""

from __future__ import annotations

import asyncio
import socket
import ssl
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from aiohttp import WSMsgType, web

from octop.infra.remote_access.contracts import RemoteRuns
from octop.infra.remote_access.devices import DeviceAccess, phone_origin
from octop.infra.remote_access.transport import allowed_origin, serve

_PAGE = b"""<!doctype html><html lang="zh"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Oteam Mobile</title><link rel="manifest" href="/phone.webmanifest">
<link rel="icon" href="/pwa-192.png"><link rel="apple-touch-icon" href="/pwa-192.png">
<link rel="stylesheet" href="/phone.css"><script type="module" src="/phone.js"></script>
</head><body><div id="root"></div></body></html>"""
_FILES = {
    "phone.js": "application/javascript",
    "phone.css": "text/css",
    "phone.webmanifest": "application/manifest+json",
    "pwa-192.png": "image/png",
    "pwa-512.png": "image/png",
}


def _assets(root: Path) -> dict[str, tuple[bytes, str]]:
    files = {"/phone": (_PAGE, "text/html")}
    for name, mime in _FILES.items():
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Missing phone bundle asset {name}")
        files["/" + name] = (path.read_bytes(), mime)
    return files


@asynccontextmanager
async def phone_endpoint(
    tls: ssl.SSLContext,
    devices: DeviceAccess,
    runs: RemoteRuns,
    assets: Path | None,
) -> AsyncIterator[int]:
    """Load an explicit static allowlist once. No filesystem or HTTP forwarding."""
    files = await asyncio.to_thread(_assets, assets) if assets else {}
    origin = phone_origin()
    if not origin:
        raise ValueError("OCTOP_REMOTE_ORIGIN must be an HTTPS origin")
    endpoint = origin.replace("https://", "wss://", 1) + "/api/remote/connect"
    security = {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": (
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
            f"connect-src {endpoint}; manifest-src 'self'; "
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        ),
    }

    async def handle(request: web.Request) -> web.StreamResponse:
        if assets and request.headers.getall("Host", []) != [origin.removeprefix("https://")]:
            raise web.HTTPForbidden()
        if request.method != "GET":
            raise web.HTTPNotFound()
        resource = files.get(request.raw_path)
        if resource and "Upgrade" not in request.headers:
            data, mime = resource
            return web.Response(body=data, content_type=mime, headers=security)
        if request.raw_path != "/api/remote/connect":
            raise web.HTTPNotFound()
        if request.headers.getall("Origin", []) != [origin] or not allowed_origin(
            "wss", origin, "relay"
        ):
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(max_msg_size=65536, compress=False, heartbeat=30)
        await ws.prepare(request)

        async def receive() -> str:
            msg = await ws.receive()
            if msg.type != WSMsgType.TEXT:
                raise ConnectionAbortedError
            return str(msg.data)

        with suppress(ConnectionError, TimeoutError):
            await serve(devices, runs, "relay", receive, ws.send_str, path="relay")
        return ws

    app = web.Application(client_max_size=65536)
    app.router.add_route("*", "/{path:.*}", handle)
    # Let an admitted command settle even if its socket drops before the receipt.
    runner = web.AppRunner(
        app, access_log=None, shutdown_timeout=1, keepalive_timeout=4, handler_cancellation=False
    )
    await runner.setup()
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", 0))
            port = int(sock.getsockname()[1])
            site = web.SockSite(runner, sock, ssl_context=tls)
            await site.start()
            yield port
        finally:
            await runner.cleanup()
