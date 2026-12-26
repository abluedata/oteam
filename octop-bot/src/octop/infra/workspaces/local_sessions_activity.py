"""Normalize provider execution records without exposing provider-specific UI contracts."""

from __future__ import annotations

import difflib
import json
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from octop.infra.workspaces.local_sessions_types import LocalSessionActivity, LocalSessionMessage


def display(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, indent=2)


def _diff_count(diff: str, prefix: str) -> int:
    lines = diff.splitlines()
    in_hunk = not any(line.startswith("@@") for line in lines)
    count = 0
    for line in lines:
        if line.startswith("@@"):
            in_hunk = True
        elif in_hunk and line.startswith(prefix):
            count += 1
    return count


def tool_activity(
    item: dict[str, Any],
    *,
    status: Literal["running", "completed", "failed", "unknown"] = "unknown",
    fallback_id: str = "tool",
) -> LocalSessionActivity:
    name = str(item.get("name") or item.get("type") or item.get("title") or "tool")
    raw = item.get("arguments", item.get("input", item.get("raw_input", item.get("action"))))
    if isinstance(raw, str):
        try:
            args = json.loads(raw)
        except ValueError:
            args = {}
    else:
        args = raw
    if not isinstance(args, dict):
        args = {}
    lowered = name.lower()
    category: Literal["command", "file", "web", "tool"] = "tool"
    if any(word in lowered for word in ("exec", "shell", "bash", "command", "stdin")):
        category = "command"
    elif any(word in lowered for word in ("patch", "file", "read", "edit", "write")):
        category = "file"
    elif any(word in lowered for word in ("web", "search", "browse", "fetch")):
        category = "web"
    command = item.get("command") or args.get("cmd") or args.get("command")
    target = args.get("file_path") or args.get("path") or args.get("url") or args.get("query")
    title = str(command or target or item.get("title") or name)
    actual_status = item.get("status") or status
    if actual_status in ("in_progress", "pending"):
        actual_status = "running"
    if item.get("is_error") or item.get("isError") or item.get("exit_code") not in (None, 0):
        actual_status = "failed"
    if actual_status not in {"running", "completed", "failed", "unknown"}:
        actual_status = status
    changes = list(item.get("changes") or [])
    blocks = item.get("content")
    if isinstance(blocks, list):
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "diff":
                before = str(block.get("old_text") or "").splitlines()
                after = str(block.get("new_text") or "").splitlines()
                changes.append(
                    {
                        "path": block.get("path"),
                        "diff": "\n".join(difflib.unified_diff(before, after, lineterm="")),
                    }
                )
    if (
        target
        and "edit" in lowered
        and isinstance(args.get("old_string"), str)
        and isinstance(args.get("new_string"), str)
    ):
        changes.append(
            {
                "path": target,
                "diff": "\n".join(
                    difflib.unified_diff(
                        args["old_string"].splitlines(),
                        args["new_string"].splitlines(),
                        lineterm="",
                    )
                ),
            }
        )
    files = [str(c["path"]) for c in changes if isinstance(c, dict) and c.get("path")]
    patch = str(item.get("input") or "") if "patch" in lowered else ""
    for line in patch.splitlines():
        if line.startswith(("*** Update File: ", "*** Add File: ", "*** Delete File: ")):
            files.append(line.split(": ", 1)[1])
    diffs = [str(c.get("diff") or "") for c in changes if isinstance(c, dict)]
    patch_lines = patch.splitlines()
    return LocalSessionActivity(
        id=str(item.get("call_id") or item.get("tool_use_id") or item.get("id") or fallback_id),
        kind="tool",
        tool_name=name,
        title=title,
        category=category,
        status=cast(Literal["running", "completed", "failed", "unknown"], actual_status),
        input=display(command or raw or None),
        output=display(
            item.get(
                "aggregated_output",
                item.get("output", item.get("content", item.get("result", changes or None))),
            )
        ),
        files=list(dict.fromkeys(files)),
        additions=sum(line.startswith("+") for line in patch_lines)
        + sum(_diff_count(diff, "+") for diff in diffs),
        deletions=sum(line.startswith("-") for line in patch_lines)
        + sum(_diff_count(diff, "-") for diff in diffs),
    )


