"""Pi JSONL sessions are append-only trees. Expose just the selected branch."""

from __future__ import annotations

import asyncio
import json
import os
import re
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

from octop.infra.agents.acp.pi_rpc import (
    EDIT_TOOLS,
    READ_TOOLS,
    PiError,
    allow_pi_file,
    open_pi,
    pi_output,
    tool_request,
)
from octop.infra.workspaces.local_sessions_activity import tool_activity
from octop.infra.workspaces.local_sessions_images import LocalSessionImage


def pi_session_root() -> Path:
    agent_dir = Path(os.environ.get("PI_CODING_AGENT_DIR") or "~/.pi/agent").expanduser()
    override = os.environ.get("OCTOP_PI_SESSIONS_DIR") or os.environ.get(
        "PI_CODING_AGENT_SESSION_DIR"
    )
    if override:
        return Path(override).expanduser()
    try:
        settings = json.loads((agent_dir / "settings.json").read_bytes())
        folder = settings.get("sessionDir") if isinstance(settings, dict) else None
        if isinstance(folder, str) and Path(folder).expanduser().is_absolute():
            return Path(folder).expanduser()
    except (OSError, ValueError, RecursionError, RuntimeError):
        pass
    return agent_dir / "sessions"


def valid_pi_id(value: Any) -> bool:
    # Never allow Pi's --session path syntax, option names or ambiguous partial ids here.
    return isinstance(value, str) and bool(re.fullmatch(r"[a-zA-Z0-9_][\w.-]{0,199}", value))


def pi_entries(path: Path, *, history: bool = True) -> Iterator[dict[str, Any]]:
    entries: dict[str, tuple[str | None, dict[str, Any]]] = {}
    leaf: str | None = None
    with path.open("rb") as stream:
        for index, line in enumerate(stream):
            try:
                entry = json.loads(line)
            except (ValueError, RecursionError):
                if not index:
                    return
                continue
            if not isinstance(entry, dict):
                if not index:
                    return
                continue
            if not index:
                if entry.get("type") != "session" or not valid_pi_id(entry.get("id")):
                    return
                yield entry
                continue
            # Pre-v2 sessions are linear and omit id/parentId.
            key = entry.get("id", f"line-{index}")
            parent = entry.get("parentId", leaf)
            if not isinstance(key, str) or (parent is not None and not isinstance(parent, str)):
                continue
            if key in entries or entry.get("type") == "session":
                continue
            if entry.get("type") not in {
                "message",
                "model_change",
                "thinking_level_change",
                "session_info",
            }:
                entry = {}
            if not history and entry.get("type") == "message":
                # Keep the parent link even when dropping a large tool result.
                # A later message may still branch from this exact node.
                msg = entry.get("message")
                if not isinstance(msg, dict) or msg.get("role") not in ("user", "assistant"):
                    entry = {}
                elif isinstance(msg.get("content"), list):
                    for block in msg["content"]:
                        if isinstance(block, dict):
                            block.pop("arguments", None)
                            block.pop("thinkingSignature", None)
            entries[key] = (parent, entry)
            leaf = key
    branch = []
    while leaf is not None and leaf in entries:
        leaf, entry = entries.pop(leaf)
        if entry:
            branch.append(entry)
    yield from reversed(branch)


def pi_blocks(content: Any) -> Any:
    """Use the block format understood by the shared activity and message readers."""
    if not isinstance(content, list):
        return content
    blocks = []
    for block in content:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == "toolCall":
            args = block.get("arguments")
            if block.get("name") == "edit" and isinstance(args, dict):
                args = {
                    **args,
                    "old_string": args.get("oldText"),
                    "new_string": args.get("newText"),
                }
            block = {
                "type": "tool_use",
                "name": block.get("name"),
                "id": block.get("id"),
                "input": args,
            }
        elif kind == "image":
            block = {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": block.get("mimeType"),
                    "data": block.get("data"),
                },
            }
        blocks.append(block)
    return blocks


def pi_usage(message: dict[str, Any]) -> int | None:
    usage = message.get("usage")
    if not isinstance(usage, dict):
        return None
    total = usage.get("totalTokens")
    if not isinstance(total, int) or total <= 0:
        total = sum(
            v
            for k in ("input", "output", "cacheRead", "cacheWrite")
            if isinstance(v := usage.get(k), int)
        )
    return total if total > 0 else None


def _session_args(cwd: Path, native_id: str | None, file: Path | None) -> list[str]:
    root = pi_session_root().resolve()
    if not native_id:
        safe = re.sub(r"[/\\:]", "-", str(cwd.resolve()).lstrip("/\\"))
        return ["--session-dir", str(root / f"--{safe}--")]
    # Passing a partial ID to Pi can select a different workspace or start a new session.
    if file and not file.is_symlink() and file.resolve(strict=True).is_relative_to(root):
        header = next(pi_entries(file), {})
        folder = header.get("cwd")
        if (
            header.get("id") == native_id
            and isinstance(folder, str)
            and Path(folder).resolve() == cwd.resolve()
        ):
            return ["--session", str(file.resolve())]
    raise PiError("Pi session is missing or has changed")


async def prompt_pi(
    executable: list[str],
    cwd: str,
    native_id: str | None,
    prompt: str,
    model: str | None,
    effort: str | None,
    identify: Callable[[str], None],
    emit: Callable[[str, str], None],
    *,
    workspace_authorized: bool,
    images: list[LocalSessionImage],
    session_file: Path | None,
) -> None:
    async def dialog(event: dict[str, Any]) -> dict[str, Any]:
        call = tool_request(event)
        if call is None:
            return {"cancelled": True}
        allowed = await asyncio.to_thread(
            allow_pi_file, Path(cwd), call["name"], call["args"], workspace_authorized
        )
        return {"confirmed": allowed}

    args = await asyncio.to_thread(_session_args, Path(cwd), native_id, session_file)
    tools = READ_TOOLS + (EDIT_TOOLS if workspace_authorized else ())
    async with open_pi(executable, cwd, args, tools=tools, dialog=dialog) as rpc:
        state = await rpc.request("get_state")
        sid = state.get("sessionId")
        if not valid_pi_id(sid) or (native_id and sid != native_id):
            raise PiError("Unexpected Pi session id")
        if model:
            await rpc.set_model(model)
        if effort:
            await rpc.set_effort(effort)
        identify(str(sid))
        attachments = [
            {"type": "image", "mimeType": img.mime_type, "data": img.data} for img in images
        ]
        pending: dict[str, dict[str, Any]] = {}
        async for event in rpc.prompt(prompt, attachments):
            kind = event["type"]
            if kind in ("delta", "thinking"):
                emit(kind, event["text"])
                continue
            key = event["toolCallId"]
            done = kind == "tool_execution_end"
            if kind == "tool_execution_start":
                pending[key] = pi_blocks(
                    [
                        {
                            "type": "toolCall",
                            "id": key,
                            "name": event["toolName"],
                            "arguments": event.get("args"),
                        }
                    ]
                )[0]
            item = pending.get(key, {"id": key, "name": event.get("toolName")})
            result = event.get("result" if done else "partialResult")
            if isinstance(result, dict):
                item["output"] = pi_output(result.get("content"))
            item["isError"] = event.get("isError")
            activity = tool_activity(item, status="completed" if done else "running")
            emit("activity", activity.model_dump_json())
            if done:
                pending.pop(key, None)
