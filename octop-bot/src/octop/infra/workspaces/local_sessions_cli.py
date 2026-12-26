"""Run one local CLI turn and translate its streamed events."""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

from octop.infra.agents.acp.pi_rpc import PiError, pi_executable
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.log_redact import redact_query_secrets
from octop.infra.workspaces.local_sessions_activity import tool_activity
from octop.infra.workspaces.local_sessions_images import LocalSessionImage, cli_image_files
from octop.infra.workspaces.local_sessions_pi import prompt_pi
from octop.infra.workspaces.local_sessions_types import (
    BINARIES,
    PROVIDER_LABELS,
    LocalSessionProvider,
)

_SECRET = re.compile(
    r"(?i)((?:api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|secret|password|authorization)"
    r"[\"']?\s*[:=]\s*[\"']?(?:bearer\s+)?|\bbearer\s+)[^\s\"'&,;]+"
)


def _execution_error(
    provider: LocalSessionProvider, reason: str, exit_code: int | None = None
) -> OctopError:
    # Leave room for the localized prefix in the turn stream's 1000-char error.
    reason = _SECRET.sub(r"\1[redacted]", redact_query_secrets(reason)).strip()[-800:]
    details: dict[str, Any] = {"provider": PROVIDER_LABELS[provider], "exit_code": exit_code}
    if not reason:
        return OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE, details=details)
    details["reason"] = reason
    return OctopError.localized(
        ErrorCode.EXTERNAL_AGENT_EXECUTION_FAILED, details=details, **details
    )


async def _stderr_tail(stream: asyncio.StreamReader) -> str:
    # Drain concurrently with stdout: a full stderr pipe otherwise blocks the CLI.
    tail = b""
    while chunk := await stream.read(4096):
        tail = (tail + chunk)[-8192:]
    return tail.decode("utf-8", errors="replace")


