"""Read host CLI transcripts. Cache only file summaries, never full conversations."""

from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from octop.infra.workspaces.local_sessions_types import LocalSessionMessage, LocalSessionProvider

FileProvider = Literal["codex", "claude_code"]
_NOISE = (
    "# AGENTS.md instructions",
    "<environment_context>",
    "<INSTRUCTIONS>",
    "<permissions instructions>",
    "<collaboration_mode>",
    "<command-name>",
    "<local-command-",
    "<command-message>",
)


@dataclass
class ExternalSession:
    provider: LocalSessionProvider
    native_id: str = ""
    cwd: str = ""
    title: str = ""
    preview: str = ""
    model: str = ""
    effort: str = ""
    branch: str | None = None
    updated_at: int | None = None
    file: Path | None = None


def timestamp(value: object) -> int | None:
    if isinstance(value, int) or (isinstance(value, float) and math.isfinite(value)):
        return int(value)
    if isinstance(value, str):
        try:
            return int(datetime.fromisoformat(value).timestamp())
        except (ValueError, OSError, OverflowError):
            pass
    return None


def _user_content(text: str) -> str:
    text = text.strip()
    if text.startswith(_NOISE):
        return ""
    if text.startswith("[cospan delegation context]"):
        header, marker, task = text.partition("[Task]")
        if not marker:
            _, _, task = header.partition("\n\n")
        return task.strip()
    return text


def _message(
    role: object, blocks: object, entry: dict[str, Any], seq: int, model: str, effort: str = ""
) -> LocalSessionMessage | None:
    if role not in ("user", "assistant"):
        return None
    content, thoughts, tools = [], [], []
    if isinstance(blocks, str):
        content.append(blocks)
    elif isinstance(blocks, list):
        for block in blocks:
            if not isinstance(block, dict):
                continue
            kind = block.get("type")
            if kind in ("input_text", "output_text", "text") and isinstance(block.get("text"), str):
                content.append(block["text"])
            elif kind == "thinking":
                thoughts.append(str(block.get("thinking") or ""))
            elif kind == "tool_use":
                tools.append(str(block.get("name") or "tool")[:120])
    text = "\n".join(content)
    if role == "user":
        text = _user_content(text)
        if not text:
            return None
    if not (text.strip() or thoughts or tools):
        return None
    return LocalSessionMessage(
        message_id=str(entry.get("uuid") or seq),
        role="user" if role == "user" else "assistant",
        content=text,
        thinking="\n".join(thoughts),
        tool_summary=", ".join(tools),
        model=model,
        effort=effort,
        created_at=timestamp(entry.get("timestamp")),
    )


_FAST_SUMMARY_THRESHOLD = 512 * 1024
_FAST_HEAD_MAX_BYTES = 512 * 1024
_FAST_TAIL_BYTES = 256 * 1024


def _consume_line(
    line: bytes,
    index: int,
    provider: FileProvider,
    meta: ExternalSession,
    messages: list[LocalSessionMessage],
    *,
    history: bool,
) -> None:
    if provider == "codex":
        if (
            b'"session_meta"' not in line
            and b'"turn_context"' not in line
            and (b'"response_item"' not in line or b'"message"' not in line)
        ):
            return
    elif b'"user"' not in line and b'"assistant"' not in line:
        return
    try:
        entry = json.loads(line)
    except (ValueError, UnicodeError, RecursionError):
        return
    if not isinstance(entry, dict):
        return
    kind = entry.get("type")
    if provider == "codex":
        data = entry.get("payload")
        if not isinstance(data, dict):
            return
        if kind == "session_meta":
            meta.native_id = str(data.get("id") or "")
            meta.cwd = str(data.get("cwd") or "")
            git = data.get("git")
            if isinstance(git, dict) and isinstance(git.get("branch"), str):
                meta.branch = git["branch"]
            meta.model = str(data.get("model") or data.get("model_provider") or "")
        if kind == "turn_context":
            if data.get("model"):
                meta.model = str(data["model"])
            turn_effort = data.get("effort") or data.get("reasoning_effort")
            if isinstance(turn_effort, str) and turn_effort.strip():
                meta.effort = turn_effort.strip()
        if kind != "response_item" or data.get("type") != "message":
            return
        role = data.get("role")
    else:
        if kind not in ("user", "assistant") or entry.get("isMeta") or entry.get("isSidechain"):
            return
        data = entry.get("message")
        if not isinstance(data, dict):
            return
        meta.native_id = str(entry.get("sessionId") or meta.native_id)
        meta.cwd = str(entry.get("cwd") or meta.cwd)
        if isinstance(entry.get("gitBranch"), str) and entry["gitBranch"]:
            meta.branch = entry["gitBranch"]
        meta.model = str(data.get("model") or meta.model)
        entry_effort = entry.get("effort")
        if isinstance(entry_effort, str) and entry_effort.strip():
            meta.effort = entry_effort.strip()
        role = kind
    message = _message(role, data.get("content"), entry, index, meta.model, meta.effort)
    if message is None:
        return
    if message.role == "user" and not meta.title:
        meta.title = message.content.strip().splitlines()[0][:80]
    meta.preview = (message.content or message.tool_summary or message.thinking).strip()[:200]
    meta.updated_at = message.created_at or meta.updated_at
    if history:
        messages.append(message)