@dataclass
class HistoryActivities:
    messages: list[LocalSessionMessage] = field(default_factory=list)
    pending: list[LocalSessionActivity] = field(default_factory=list)
    tools: dict[str, LocalSessionActivity] = field(default_factory=dict)
    last_message: LocalSessionMessage | None = None

    def observe_codex(self, data: dict[str, Any], seq: int) -> None:
        kind = data.get("type")
        if kind in ("function_call", "custom_tool_call", "web_search_call"):
            activity = tool_activity(data, fallback_id=f"tool-{seq}")
            self.tools[activity.id] = activity
            self.pending.append(activity)
        elif kind in ("function_call_output", "custom_tool_call_output"):
            self.result(str(data.get("call_id") or ""), data.get("output"))
        elif kind == "reasoning":
            text = "\n".join(
                str(p.get("text") or "") for p in data.get("summary", []) if isinstance(p, dict)
            )
            if text:
                self.pending.append(
                    LocalSessionActivity(id=f"thinking-{seq}", kind="thinking", text=text)
                )

    def result(self, call_id: str, output: Any, is_error: bool = False) -> None:
        activity = self.tools.get(call_id)
        if activity:
            activity.output = display(output)
            failed = is_error
            if isinstance(output, dict):
                failed = (
                    failed
                    or output.get("exit_code") not in (None, 0)
                    or bool(output.get("is_error") or output.get("isError"))
                )
            elif isinstance(output, str):
                # Codex stores shell results as a JSON string or a textual envelope.
                try:
                    decoded = json.loads(output)
                except ValueError:
                    decoded = None
                if isinstance(decoded, dict):
                    metadata = decoded.get("metadata") or {}
                    failed = (
                        failed
                        or decoded.get("exit_code") not in (None, 0)
                        or bool(decoded.get("is_error") or decoded.get("isError"))
                    )
                    if isinstance(metadata, dict):
                        failed = failed or metadata.get("exit_code") not in (None, 0)
                for line in output.splitlines():
                    if line.startswith("Process exited with code "):
                        failed = (
                            failed or line.removeprefix("Process exited with code ").strip() != "0"
                        )
            activity.status = "failed" if failed else "completed"

    def observe_claude(self, blocks: Any, seq: int) -> None:
        if not isinstance(blocks, list):
            return
        for block in blocks:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_result":
                self.result(
                    str(block.get("tool_use_id") or ""),
                    block.get("content"),
                    bool(block.get("is_error")),
                )

    def attach(self, message: LocalSessionMessage, blocks: Any, seq: int, provider: str) -> None:
        if message.role == "user":
            self.flush()
            self.tools.clear()
            self.last_message = None
            return
        message.activities = self.pending
        self.pending = []
        if provider in {"claude_code", "pi"} and isinstance(blocks, list):
            for index, block in enumerate(blocks):
                if not isinstance(block, dict):
                    continue
                kind = block.get("type")
                key = f"{seq}-{index}"
                if kind == "tool_use":
                    activity = tool_activity(block, fallback_id=key)
                    self.tools[activity.id] = activity
                    message.activities.append(activity)
                elif kind in ("text", "thinking"):
                    text = str(block.get("text") or block.get("thinking") or "")
                    if text:
                        message.activities.append(
                            LocalSessionActivity(
                                id=key, kind="thinking" if kind == "thinking" else "text", text=text
                            )
                        )
        elif message.content:
            message.activities.append(
                LocalSessionActivity(id=f"text-{seq}", kind="text", text=message.content)
            )
        self.last_message = message

    def flush(self) -> None:
        if self.pending and self.last_message is None:
            self.last_message = LocalSessionMessage(
                message_id=f"execution-{len(self.messages)}", role="assistant", content=""
            )
            self.messages.append(self.last_message)
        if self.last_message is not None and self.pending:
            self.last_message.activities.extend(self.pending)
            self.pending = []
