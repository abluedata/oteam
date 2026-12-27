"""Read host CLI transcripts. Cache only file summaries, never full conversations."""

from __future__ import annotations

import json
import math
import os
import time
from dataclasses import dataclass, field
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from octop.infra.agents.acp.pi_rpc import pi_model, pi_output
from octop.infra.utils.llm_text import strip_internal_tags
from octop.infra.workspaces.local_sessions_activity import HistoryActivities
from octop.infra.workspaces.local_sessions_files import LogScan, direct_log, walk_logs
from octop.infra.workspaces.local_sessions_images import (
    image_block_markdown,
    image_text_preview,
    strip_image_labels,
)
from octop.infra.workspaces.local_sessions_pi import (
    pi_blocks,
    pi_entries,
    pi_session_root,
    pi_usage,
)
from octop.infra.workspaces.local_sessions_types import (
    HANDOFF_CLOSE,
    HANDOFF_OPEN,
    LocalSessionMessage,
    LocalSessionProvider,
)

FileProvider = Literal["codex", "claude_code", "pi"]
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


_COMMAND_TOOL_NAMES = frozenset({"exec", "exec_command", "shell", "bash", "write_stdin"})


@dataclass
class _TurnStats:
    started_at: float | None = None
    context_tokens: int | None = None
    context_window: int | None = None
    cumulative_tokens: int | None = None
    step_count: int = 0
    command_count: int = 0
    tool_count: int = 0
    tools: list[str] = field(default_factory=list)
    thoughts: list[str] = field(default_factory=list)
    last_assistant_idx: int | None = None
    activity: HistoryActivities = field(default_factory=HistoryActivities)

    def reset(self) -> None:
        self.started_at = None
        self.context_tokens = None
        self.context_window = None
        self.step_count = 0
        self.command_count = 0
        self.tool_count = 0
        self.tools.clear()
        self.thoughts.clear()
        self.last_assistant_idx = None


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


def clean_user_content(text: str) -> str:
    text = strip_image_labels(text)
    if text.startswith(_NOISE):
        return ""
    if text.startswith(HANDOFF_OPEN):
        _, marker, rest = text.partition(HANDOFF_CLOSE)
        return strip_image_labels(rest if marker else "")
    if text.startswith("[cospan delegation context]"):
        header, marker, task = text.partition("[Task]")
        if not marker:
            _, _, task = header.partition("\n\n")
        return strip_image_labels(task)
    return text


def _message(
    role: object, blocks: object, entry: dict[str, Any], seq: int, model: str, effort: str = ""
) -> LocalSessionMessage | None:
    if role not in ("user", "assistant"):
        return None
    content, thoughts, tools = [], [], []
    images: list[str] = []
    step_count = 0
    command_count = 0
    tool_count = 0
    if isinstance(blocks, str):
        content.append(blocks)
    elif isinstance(blocks, list):
        for block in blocks:
            if not isinstance(block, dict):
                continue
            kind = block.get("type")
            if kind in ("input_text", "output_text", "text") and isinstance(block.get("text"), str):
                content.append(block["text"])
            elif kind in ("input_image", "image"):
                if markup := image_block_markdown(block):
                    images.append(markup)
            elif kind == "thinking":
                thoughts.append(str(block.get("thinking") or ""))
                step_count += 1
            elif kind == "tool_use":
                name = str(block.get("name") or "tool")[:120]
                tools.append(name)
                step_count += 1
                if name.lower() in _COMMAND_TOOL_NAMES:
                    command_count += 1
                else:
                    tool_count += 1
    text = "\n".join(content)
    if role == "user":
        text = clean_user_content(text)
        if not text and not images:
            return None
    elif role == "assistant":
        text = strip_internal_tags(text)
    text = "\n\n".join(part for part in [text, *images] if part)
    if not (text.strip() or thoughts or tools):
        return None
    context_tokens: int | None = None
    usage = (
        entry.get("message", {}).get("usage") if isinstance(entry.get("message"), dict) else None
    )
    if isinstance(usage, dict):
        inp = int(usage.get("input_tokens") or 0)
        cache_read = int(usage.get("cache_read_input_tokens") or 0)
        cache_create = int(usage.get("cache_creation_input_tokens") or 0)
        out = int(usage.get("output_tokens") or 0)
        total = inp + cache_read + cache_create + out
        if total > 0:
            context_tokens = total
    return LocalSessionMessage(
        message_id=str(entry.get("uuid") or seq),
        role="user" if role == "user" else "assistant",
        content=text,
        thinking="\n".join(thoughts),
        tool_summary=", ".join(tools),
        model=model,
        effort=effort,
        created_at=timestamp(entry.get("timestamp")),
        context_tokens=context_tokens,
        step_count=step_count,
        command_count=command_count,
        tool_count=tool_count,
    )


