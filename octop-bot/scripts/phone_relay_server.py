"""Optional single-computer relay. Never loads accounts, devices or the phone site key."""

from __future__ import annotations

import argparse
import asyncio
import os
import ssl
from contextlib import suppress
from pathlib import Path

from octop.infra.remote_access.relay import loopback_relay


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="127.0.0.1", help="Private address of the relay host")
    parser.add_argument("--register-port", type=int, default=18444)
    parser.add_argument("--phone-port", type=int, default=18443)
    parser.add_argument("--cert", type=Path, required=True)
    parser.add_argument("--key", type=Path, required=True)
    parser.add_argument(
        "--computer-ca",
        type=Path,
        required=True,
        help="Dedicated certificate or CA for this computer only",
    )
    args = parser.parse_args()
    if os.environ.get("OCTOP_REMOTE_ACCESS") != "1":
        parser.error("Set OCTOP_REMOTE_ACCESS=1 to enable the relay.")
    if args.register_port == args.phone_port or any(
        not 1024 <= p <= 65535 for p in [args.register_port, args.phone_port]
    ):
        parser.error("Use two distinct ports between 1024 and 65535.")
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(args.cert, args.key)
    tls.verify_mode = ssl.CERT_REQUIRED
    tls.load_verify_locations(cafile=args.computer_ca)
    async with loopback_relay(
        tls,
        registration_bind=args.bind,
        registration_port=args.register_port,
        phone_bind=args.bind,
        phone_port=args.phone_port,
    ):
        print("Oteam relay ready", flush=True)
        await asyncio.Event().wait()


if __name__ == "__main__":
    with suppress(KeyboardInterrupt):
        asyncio.run(main())