def _read_fast_summary(file: Path, provider: FileProvider, size: int) -> ExternalSession | None:
    meta = ExternalSession(provider, file=file)
    sink: list[LocalSessionMessage] = []
    with file.open("rb") as stream:
        head_read = 0
        for idx, line in enumerate(stream):
            _consume_line(line, idx, provider, meta, sink, history=False)
            head_read += len(line)
            if (meta.native_id and meta.cwd and meta.title) or head_read >= _FAST_HEAD_MAX_BYTES:
                break
        if not (meta.native_id and meta.cwd and meta.title):
            return None
        tail_start = max(head_read, size - _FAST_TAIL_BYTES)
        stream.seek(tail_start)
        tail = stream.read(size - tail_start)
        tail_lines = tail.splitlines()
        if tail_start > head_read and len(tail_lines) > 1:
            tail_lines = tail_lines[1:]
        for idx, line in enumerate(tail_lines):
            _consume_line(line, idx, provider, meta, sink, history=False)
    return meta if meta.preview else None


def _read(
    file: Path, provider: FileProvider, *, history: bool
) -> tuple[ExternalSession, list[LocalSessionMessage]]:
    meta = ExternalSession(provider, file=file)
    messages: list[LocalSessionMessage] = []
    with file.open("rb") as stream:
        for index, line in enumerate(stream):
            _consume_line(line, index, provider, meta, messages, history=history)
    return meta, messages


def read_codex_messages(file_path: Path) -> list[LocalSessionMessage]:
    return _read(file_path, "codex", history=True)[1]


def read_claude_messages(file_path: Path) -> list[LocalSessionMessage]:
    return _read(file_path, "claude_code", history=True)[1]


@lru_cache(maxsize=8192)
def _summary(path: Path, provider: FileProvider, mtime_ns: int, size: int) -> ExternalSession:
    meta: ExternalSession | None = None
    if size > _FAST_SUMMARY_THRESHOLD:
        meta = _read_fast_summary(path, provider, size)
    if meta is None:
        meta, _ = _read(path, provider, history=False)
    if meta.updated_at is None:
        meta.updated_at = mtime_ns // 1_000_000_000
    return meta


def _walk_jsonl(directory: Path) -> list[tuple[Path, int, int]]:
    if not directory.is_dir():
        return []
    found: list[tuple[Path, int, int]] = []
    stack: list[Path] = [directory]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_symlink():
                            resolved = Path(entry.path).resolve()
                            if not resolved.is_relative_to(directory):
                                continue
                            if resolved.is_dir():
                                stack.append(resolved)
                            elif resolved.is_file() and entry.name.endswith(".jsonl"):
                                st = resolved.stat()
                                found.append((resolved, st.st_mtime_ns, st.st_size))
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.name.endswith(".jsonl") and entry.is_file(follow_symlinks=False):
                            st = entry.stat(follow_symlinks=False)
                            found.append((Path(entry.path), st.st_mtime_ns, st.st_size))
                    except OSError:
                        continue
        except OSError:
            continue
    return found


def file_sessions() -> list[ExternalSession]:
    result: list[ExternalSession] = []
    sources: tuple[tuple[FileProvider, Path], ...] = (
        (
            "codex",
            Path(os.environ.get("OCTOP_CODEX_SESSIONS_DIR", Path.home() / ".codex/sessions")),
        ),
        (
            "claude_code",
            Path(os.environ.get("OCTOP_CLAUDE_PROJECTS_DIR", Path.home() / ".claude/projects")),
        ),
    )
    for provider, directory in sources:
        try:
            root = directory.resolve()
        except OSError:
            continue
        for path, mtime_ns, size in _walk_jsonl(root):
            try:
                session = _summary(path, provider, mtime_ns, size)
                if session.native_id and session.cwd:
                    result.append(session)
            except OSError:
                continue
    return result
