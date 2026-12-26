"""Direct, single-session transport for the installed Pi coding CLI."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import shutil
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

from octop.infra.agents.settings.acp import host_cli_path

type Record = dict[str, Any]
type Dialog = Callable[[Record], Awaitable[Record]]
READ_TOOLS = ("read", "ls", "find", "grep")
EDIT_TOOLS = ("write", "edit")


class PiError(Exception):
    """Pi rejected a request or ended without a successful assistant response."""


def pi_executable() -> list[str]:
    path = host_cli_path(os.environ.get("PATH", ""))
    found = shutil.which("pi", path=path)
    if found:
        binary = Path(found)
        if binary.suffix.lower() not in {".cmd", ".bat"}:
            return [found]
        # Avoid cmd.exe expansion for npm shims on Windows.
        node = shutil.which("node", path=path)
        for scope in ("@earendil-works", "@mariozechner"):
            dist = binary.parent / "node_modules" / scope / "pi-coding-agent" / "dist"
            for script in (dist / "bundle" / "cli.js", dist / "cli.js"):
                if node and script.is_file():
                    return [node, str(script)]
    raise FileNotFoundError("pi")


def pi_model(provider: Any, model: Any) -> str:
    if not isinstance(model, str) or not model:
        return ""
    return f"{provider}/{model}" if isinstance(provider, str) and provider else model


def pi_output(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "\n".join(
        block["text"]
        for block in content
        if isinstance(block, dict)
        and block.get("type") == "text"
        and isinstance(block.get("text"), str)
    )


async def _stderr_tail(stream: asyncio.StreamReader) -> str:
    tail = b""
    while chunk := await stream.read(4096):
        tail = (tail + chunk)[-4096:]
    return tail.decode(errors="replace").strip()


class PiRpc:
    """One reader owns stdout. A prompt can produce events even before its response."""

    def __init__(self, proc: asyncio.subprocess.Process, dialog: Dialog | None):
        self.proc = proc
        self.dialog = dialog
        self.ready = dialog is None
        self.sequence = 0
        assert proc.stderr
        self.diagnostic = asyncio.create_task(_stderr_tail(proc.stderr))

    async def send(self, body: Record) -> None:
        assert self.proc.stdin
        self.proc.stdin.write(json.dumps(body, ensure_ascii=False).encode() + b"\n")
        await self.proc.stdin.drain()

    async def read(self) -> Record:
        assert self.proc.stdout
        while line := await self.proc.stdout.readline():
            try:
                event = json.loads(line)
            except (ValueError, RecursionError):
                continue
            if not isinstance(event, dict):
                continue
            if event.get("type") != "extension_ui_request":
                return event
            if event.get("method") == "notify" and event.get("message") == "oteam-tools-ready":
                self.ready = True
            if event.get("method") in ("select", "confirm", "input", "editor"):
                answer = await self.dialog(event) if self.dialog else {"cancelled": True}
                await self.send({"type": "extension_ui_response", "id": event["id"], **answer})
        raise PiError(await self.diagnostic or "Pi RPC connection closed")

    async def issue(self, command: str, **fields: Any) -> str:
        self.sequence += 1
        key = str(self.sequence)
        await self.send({"id": key, "type": command, **fields})
        return key

    @staticmethod
    def result(event: Record) -> Record:
        if not event.get("success"):
            raise PiError(str(event.get("error") or "Pi RPC failed"))
        data = event.get("data")
        return data if isinstance(data, dict) else {}

    async def request(self, command: str, **fields: Any) -> Record:
        async with asyncio.timeout(30):
            key = await self.issue(command, **fields)
            while True:
                event = await self.read()
                if event.get("type") == "response" and event.get("id") == key:
                    return self.result(event)

    async def set_model(self, model: str) -> None:
        provider, _, name = model.partition("/")
        if not provider or not name:
            raise PiError("Pi expects a provider/model identifier")
        await self.request("set_model", provider=provider, modelId=name)

    async def set_effort(self, effort: str) -> None:
        levels = await self.request("get_available_thinking_levels")
        if effort not in levels.get("levels", []):
            raise PiError("Unsupported Pi thinking level")
        await self.request("set_thinking_level", level=effort)

    async def prompt(self, text: str, images: list[Record]) -> AsyncIterator[Record]:
        if not self.ready:
            raise PiError("Pi approval extension did not start")
        key = await self.issue("prompt", message=text, images=images)
        partial: dict[int, str] = {}
        error = ""
        completed = False
        while True:
            event = await self.read()
            kind = event.get("type")
            if kind == "response" and event.get("id") == key:
                if self.result(event).get("disposition") == "handled":
                    raise PiError("Pi did not start a model turn")
            elif kind == "message_start":
                partial.clear()
            elif kind == "message_update":
                update = event.get("assistantMessageEvent") or {}
                sub = update.get("type")
                if sub in ("text_delta", "thinking_delta") and (delta := update.get("delta")):
                    index = update.get("contentIndex", 0)
                    partial[index] = partial.get(index, "") + delta
                    yield {"type": "delta" if sub == "text_delta" else "thinking", "text": delta}
            elif kind == "message_end":
                message = event.get("message", {})
                if message.get("role") != "assistant":
                    continue
                reason = message.get("stopReason")
                error = ""
                if reason in ("error", "aborted", "length"):
                    error = str(message.get("errorMessage") or f"Pi stopped: {reason}")
                completed = reason == "stop"
                for index, block in enumerate(message.get("content") or []):
                    if not isinstance(block, dict) or block.get("type") not in ("text", "thinking"):
                        continue
                    field = block["type"]
                    rest = str(block.get(field) or "").removeprefix(partial.get(index, ""))
                    if rest:
                        yield {"type": "delta" if field == "text" else field, "text": rest}
                partial.clear()
            elif kind in ("tool_execution_start", "tool_execution_update", "tool_execution_end"):
                yield event
            elif kind == "agent_settled":
                # agent_end may be followed by an automatic retry or compaction.
                if event.get("aborted") or error or not completed:
                    raise PiError(error or "Pi stopped before completing the reply")
                return

    async def close(self) -> None:
        if self.proc.stdin:
            self.proc.stdin.close()
        for action in (None, self.proc.terminate, self.proc.kill):
            if self.proc.returncode is not None:
                break
            if action:
                with contextlib.suppress(ProcessLookupError):
                    action()
            try:
                await asyncio.wait_for(self.proc.wait(), 1)
            except TimeoutError:
                continue
        self.diagnostic.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await self.diagnostic


@contextlib.asynccontextmanager
async def open_pi(
    executable: list[str],
    cwd: str,
    session_args: list[str],
    *,
    tools: tuple[str, ...] = (),
    dialog: Dialog | None = None,
    env: dict[str, str] | None = None,
    specs: str = "",
) -> AsyncIterator[PiRpc]:
    # No default tools, automatic project trust or MCP. The approval extension
    # must acknowledge startup before a model can use the explicit allowlist.
    args = [
        "--mode",
        "rpc",
        "--offline",
        "--no-approve",
        "--no-tools",
        "--no-mcp",
        "--no-extensions",
        "--no-skills",
        "--no-context-files",
        "--no-prompt-templates",
        "--no-themes",
        *session_args,
    ]
    launch_env = dict(os.environ if env is None else env)
    launch_env["PATH"] = await asyncio.to_thread(host_cli_path, launch_env.get("PATH", ""))
    if tools and dialog:
        args.extend(
            [
                "--tools",
                ",".join(tools),
                "--extension",
                str(Path(__file__).with_name("pi_tools.mjs")),
            ]
        )
        launch_env["OTEAM_PI_TOOLS"] = json.dumps(tools)
        launch_env["OTEAM_PI_SPECS"] = specs
    proc = await asyncio.create_subprocess_exec(
        *executable,
        *args,
        cwd=cwd,
        env=launch_env,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        limit=48 * 1024 * 1024,
    )
    rpc = PiRpc(proc, dialog if tools else None)
    try:
        yield rpc
    finally:
        await rpc.close()


def tool_request(event: Record) -> Record | None:
    if event.get("method") != "confirm" or event.get("title") != "oteam":
        return None
    try:
        body = json.loads(event.get("message", ""))
    except (TypeError, ValueError, RecursionError):
        return None
    if not isinstance(body, dict) or not isinstance(body.get("args"), dict):
        return None
    if not all(isinstance(body.get(k), str) and body[k] for k in ("name", "id")):
        return None
    return body


def allow_pi_file(cwd: Path, name: str, args: Record, authorized: bool) -> bool:
    """Check Pi's filesystem arguments before allowing an unattended operation."""
    if name not in READ_TOOLS and (not authorized or name not in EDIT_TOOLS):
        return False
    raw = args.get("path", "." if name in ("ls", "find", "grep") else "")
    if not isinstance(raw, str) or not raw or raw.startswith(("~", "@")):
        return False
    # Reject path variants that Pi expands differently from pathlib.
    if re.search(r"[\x00-\x1f\u00a0\u2000-\u200a\u202f\u205f\u3000]", raw):
        return False
    if os.name != "nt" and "\\" in raw:
        return False
    glob = args.get("pattern" if name == "find" else "glob")
    if glob is not None and (
        not isinstance(glob, str)
        or ".." in glob
        or glob.startswith(("/", "~", "@", "-"))
        or "\\" in glob
    ):
        return False
    try:
        base = cwd.resolve(strict=True)
        path = Path(raw)
        if ".." in path.parts:
            return False
        candidate = base / path
        for part in (candidate.relative_to(base), candidate.resolve().relative_to(base)):
            if any(p.casefold() == ".git" for p in part.parts):
                return False
        return (
            not candidate.exists()
            or candidate.is_dir()
            or (candidate.is_file() and candidate.stat().st_nlink == 1)
        )
    except (ValueError, OSError, RuntimeError):
        return False
