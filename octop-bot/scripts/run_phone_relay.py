"""Optional single-process Oteam launcher for isolated phone relay verification."""

from __future__ import annotations

import argparse
import asyncio
import os
from contextlib import AsyncExitStack, suppress
from pathlib import Path


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--assets", required=True, type=Path, help="Directory produced by scripts/build_phone.mjs"
    )
    parser.add_argument(
        "--cert", required=True, type=Path, help="PEM chain valid for the phone origin"
    )
    parser.add_argument("--key", required=True, type=Path, help="Phone site PEM private key")
    parser.add_argument("--desktop-port", type=int, default=18088)
    parser.add_argument("--phone-port", type=int, default=18443)
    parser.add_argument(
        "--phone-bind",
        default="127.0.0.1",
        help="An explicit private LAN IPv4 address, or loopback",
    )
    parser.add_argument(
        "--phone-name",
        help="Optional certificate DNS name resolving to the selected private interface",
    )
    parser.add_argument("--relay-host", help="Private IPv4 of a separate single-computer relay")
    parser.add_argument("--register-port", type=int, default=18444)
    parser.add_argument("--relay-ca", type=Path)
    parser.add_argument("--computer-cert", type=Path)
    parser.add_argument("--computer-key", type=Path)
    args = parser.parse_args()
    peer = [args.relay_ca, args.computer_cert, args.computer_key]
    if args.relay_host:
        if args.phone_bind != "127.0.0.1" or not all(path and path.is_file() for path in peer):
            parser.error("Supply relay CA and computer identity, without --phone-bind.")
        if not 1024 <= args.register_port <= 65535 or args.register_port == args.phone_port:
            parser.error("Invalid registration port")
    elif any(peer):
        parser.error("Missing --relay-host")
    home = os.environ.get("OCTOP_HOME")
    if not home or os.environ.get("OCTOP_REMOTE_ACCESS") != "1":
        parser.error("Set OCTOP_HOME to an initialized isolated profile and OCTOP_REMOTE_ACCESS=1.")
    if not (Path(home) / "config.json").is_file():
        parser.error("Initialize the isolated OCTOP_HOME on the desktop first.")
    if not args.assets.is_dir() or not args.cert.is_file() or not args.key.is_file():
        parser.error("Provide the mobile bundle, site certificate, and key.")
    if args.desktop_port == args.phone_port or any(
        not 1024 <= port <= 65535 for port in (args.desktop_port, args.phone_port)
    ):
        parser.error("Use two distinct local ports between 1024 and 65535.")
    return args


async def run(options: argparse.Namespace) -> None:
    import re

    import uvicorn

    from octop.api.app import build_app
    from octop.infra.remote_access.devices import DeviceAccess
    from octop.infra.remote_access.relay import desktop_link, loopback_relay, phone_address
    from octop.infra.remote_access.relay_tls import desktop_contexts, relay_contexts
    from octop.infra.server import OctopServer
    from octop.infra.utils.log_redact import install_query_secret_filter

    address = phone_address(options.phone_bind)
    registration_host = phone_address(options.relay_host or "127.0.0.1")
    host = options.phone_name or options.relay_host or address
    if options.phone_name and not re.fullmatch(
        r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host
    ):
        raise ValueError("Invalid phone DNS name")
    origin = f"https://{host}:{options.phone_port}"
    os.environ["OCTOP_REMOTE_ORIGIN"] = origin
    if options.relay_host:
        outbound, site = desktop_contexts(
            options.cert, options.key, options.relay_ca, options.computer_cert, options.computer_key
        )
    else:
        registration, outbound, site = await asyncio.to_thread(
            relay_contexts, options.cert, options.key
        )
    server = OctopServer(home=Path(os.environ["OCTOP_HOME"]))
    await server.start()
    try:
        if not server.services or not server.user_manager or not server.user_manager.count():
            raise RuntimeError("Initialize the isolated profile and a desktop account first.")
        app = build_app(server)
        config = uvicorn.Config(
            app,
            host="127.0.0.1",
            port=options.desktop_port,
            access_log=False,
            proxy_headers=False,
            workers=1,
        )
        install_query_secret_filter()
        async with AsyncExitStack() as stack:
            registration_port = options.register_port
            if not options.relay_host:
                route = await stack.enter_async_context(
                    loopback_relay(registration, phone_port=options.phone_port, phone_bind=address)
                )
                registration_port = route.registration_port
            await stack.enter_async_context(
                desktop_link(
                    registration_port,
                    outbound,
                    site,
                    DeviceAccess(server.services.db),
                    app.state.remote_runs,
                    assets=options.assets,
                    registration_host=registration_host,
                )
            )
            print(f"Desktop  http://127.0.0.1:{options.desktop_port}/remote", flush=True)
            print(f"Phone    {origin}/phone", flush=True)
            await uvicorn.Server(config).serve()
    finally:
        await server.stop()


if __name__ == "__main__":
    with suppress(KeyboardInterrupt):
        asyncio.run(run(arguments()))