_FAST_SUMMARY_THRESHOLD = 512 * 1024
_FAST_HEAD_MAX_BYTES = 512 * 1024
_FAST_TAIL_BYTES = 256 * 1024


def _apply_turn_stats(msg: LocalSessionMessage, turn: _TurnStats) -> None:
    if turn.context_tokens is not None:
        msg.context_tokens = turn.context_tokens
    if turn.context_window is not None:
        msg.context_window = turn.context_window
    if turn.cumulative_tokens is not None:
        msg.cumulative_tokens = turn.cumulative_tokens
    if turn.step_count:
        msg.step_count = turn.step_count
    if turn.command_count:
        msg.command_count = turn.command_count
    if turn.tool_count:
        msg.tool_count = turn.tool_count
    if turn.tools and not msg.tool_summary:
        msg.tool_summary = ", ".join(turn.tools)
    if turn.thoughts and not msg.thinking:
        msg.thinking = "\n".join(turn.thoughts)


def _consume_line(
    line: bytes,
    index: int,
    provider: FileProvider,
    meta: ExternalSession,
    messages: list[LocalSessionMessage],
    *,
    history: bool,
    turn: _TurnStats | None = None,
) -> None:
    if provider == "codex":
        if not history:
            if (
                b'"session_meta"' not in line
                and b'"turn_context"' not in line
                and (b'"response_item"' not in line or b'"message"' not in line)
            ):
                return
        elif (
            b'"session_meta"' not in line
            and b'"turn_context"' not in line
            and b'"response_item"' not in line
            and b'"event_msg"' not in line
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
        if history and turn is not None and kind == "response_item":
            turn.activity.observe_codex(data, index)
        if kind == "session_meta":
            meta.native_id = str(data.get("id") or "")
            meta.cwd = str(data.get("cwd") or "")
            git = data.get("git")
            if isinstance(git, dict) and isinstance(git.get("branch"), str):
                meta.branch = git["branch"]
            meta.model = str(data.get("model") or data.get("model_provider") or "")
            if turn is not None and isinstance(data.get("context_window"), int):
                turn.context_window = data["context_window"]
        if kind == "turn_context":
            if data.get("model"):
                meta.model = str(data["model"])
            turn_effort = data.get("effort") or data.get("reasoning_effort")
            if isinstance(turn_effort, str) and turn_effort.strip():
                meta.effort = turn_effort.strip()
        if history and turn is not None:
            sub = data.get("type")
            if kind == "event_msg" and sub == "task_started":
                turn.reset()
                if isinstance(data.get("started_at"), (int, float)):
                    turn.started_at = float(data["started_at"])
                if isinstance(data.get("model_context_window"), int):
                    turn.context_window = data["model_context_window"]
                return
            if kind == "event_msg" and sub == "token_count":
                info = data.get("info")
                if isinstance(info, dict):
                    if isinstance(info.get("model_context_window"), int):
                        turn.context_window = info["model_context_window"]
                    last_usage = info.get("last_token_usage")
                    if isinstance(last_usage, dict):
                        tokens = last_usage.get("total_tokens") or last_usage.get("input_tokens")
                        if isinstance(tokens, int) and tokens > 0:
                            turn.context_tokens = tokens
                    total_usage = info.get("total_token_usage")
                    if isinstance(total_usage, dict):
                        cum = total_usage.get("total_tokens")
                        if isinstance(cum, int) and cum > 0:
                            turn.cumulative_tokens = cum
                return
            if kind == "response_item" and sub in ("function_call", "custom_tool_call"):
                name = str(data.get("name") or "tool")[:120]
                turn.step_count += 1
                if name.lower() in _COMMAND_TOOL_NAMES:
                    turn.command_count += 1
                else:
                    turn.tool_count += 1
                turn.tools.append(name)
                return
            if kind == "response_item" and sub == "reasoning":
                turn.step_count += 1
                summary = data.get("summary")
                if isinstance(summary, list):
                    for part in summary:
                        if (
                            isinstance(part, dict)
                            and isinstance(part.get("text"), str)
                            and part["text"].strip()
                        ):
                            turn.thoughts.append(part["text"].strip())
                return
            if kind == "event_msg" and sub == "task_complete":
                if turn.last_assistant_idx is not None and turn.last_assistant_idx < len(messages):
                    target = messages[turn.last_assistant_idx]
                    _apply_turn_stats(target, turn)
                    dur = data.get("duration_ms")
                    if isinstance(dur, (int, float)) and dur >= 0:
                        target.duration_ms = int(dur)
                    elif isinstance(data.get("completed_at"), (int, float)) and isinstance(
                        data.get("started_at"), (int, float)
                    ):
                        target.duration_ms = max(
                            0, int((data["completed_at"] - data["started_at"]) * 1000)
                        )
                turn.reset()
                return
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
    if history and turn is not None and provider == "claude_code":
        turn.activity.observe_claude(data.get("content"), index)
    message = _message(role, data.get("content"), entry, index, meta.model, meta.effort)
    if message is None:
        return
    if message.role == "user" and not meta.title:
        meta.title = image_text_preview(message.content).splitlines()[0][:80]
    meta.preview = image_text_preview(message.content or message.tool_summary or message.thinking)[
        :200
    ]
    meta.updated_at = message.created_at or meta.updated_at
    if history:
        if turn is not None:
            turn.activity.attach(message, data.get("content"), index, provider)
        if message.role == "user" and turn is not None:
            turn.reset()
        elif message.role == "assistant" and turn is not None and provider == "codex":
            _apply_turn_stats(message, turn)
            turn.last_assistant_idx = len(messages)
        messages.append(message)


def _read_pi(file: Path, *, history: bool) -> tuple[ExternalSession, list[LocalSessionMessage]]:
    meta = ExternalSession("pi", file=file)
    activities = HistoryActivities()
    for index, entry in enumerate(pi_entries(file, history=history)):
        kind = entry["type"]
        if kind == "session":
            meta.native_id = entry["id"]
            meta.cwd = str(entry.get("cwd") or "")
        elif kind == "model_change":
            meta.model = pi_model(entry.get("provider"), entry.get("modelId"))
        elif kind == "thinking_level_change":
            meta.effort = str(entry.get("thinkingLevel") or "")
        elif kind == "session_info" and entry.get("name"):
            meta.title = str(entry["name"]).strip()[:80]
        elif kind == "message" and isinstance(data := entry.get("message"), dict):
            role = data.get("role")
            if role == "toolResult" and history:
                activities.result(
                    str(data.get("toolCallId")),
                    pi_output(data.get("content")),
                    bool(data.get("isError")),
                )
            if role not in ("user", "assistant"):
                continue
            model = pi_model(data.get("provider"), data.get("model")) or meta.model
            effort = str(data.get("thinkingLevel") or meta.effort)
            if role == "assistant":
                meta.model = model
            meta.effort = effort
            blocks = pi_blocks(data.get("content"))
            ts = entry.get("timestamp")
            if ts is None and isinstance(data.get("timestamp"), int):
                ts = data["timestamp"] // 1000
            msg = _message(
                role, blocks, {"uuid": entry.get("id"), "timestamp": ts}, index, model, effort
            )
            if msg is None:
                continue
            if msg.role == "user" and not meta.title:
                meta.title = image_text_preview(msg.content).splitlines()[0][:80]
            meta.preview = image_text_preview(msg.content or msg.tool_summary or msg.thinking)[:200]
            meta.updated_at = msg.created_at or meta.updated_at
            if history:
                msg.context_tokens = pi_usage(data)
                activities.attach(msg, blocks, index, "pi")
                activities.messages.append(msg)
    if not meta.preview:
        meta.native_id = ""
    return meta, activities.messages


def read_pi_messages(file_path: Path) -> list[LocalSessionMessage]:
    return _read_pi(file_path, history=True)[1]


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
    turn = _TurnStats() if history else None
    if turn is not None:
        turn.activity.messages = messages
    with file.open("rb") as stream:
        for index, line in enumerate(stream):
            _consume_line(line, index, provider, meta, messages, history=history, turn=turn)
    if turn is not None:
        turn.activity.flush()
    return meta, messages


def read_codex_messages(file_path: Path) -> list[LocalSessionMessage]:
    return _read(file_path, "codex", history=True)[1]


def read_claude_messages(file_path: Path) -> list[LocalSessionMessage]:
    return _read(file_path, "claude_code", history=True)[1]


def _read_summary(
    path: Path, provider: FileProvider, mtime_ns: int, size: int, ctime_ns: int
) -> ExternalSession:
    meta: ExternalSession | None = None
    if provider == "pi":
        meta, _ = _read_pi(path, history=False)
    elif size > _FAST_SUMMARY_THRESHOLD:
        meta = _read_fast_summary(path, provider, size)
    if meta is None:
        meta, _ = _read(path, provider, history=False)
    if meta.updated_at is None:
        meta.updated_at = mtime_ns // 1_000_000_000
    return meta


_SUMMARY_LIMIT = 8192
_summary = lru_cache(maxsize=_SUMMARY_LIMIT)(_read_summary)


@lru_cache(maxsize=8192)
def _codex_open_turn(path: Path, mtime_ns: int, size: int, ctime_ns: int) -> bool:
    # A tool result can push the start marker outside the fast summary tail.
    # Scan backwards, retaining only small split lifecycle records.
    with path.open("rb") as stream:
        suffix = b""
        while size:
            length = min(size, 65536)
            size -= length
            stream.seek(size)
            lines = (stream.read(length) + suffix).split(b"\n")
            suffix = lines.pop(0)[:65536] if size else b""
            for line in reversed(lines):
                if b'"event_msg"' not in line or not (b'"task_' in line or b'"turn_' in line):
                    continue
                try:
                    event = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if not isinstance(event, dict) or event.get("type") != "event_msg":
                    continue
                payload = event.get("payload")
                if not isinstance(payload, dict):
                    continue
                kind = payload.get("type")
                if kind == "task_started":
                    return True
                if kind in ("task_complete", "turn_aborted", "task_failed", "turn_failed"):
                    return False
    return False


def native_codex_running(item: ExternalSession, finished_at: int | None = None) -> bool:
    if item.provider != "codex" or not item.file:
        return False
    try:
        stat = item.file.stat()
        # A failed or cancelled exec can exit without writing a terminal event.
        if finished_at is not None and int(stat.st_mtime) <= finished_at:
            return False
        # Evaluate freshness outside the cache so crashed clients age out.
        return time.time() - stat.st_mtime < 1800 and _codex_open_turn(
            item.file, stat.st_mtime_ns, stat.st_size, stat.st_ctime_ns
        )
    except OSError:
        return False


def file_sessions(keys: set[str] | None = None) -> list[ExternalSession]:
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
        ("pi", pi_session_root()),
    )
    # Keep repeated scans larger than the LRU from evicting every hit.
    # Leave room for recent edits and directly opened sessions.
    cache_budget = _SUMMARY_LIMIT - 128
    for provider, directory in sources:
        wanted = (
            None
            if keys is None
            else {k.partition(":")[2] for k in keys if k.startswith(provider + ":")}
        )
        if wanted is not None and not wanted:
            continue
        try:
            root = directory.resolve()
        except (OSError, RuntimeError):
            continue
        if wanted:
            selected: list[ExternalSession] = []
            for sid in wanted:
                hint = direct_log(provider, root, sid)
                if hint is None:
                    break
                path, mtime_ns, size, ctime_ns = hint
                try:
                    session = _summary(path, provider, mtime_ns, size, ctime_ns)
                except OSError:
                    break
                if session.native_id != sid or not session.cwd:
                    break
                selected.append(session)
            else:
                result.extend(selected)
                continue
        scan = LogScan(root)
        for path, mtime_ns, size, ctime_ns in walk_logs(root, scan.versions):
            read = _summary if cache_budget > 0 else _read_summary
            cache_budget -= 1
            try:
                session = read(path, provider, mtime_ns, size, ctime_ns)
            except OSError:
                continue
            if session.native_id and session.cwd:
                scan.add(session.native_id, path)
                if wanted is None or session.native_id in wanted:
                    result.append(session)
        scan.publish(provider)
    return result
