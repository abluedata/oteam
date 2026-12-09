"""Thread-safe process-local pub/sub hub for AI Team task pipeline SSE streams."""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Any

_MAX_CACHED_DRAFT_CHARS = 512_000
_MAX_CACHED_DRAFT_GROUPS = 256


class TaskEventHub:
    """Thread-safe process-local pub/sub hub for task pipeline SSE streams."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[
            str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]
        ] = {}
        self._drafts: dict[str, dict[str, Any]] = {}
        self._activities: dict[str, dict[str, Any]] = {}
        self._seq: dict[str, int] = {}

    def get_draft_snapshot(self, group_id: str) -> dict[str, Any] | None:
        """Return a copy of the latest cached in-flight draft for *group_id*, if any."""
        with self._lock:
            snap = self._drafts.get(group_id)
            return dict(snap) if snap and snap.get("text") else None

    def get_activity_snapshot(self, group_id: str) -> dict[str, Any] | None:
        """Return a copy of the latest cached in-flight engine/tool activity for *group_id*."""
        with self._lock:
            act = self._activities.get(group_id)
            return dict(act) if act else None

    def clear_activity_snapshot(self, group_id: str) -> None:
        with self._lock:
            self._activities.pop(group_id, None)

    def set_draft_snapshot(
        self,
        group_id: str,
        text: str,
        *,
        stage: str = "executing",
        role_name: str = "",
        agent_id: str = "",
        complete: bool = False,
    ) -> None:
        """Store or replace the in-flight draft preview for *group_id*."""
        cleaned = text[:_MAX_CACHED_DRAFT_CHARS]
        with self._lock:
            if not cleaned:
                self._drafts.pop(group_id, None)
                return
            if group_id not in self._drafts and len(self._drafts) >= _MAX_CACHED_DRAFT_GROUPS:
                self._drafts.pop(next(iter(self._drafts)), None)
            self._drafts[group_id] = {
                "text": cleaned,
                "stage": stage,
                "role_name": role_name,
                "agent_id": agent_id,
                "complete": complete,
                "ts": int(time.time()),
            }

    def clear_draft_snapshot(self, group_id: str) -> None:
        """Clear any cached in-flight draft preview for *group_id*."""
        with self._lock:
            self._drafts.pop(group_id, None)

    def _sync_draft_cache_locked(
        self, group_id: str, event_type: str, payload: dict[str, Any]
    ) -> None:
        if event_type in ("draft_delta", "stage_delta"):
            piece = payload.get("delta")
            if not isinstance(piece, str) or not piece:
                return
            existing = self._drafts.get(group_id)
            if existing is None or existing.get("complete"):
                next_text = piece[:_MAX_CACHED_DRAFT_CHARS]
            else:
                next_text = (str(existing.get("text") or "") + piece)[:_MAX_CACHED_DRAFT_CHARS]
            if group_id not in self._drafts and len(self._drafts) >= _MAX_CACHED_DRAFT_GROUPS:
                self._drafts.pop(next(iter(self._drafts)), None)
            self._drafts[group_id] = {
                "text": next_text,
                "stage": str(payload.get("stage") or (existing or {}).get("stage") or "executing"),
                "role_name": str(
                    payload.get("role_name") or (existing or {}).get("role_name") or ""
                ),
                "agent_id": str(payload.get("agent_id") or (existing or {}).get("agent_id") or ""),
                "complete": False,
                "ts": int(time.time()),
            }
            return
        if event_type == "draft_snapshot":
            text = str(payload.get("draft_text") or "")[:_MAX_CACHED_DRAFT_CHARS]
            if not text:
                return
            if group_id not in self._drafts and len(self._drafts) >= _MAX_CACHED_DRAFT_GROUPS:
                self._drafts.pop(next(iter(self._drafts)), None)
            self._drafts[group_id] = {
                "text": text,
                "stage": str(payload.get("stage") or "executing"),
                "role_name": str(payload.get("role_name") or ""),
                "agent_id": str(payload.get("agent_id") or ""),
                "complete": bool(payload.get("complete", True)),
                "ts": int(time.time()),
            }
            return
        if event_type == "stage_changed":
            next_stage = str(payload.get("pipeline_stage") or "")
            if next_stage == "checking":
                existing = self._drafts.get(group_id)
                if existing is not None:
                    existing["complete"] = True
                    existing["stage"] = "checking"
                return
            self._drafts.pop(group_id, None)
            return
        if event_type in ("deliverable_created", "error"):
            self._drafts.pop(group_id, None)

    def _sync_activity_cache_locked(
        self, group_id: str, event_type: str, payload: dict[str, Any], seq: int
    ) -> None:
        if event_type == "engine_started":
            if (
                group_id not in self._activities
                and len(self._activities) >= _MAX_CACHED_DRAFT_GROUPS
            ):
                self._activities.pop(next(iter(self._activities)), None)
            self._activities[group_id] = {
                "request_id": str(payload.get("request_id") or ""),
                "node_key": str(payload.get("node_key") or ""),
                "seq": seq,
                "stage": str(payload.get("stage") or ""),
                "agent_id": str(payload.get("agent_id") or ""),
                "role_name": str(payload.get("role_name") or ""),
                "runner": str(payload.get("runner") or ""),
                "engine_kind": str(payload.get("engine_kind") or ""),
                "engine_label": str(payload.get("engine_label") or ""),
                "model": str(payload.get("model") or ""),
                "thinking": "",
                "tools": [],
            }
            return
        if event_type == "thinking_progress":
            cur = self._activities.get(group_id)
            if cur is not None:
                cur["thinking"] = str(payload.get("text") or "")[:320]
                cur["seq"] = seq
            return
        if event_type in ("tool_progress", "tool_finished"):
            cur = self._activities.get(group_id)
            if cur is not None:
                tools = list(cur.get("tools") or [])
                cid = str(payload.get("call_id") or payload.get("title") or "tool")
                title = str(payload.get("title") or "工具调用")
                status = "done" if event_type == "tool_finished" else "running"
                idx = next((i for i, t in enumerate(tools) if t.get("id") == cid), -1)
                entry = {"id": cid, "title": title, "status": status}
                if idx >= 0:
                    tools[idx] = entry
                else:
                    tools = [*tools[-5:], entry]
                cur["tools"] = tools
                cur["seq"] = seq
            return
        if event_type == "stage_changed":
            if str(payload.get("pipeline_stage") or "") not in (
                "planning",
                "executing",
                "checking",
            ):
                self._activities.pop(group_id, None)
            return
        if event_type in ("deliverable_created", "error"):
            self._activities.pop(group_id, None)

    @asynccontextmanager
    async def subscribe(self, group_id: str) -> AsyncIterator[asyncio.Queue[dict[str, Any]]]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
        entry = (loop, queue)
        with self._lock:
            self._subs.setdefault(group_id, set()).add(entry)
        try:
            yield queue
        finally:
            with self._lock:
                group_subs = self._subs.get(group_id)
                if group_subs is not None:
                    group_subs.discard(entry)
                    if not group_subs:
                        self._subs.pop(group_id, None)

    def publish(
        self, group_id: str, event_type: str, payload: dict[str, Any] | None = None
    ) -> None:
        raw_payload = payload or {}
        with self._lock:
            seq = self._seq.get(group_id, 0) + 1
            self._seq[group_id] = seq
            evt = {
                "type": event_type,
                "group_id": group_id,
                "ts": int(time.time()),
                "seq": seq,
                **raw_payload,
            }
            self._sync_draft_cache_locked(group_id, event_type, raw_payload)
            self._sync_activity_cache_locked(group_id, event_type, raw_payload, seq)
            targets = list(self._subs.get(group_id, ()))
        for loop, queue in targets:
            with suppress(RuntimeError):

                def _deliver(
                    q: asyncio.Queue[dict[str, Any]] = queue, item: dict[str, Any] = evt
                ) -> None:
                    if q.full():
                        with suppress(asyncio.QueueEmpty):
                            q.get_nowait()
                    with suppress(asyncio.QueueFull):
                        q.put_nowait(item)

                loop.call_soon_threadsafe(_deliver)


task_event_hub = TaskEventHub()

__all__ = ["TaskEventHub", "task_event_hub"]
