"""Bounded sample on the dedicated Oteam service, with independent ephemeral rooms."""

import asyncio
import base64
import json
import os
import secrets
import time
from contextlib import AsyncExitStack

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from websockets.asyncio.client import connect

from octop.infra.remote_access.cloud import ORIGIN, Cipher, Host

COUNT, ROUNDS = 20, 180
BASE = ORIGIN.replace("https://", "wss://") + "/api/remote/"


def public(key):
    return key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


async def join(stack):
    host = Host(ec.generate_private_key(ec.SECP256R1()), secrets.token_urlsafe(32))
    phone = ec.generate_private_key(ec.SECP256R1())
    desktop = await stack.enter_async_context(
        connect(
            BASE + "host",
            additional_headers={"Authorization": "Bearer " + host.token},
            compression=None,
            close_timeout=2,
        )
    )
    mobile = await stack.enter_async_context(
        connect(BASE + "connect/" + host.digest, origin=ORIGIN, compression=None, close_timeout=2)
    )
    await mobile.send(json.dumps(["key", base64.b64encode(public(phone)).decode()]))
    sid, kind, key = json.loads(await desktop.recv())
    assert kind == "key"
    salt = os.urandom(32)
    await desktop.send(json.dumps([sid, "salt", base64.b64encode(salt).decode()]))
    kind, resp = json.loads(await mobile.recv())
    assert kind == "salt"
    return (
        mobile,
        desktop,
        sid,
        Cipher(phone, public(host.private), base64.b64decode(resp), client=True),
        Cipher(host.private, base64.b64decode(key), salt),
    )


@pytest.mark.skipif(os.getenv("OTEAM_SAMPLE_20") != "1", reason="explicit live sample only")
async def test_20_public_rooms():
    samples = []
    sizes = [0, 0]
    stacks = [AsyncExitStack() for _ in range(COUNT)]
    try:
        async with asyncio.timeout(150):
            pairs = await asyncio.gather(*(join(s) for s in stacks))
            start = time.monotonic()

            async def play(pair, n):
                mobile, desktop, sid, client, server = pair
                times = []

                async def send():
                    for i in range(ROUNDS):
                        await asyncio.sleep(max(0, start + i / 2 + n / 40 - time.monotonic()))
                        times.append(time.monotonic())
                        message = json.dumps(["sealed", client.seal(str(i).ljust(256))])
                        sizes[0] += len(message)
                        await mobile.send(message)

                async def respond():
                    for i in range(ROUNDS):
                        channel, kind, payload = json.loads(await desktop.recv())
                        assert channel == sid and kind == "sealed"
                        assert server.open(payload) == str(i).ljust(256)
                        message = json.dumps([sid, "sealed", server.seal(str(i).ljust(1024))])
                        sizes[1] += len(message)
                        await desktop.send(message)

                async def receive():
                    for i in range(ROUNDS):
                        kind, payload = json.loads(await mobile.recv())
                        assert kind == "sealed" and client.open(payload) == str(i).ljust(1024)
                        samples.append((time.monotonic() - times[i]) * 1000)

                await asyncio.gather(send(), respond(), receive())

            await asyncio.gather(*(play(p, n) for n, p in enumerate(pairs)))
            assert len(samples) == COUNT * ROUNDS
            samples.sort()
            print(
                json.dumps(
                    {
                        "count": COUNT,
                        "rounds": ROUNDS,
                        "elapsed": time.monotonic() - start,
                        "replies": len(samples),
                        "bytes": sizes,
                        "p50": samples[len(samples) // 2],
                        "p95": samples[len(samples) * 95 // 100],
                        "p99": samples[len(samples) * 99 // 100],
                        "maximum": samples[-1],
                    }
                )
            )
    finally:
        await asyncio.gather(*(s.aclose() for s in stacks))
