"""Opt-in, loopback-only adapter for the Freefall scripted dry run."""

from __future__ import annotations

import asyncio
import inspect
import json
import time
import uuid
from io import BytesIO
from typing import Any

import click
from PIL import Image
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

MAX_INPUT = 1_000


async def preview(text: str, port: int) -> str:
    # Freefall's public v1 media envelope: kind, seconds, sequence, JPEG.
    import struct

    started = time.monotonic()
    session: str | None = None
    proxy_options: dict[str, Any] = (
        {"proxy": None} if "proxy" in inspect.signature(connect).parameters else {}
    )
    async with (
        asyncio.timeout(20),
        connect(
            f"ws://127.0.0.1:{port}/v1/session",
            open_timeout=3,
            close_timeout=1,
            max_size=128 * 1024,
            **proxy_options,
        ) as ws,
    ):

        async def send(kind: str, **data: Any) -> None:
            envelope: dict[str, Any] = {
                "type": kind,
                "id": uuid.uuid4().hex,
                "ts": time.monotonic() - started,
                "data": data,
            }
            if session is not None:
                envelope["session"] = session
            await ws.send(json.dumps(envelope))

        await send(
            "session.create",
            mode="dry-run",
            modes=["dry-run"],
            capture="app",
            drive_consent=False,
            capabilities=[],
        )
        ready = json.loads(await ws.recv())
        config = ready.get("data", {})
        if (
            ready.get("type") != "session.created"
            or config.get("provider") != "fake:demo"
            or config.get("decider") not in {"fake", "local"}
            or not isinstance(config.get("session"), str)
        ):
            raise ValueError("Use a Freefall brain started with fake:demo and a local decider.")
        session = config["session"]
        frame = BytesIO()
        Image.new("RGB", (1280, 720), "white").save(frame, "JPEG")
        await ws.send(struct.pack("!BdI", 1, time.monotonic() - started, 1) + frame.getvalue())
        await send(
            "media.frame.meta", seq=1, width=1280, height=720, display=0, scale=1.0, changed_rect=[]
        )
        await send("input.text.append", text=f"Preview this request: {text}")

        async for message in ws:
            if not isinstance(message, str):
                continue  # No audio is played.
            event = json.loads(message)
            if event.get("session") != session:
                raise ValueError("Unexpected session.")
            kind, data = event["type"], event["data"]
            if kind == "confirm.request":
                await send("confirm.reply", confirm_id=data["confirm_id"], approved=False)
            elif kind == "ax.query":
                await send("ax.result", query_id=data["query_id"], app=None, elements=[])
            elif kind == "computer.commands":
                await send(
                    "computer.command.results",
                    results=[
                        {
                            "cmd_id": cmd["cmd_id"],
                            "ok": True,
                            "at": time.monotonic() - started,
                            "observed": {"via": "dry-run", "planned": []},
                        }
                        for cmd in data["cmds"]
                    ],
                )
            elif kind == "error" or (kind == "task.updated" and data.get("state") == "stopped"):
                raise ValueError("Freefall did not complete the dry run.")
            elif kind == "task.updated" and data.get("state") == "done":
                notes = data.get("notes", [])
                if notes and isinstance(notes[-1], str) and notes[-1].strip():
                    return notes[-1][:MAX_INPUT]
                raise ValueError("Freefall returned no result.")
    raise ValueError("Freefall disconnected before it returned a result.")


@click.command("freefall-preview")
@click.argument("text")
@click.option("--port", type=click.IntRange(1, 65535), default=8765, show_default=True)
def freefall_preview(text: str, port: int) -> None:
    """Preview a text request with the local Freefall scripted demo."""
    text = text.strip()
    if not text or len(text) > MAX_INPUT:
        raise click.BadParameter(f"enter 1–{MAX_INPUT} characters", param_hint="text")
    try:
        result = asyncio.run(preview(text, port))
    except (TimeoutError, OSError, WebSocketException) as exc:
        raise click.ClickException("Freefall offline demo is unavailable or timed out.") from exc
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise click.ClickException("Freefall did not return a valid offline demo result.") from exc
    click.echo("Freefall scripted dry run (no actions executed):")
    click.echo(result)
