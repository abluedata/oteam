"""Run one Codex or Claude Code turn and translate CLI JSONL output."""

from __future__ import annotations

import asyncio
import contextlib
import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.local_sessions_types import BINARIES, LocalSessionProvider


def executable(provider: LocalSessionProvider) -> list[str]:
    name = BINARIES[provider]
    found = shutil.which(name)
    if found:
        path = Path(found)
        if path.suffix.lower() not in {".cmd", ".bat"}:
            return [found]
        # npm's Windows batch shim invokes a shell. Resolve its native/JS entry
        # so workspace, model and session ID are always literal arguments.
        modules = path.parent / "node_modules"
        package = modules / (
            "@openai/codex" if provider == "codex" else "@anthropic-ai/claude-code"
        )
        native = next(package.rglob(f"{name}.exe"), None)
        if native:
            return [str(native)]
        script = package / ("bin/codex.js" if provider == "codex" else "cli.js")
        node = shutil.which("node")
        if node and script.is_file():
            return [node, str(script)]
    raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE)


class CliEvents:
    def __init__(self, identify: Callable[[str], None], emit: Callable[[str, str], None]) -> None:
        self.identify = identify
        self.emit = emit
        self.partial: dict[str, str] = {}

    def codex(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind == "thread.started" and event.get("thread_id"):
            self.identify(str(event["thread_id"]))
        elif kind in ("turn.failed", "error"):
            error = event.get("error", event)
            raise ValueError(str(error.get("message", kind) if isinstance(error, dict) else error))
        else:
            item = event.get("item") or event
            key = str(item.get("id") or event.get("item_id") or "")
            delta = item.get("delta") or event.get("delta")
            if isinstance(delta, str):
                self.partial[key] = self.partial.get(key, "") + delta
                self.emit("delta", delta)
            elif kind in ("item.completed", "agent_message"):
                text = str(item.get("text") or "")
                if item.get("type") == "agent_message":
                    rest = text.removeprefix(self.partial.pop(key, ""))
                    if rest:
                        self.emit("delta", rest)
                elif item.get("type") == "reasoning":
                    self.emit("thinking", text)
                elif item.get("type"):
                    self.emit("tool", str(item.get("name") or item["type"])[:120])

    def claude(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init" and event.get("session_id"):
            self.identify(str(event["session_id"]))
        elif kind == "stream_event":
            chunk = event.get("event") or {}
            if chunk.get("type") == "message_start":
                self.partial.clear()
            delta = chunk.get("delta") or {}
            for field, output in (("text", "delta"), ("thinking", "thinking")):
                value = delta.get(field)
                if isinstance(value, str) and value:
                    self.partial[field] = self.partial.get(field, "") + value
                    self.emit(output, value)
        elif kind == "assistant":
            for block in event.get("message", {}).get("content", []):
                if isinstance(block, dict):
                    block_type = block.get("type")
                    if block_type in ("text", "thinking"):
                        value = str(block.get(block_type) or "")
                        streamed = self.partial.get(block_type, "")
                        if streamed.startswith(value):
                            self.partial[block_type] = streamed[len(value) :]
                        else:
                            self.partial.pop(block_type, None)
                            self.emit(
                                "delta" if block_type == "text" else "thinking",
                                value.removeprefix(streamed),
                            )
                    elif block_type == "tool_use":
                        self.emit("tool", str(block.get("name") or "tool")[:120])
        elif kind == "result" and event.get("is_error"):
            raise ValueError(str(event.get("result") or event.get("subtype")))


async def prompt_cli(
    provider: LocalSessionProvider,
    cwd: str,
    native_id: str | None,
    prompt: str,
    model: str | None,
    effort: str | None,
    identify: Callable[[str], None],
    emit: Callable[[str, str], None],
) -> None:
    command = await asyncio.to_thread(executable, provider)
    if provider == "codex":
        args = ["exec", "resume", "--json"] if native_id else ["exec", "--json", "-C", cwd]
        if effort:
            args.extend(["-c", "model_reasoning_effort=" + json.dumps(effort)])
    else:
        args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]
        if effort:
            args.extend(["--effort", effort])
        if native_id:
            args.extend(["--resume", native_id])
    if model:
        args.extend(["--model", model])
    if provider == "codex":
        args.extend(["--", native_id, "-"] if native_id else ["-"])
    proc = await asyncio.create_subprocess_exec(
        *command,
        *args,
        cwd=cwd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        limit=16 * 1024 * 1024,
    )
    try:
        assert proc.stdin and proc.stdout
        proc.stdin.write(prompt.encode("utf-8"))
        await proc.stdin.drain()
        proc.stdin.close()
        events = CliEvents(identify, emit)
        parse = events.codex if provider == "codex" else events.claude
        async for line in proc.stdout:
            try:
                event = json.loads(line)
            except (UnicodeError, ValueError):
                continue
            if isinstance(event, dict):
                parse(event)
        if await proc.wait():
            raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE)
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), 2)
            except TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