def executable(provider: LocalSessionProvider) -> list[str]:
    if provider == "pi":
        try:
            return pi_executable()
        except FileNotFoundError as exc:
            raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE) from exc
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
        self.tool_blocks: dict[int, dict[str, Any]] = {}
        self.tool_inputs: dict[int, str] = {}

    def codex(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind == "thread.started" and event.get("thread_id"):
            self.identify(str(event["thread_id"]))
        elif kind == "error" and str(event.get("message", "")).startswith("Reconnecting..."):
            # The CLI owns reconnection and reports turn.failed if it exhausts attempts.
            return
        elif kind in ("turn.failed", "error"):
            error = event.get("error", event)
            raise _execution_error(
                "codex", str(error.get("message", kind) if isinstance(error, dict) else error)
            )
        else:
            item = event.get("item") or event
            key = str(item.get("id") or event.get("item_id") or "")
            delta = item.get("delta") or event.get("delta")
            if isinstance(delta, str):
                self.partial[key] = self.partial.get(key, "") + delta
                self.emit("delta", delta)
            elif kind in ("item.started", "item.updated", "item.completed", "agent_message"):
                text = str(item.get("text") or "")
                if item.get("type") == "agent_message" and kind in (
                    "item.completed",
                    "agent_message",
                ):
                    rest = text.removeprefix(self.partial.pop(key, ""))
                    if rest:
                        self.emit("delta", rest)
                elif item.get("type") == "reasoning" and kind == "item.completed":
                    self.emit("thinking", text)
                elif item.get("type") not in (None, "agent_message", "reasoning"):
                    activity = tool_activity(
                        item, status="completed" if kind == "item.completed" else "running"
                    )
                    self.emit("activity", activity.model_dump_json())

    def claude(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init" and event.get("session_id"):
            self.identify(str(event["session_id"]))
        elif kind == "stream_event":
            chunk = event.get("event") or {}
            chunk_type = chunk.get("type")
            index = chunk.get("index")
            if chunk_type == "message_start":
                self.partial.clear()
                self.tool_blocks.clear()
                self.tool_inputs.clear()
            elif chunk_type == "content_block_start" and isinstance(index, int):
                block = chunk.get("content_block")
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    self.tool_blocks[index] = block
                    self.emit("activity", tool_activity(block, status="running").model_dump_json())
            elif chunk_type == "content_block_stop" and isinstance(index, int):
                block = self.tool_blocks.pop(index, None)
                raw_input = self.tool_inputs.pop(index, "")
                if block is not None and raw_input:
                    try:
                        block["input"] = json.loads(raw_input)
                    except ValueError:
                        block["input"] = raw_input
                    self.emit("activity", tool_activity(block, status="running").model_dump_json())
            delta = chunk.get("delta") or {}
            if (
                isinstance(index, int)
                and index in self.tool_blocks
                and isinstance(delta.get("partial_json"), str)
            ):
                self.tool_inputs[index] = self.tool_inputs.get(index, "") + delta["partial_json"]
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
                        self.emit(
                            "activity", tool_activity(block, status="running").model_dump_json()
                        )
        elif kind == "user":
            for block in event.get("message", {}).get("content", []):
                if isinstance(block, dict) and block.get("type") == "tool_result":
                    activity = tool_activity(
                        block, status="failed" if block.get("is_error") else "completed"
                    )
                    self.emit("activity", activity.model_dump_json())
        elif kind == "result" and event.get("is_error"):
            raise _execution_error("claude_code", str(event.get("result") or event.get("subtype")))


async def prompt_cli(
    provider: LocalSessionProvider,
    cwd: str,
    native_id: str | None,
    prompt: str,
    model: str | None,
    effort: str | None,
    identify: Callable[[str], None],
    emit: Callable[[str, str], None],
    *,
    workspace_authorized: bool = False,
    images: list[LocalSessionImage] | None = None,
    session_file: Path | None = None,
) -> None:
    if provider == "pi":
        try:
            await prompt_pi(
                await asyncio.to_thread(executable, provider),
                cwd,
                native_id,
                prompt,
                model,
                effort,
                identify,
                emit,
                workspace_authorized=workspace_authorized,
                images=images or [],
                session_file=session_file,
            )
        except (PiError, OSError, ValueError) as exc:
            raise _execution_error(provider, str(exc)) from exc
        return
    async with cli_image_files((images or []) if provider == "codex" else []) as image_paths:
        command = await asyncio.to_thread(executable, provider)
        if provider == "codex":
            args = ["exec", "resume", "--json"] if native_id else ["exec", "--json", "-C", cwd]
            if workspace_authorized:
                # The caller confirmed this workspace in Oteam. Allow ordinary
                # directories without changing global Codex trust or sandbox policy.
                args.append("--skip-git-repo-check")
            if effort:
                args.extend(["-c", "model_reasoning_effort=" + json.dumps(effort)])
        else:
            args = [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
            ]
            if effort:
                args.extend(["--effort", effort])
            if native_id:
                args.extend(["--resume", native_id])
        if model:
            args.extend(["--model", model])
        if provider == "codex":
            for image_path in image_paths:
                args.extend(["--image", image_path])
            args.extend(["--", native_id, "-"] if native_id else ["--", "-"])
        elif images:
            args.extend(["--input-format", "stream-json"])
            prompt = (
                json.dumps(
                    {
                        "type": "user",
                        "message": {
                            "role": "user",
                            "content": [
                                *([{"type": "text", "text": prompt}] if prompt.strip() else []),
                                *[
                                    {
                                        "type": "image",
                                        "source": {
                                            "type": "base64",
                                            "media_type": image.mime_type,
                                            "data": image.data,
                                        },
                                    }
                                    for image in images
                                ],
                            ],
                        },
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )
        proc = await asyncio.create_subprocess_exec(
            *command,
            *args,
            cwd=cwd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=16 * 1024 * 1024,
        )
        assert proc.stderr
        stderr_task = asyncio.create_task(_stderr_tail(proc.stderr))
        try:
            assert proc.stdin and proc.stdout
            # Argument/configuration failures may close stdin before the prompt
            # is written. Still read the CLI's diagnostic instead of a pipe error.
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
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
            exit_code = await proc.wait()
            diagnostic = await stderr_task
            if exit_code:
                raise _execution_error(provider, diagnostic, exit_code)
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
            stderr_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await stderr_task
