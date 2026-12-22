"""Preserve managed ACP tool inputs and results for chat and checkpoint history."""

from __future__ import annotations

import json
from typing import Any

_OUTPUT_CHAR_CAP = 4000
_ARGS_CHAR_CAP = 16_000
_ARGS_VALUE_CHAR_CAP = 2000
_FILE_KINDS = frozenset({"edit", "delete", "move"})
_INSTALLED = False
_OUTPUTS = "_octop_tool_outputs"
_MCP_RESULT_FIELDS = {
    "content",
    "isError",
    "is_error",
    "structuredContent",
    "structured_content",
    "_meta",
}
_PROCESS_FIELDS = {
    "stdout",
    "stderr",
    "exit_code",
    "exitCode",
    "returncode",
    "status",
    "ok",
    "isError",
    "is_error",
    "duration_ms",
}


def _to_plain(value: Any) -> Any:
    dump = getattr(value, "model_dump", None)
    return dump(by_alias=True, exclude_none=True) if callable(dump) else value


def _block_text(block: Any) -> str:
    block = _to_plain(block)
    if isinstance(block, str):
        return block.strip()
    if not isinstance(block, dict) or block.get("type") == "diff":
        return ""
    text = block.get("text")
    if isinstance(text, str) and text.strip():
        return text.strip()
    return _block_text(block.get("content"))


def _content_text(blocks: list[Any]) -> str:
    return "\n".join(text for block in blocks if (text := _block_text(block)))


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


def _raw_text(raw: Any) -> str:
    raw = _to_plain(raw)
    if isinstance(raw, str):
        return raw.strip()
    if isinstance(raw, (bool, int, float)):
        return str(raw)
    if isinstance(raw, list) and raw:
        blocks = [_to_plain(item) for item in raw]
        text = _content_text(
            [
                block
                for block in blocks
                if isinstance(block, dict) and block.get("type") in ("text", "content")
            ]
        )
        return text or _json(blocks)
    if not isinstance(raw, dict) or not raw:
        return ""

    content = raw.get("content")
    if isinstance(content, list):
        if text := _content_text(content):
            return text
        structured = (
            raw.get("structuredContent")
            if "structuredContent" in raw
            else raw.get("structured_content")
        )
        if structured is not None:
            return _raw_text(structured)
        if raw.keys() <= _MCP_RESULT_FIELDS:
            return ""
    for key in ("Ok", "result"):
        if key not in raw:
            continue
        inner = _to_plain(raw.get(key))
        if isinstance(inner, str):
            return inner.strip()
        if isinstance(inner, dict) and (
            isinstance(inner.get("content"), (str, list))
            or "structuredContent" in inner
            or "structured_content" in inner
        ):
            if isinstance(inner.get("content"), str):
                return str(inner["content"]).strip()
            return _raw_text(inner)
    streams = [raw.get("stdout"), raw.get("stderr")]
    if raw.keys() <= _PROCESS_FIELDS and any(isinstance(s, str) for s in streams):
        return "\n".join(s.strip() for s in streams if isinstance(s, str) and s.strip())
    return _json(raw)


def extract_acp_tool_output(
    update: Any, *, existing: str = "", max_chars: int = _OUTPUT_CHAR_CAP
) -> str:
    """Prefer ACP content, then structured runner results, then the last non-empty update."""
    content = getattr(update, "content", None)
    text = _content_text(content) if isinstance(content, list) else ""
    if not text:
        text = _raw_text(getattr(update, "raw_output", None))
    return (text.strip() or existing)[:max_chars]


def extract_acp_tool_args(update: Any, *, max_chars: int = _ARGS_CHAR_CAP) -> str:
    """Return one bounded JSON object, leaving native file arguments to file_edits."""
    if str(getattr(update, "kind", "") or "").strip().lower() in _FILE_KINDS:
        return ""
    for block in getattr(update, "content", None) or []:
        plain = _to_plain(block)
        if isinstance(plain, dict) and plain.get("type") == "diff":
            return ""

    raw = _to_plain(getattr(update, "raw_input", None))
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return ""
        try:
            raw = json.loads(text)
        except json.JSONDecodeError:
            raw = text
    if raw is None or raw == "" or raw == {} or raw == []:
        return ""
    payload = raw if isinstance(raw, dict) else {"input": raw}
    serialized = _json(payload)
    if len(serialized) <= max_chars:
        return serialized

    compact = {
        key: value[:_ARGS_VALUE_CHAR_CAP] + "…"
        if isinstance(value, str) and len(value) > _ARGS_VALUE_CHAR_CAP
        else value
        for key, value in payload.items()
    }
    serialized = _json(compact)
    if len(serialized) > max_chars:
        for key, value in compact.items():
            if isinstance(value, (dict, list)) and len(_json(value)) > _ARGS_VALUE_CHAR_CAP:
                compact[key] = f"… ({len(value)} items)"
        serialized = _json(compact)
    return serialized if len(serialized) <= max_chars else ""


def install_acp_tool_payloads() -> None:
    """Enrich harness events without overriding existing tool details."""
    global _INSTALLED
    if _INSTALLED:
        return
    from octop_harness.acp.client import ACPHostedClient

    original_event = ACPHostedClient._tool_event_from_state
    original_start = ACPHostedClient.start_prompt

    def start_prompt(self: Any, on_message: Any) -> None:
        setattr(self, _OUTPUTS, {})
        original_start(self, on_message)

    def _tool_event_from_state(self: Any, update: Any) -> dict[str, Any] | None:
        event = original_event(self, update)
        if not isinstance(event, dict):
            return event
        call_id = str(event.get("call_id") or "")
        outputs = getattr(self, _OUTPUTS, None)
        if not isinstance(outputs, dict):
            outputs = {}
            setattr(self, _OUTPUTS, outputs)
        previous = outputs.get(call_id, "") if call_id else ""
        current_output = str(event.get("output") or "").strip()
        resolved_output = current_output or extract_acp_tool_output(update, existing=previous)
        if resolved_output:
            event["output"] = resolved_output
            if call_id:
                outputs[call_id] = resolved_output
        if (
            not event.get("files")
            and not event.get("args")
            and (args_json := extract_acp_tool_args(update))
        ):
            event["args"] = args_json
        return event

    ACPHostedClient.start_prompt = start_prompt  # type: ignore[method-assign]
    ACPHostedClient._tool_event_from_state = _tool_event_from_state  # type: ignore[method-assign]
    _INSTALLED = True
