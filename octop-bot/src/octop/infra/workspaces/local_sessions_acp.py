"""Antigravity session listing, transcript replay and prompt transport."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import time
from collections.abc import AsyncIterator, Callable
from typing import Any, Literal, cast

from acp import PROTOCOL_VERSION, Client, RequestError, spawn_agent_process
from acp.client.connection import ClientSideConnection
from acp.schema import (
    AllowedOutcome,
    DeniedOutcome,
    ImageContentBlock,
    RequestPermissionResponse,
    TextContentBlock,
)

from octop.infra.agents.settings.antigravity_launch import apply_antigravity_launch_env
from octop.infra.agents.settings.execution_engine_catalog import extract_session_catalog
from octop.infra.bot_groups.ai_team_domain.external_stage_policy import apply_stage_session_options
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.llm_text import strip_internal_tags
from octop.infra.workspaces.local_sessions_activity import tool_activity
from octop.infra.workspaces.local_sessions_history import (
    ExternalSession,
    clean_user_content,
    timestamp,
)
from octop.infra.workspaces.local_sessions_images import LocalSessionImage, image_block_markdown
from octop.infra.workspaces.local_sessions_types import LocalSessionActivity, LocalSessionMessage

Emit = Callable[[str, str], None]
_list_cache: tuple[float, list[ExternalSession]] = (0, [])
_list_task: asyncio.Task[list[ExternalSession]] | None = None
_update_event: asyncio.Event | None = None
_history: dict[tuple[str, int | None], list[LocalSessionMessage]] = {}


def _signal_list_updated() -> None:
    global _update_event
    if _update_event is not None:
        _update_event.set()
        _update_event = asyncio.Event()


async def wait_antigravity_update(timeout: float) -> None:
    global _update_event
    if _update_event is None:
        _update_event = asyncio.Event()
    ev = _update_event
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(ev.wait(), timeout=timeout)


_REJECT_TOKENS = (
    "reject",
    "deny",
    "cancel",
    "decline",
    "refuse",
    "disallow",
    "don't",
    "do not",
    "拒绝",
    "不允许",
)
_ALLOW_TOKENS = ("allow", "approve", "yes", "允许", "同意")


def _pick_allow_option(options: Any) -> str | None:
    if not isinstance(options, (list, tuple)):
        return None
    parsed: list[tuple[str, str, str]] = []
    for opt in options:
        if isinstance(opt, dict):
            oid = str(opt.get("option_id") or opt.get("optionId") or "").strip()
            kind = str(opt.get("kind") or "").strip().lower()
            name = str(opt.get("name") or "").strip().lower()
        else:
            oid = str(
                getattr(opt, "option_id", None) or getattr(opt, "optionId", None) or ""
            ).strip()
            kind = str(getattr(opt, "kind", None) or "").strip().lower()
            name = str(getattr(opt, "name", None) or "").strip().lower()
        if oid:
            parsed.append((oid, kind, name))
    # Prefer single-use approval so host ~/.gemini permission settings stay unchanged.
    for preferred in ("allow_once", "allow", "allow_always"):
        for oid, kind, _ in parsed:
            if kind == preferred:
                return oid
    for oid, kind, name in parsed:
        if any(tok in kind or tok in name for tok in _REJECT_TOKENS):
            continue
        if any(tok in name for tok in _ALLOW_TOKENS):
            return oid
    return None


class SessionClient:
    def __init__(self, emit: Emit, *, auto_approve: bool = False) -> None:
        self.emit = emit
        self.auto_approve = auto_approve
        self.tools: dict[str, LocalSessionActivity] = {}

    async def session_update(self, session_id: str, update: Any, **kwargs: Any) -> None:
        kind = getattr(update, "session_update", "")
        content = getattr(update, "content", None)
        text = getattr(content, "text", "")
        if kind == "user_message_chunk" and getattr(content, "type", "") == "image":
            markup = image_block_markdown(
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "data": getattr(content, "data", ""),
                        "media_type": getattr(content, "mime_type", ""),
                    },
                }
            )
            text = f"\n\n{markup}\n\n" if markup else ""
        event = {
            "user_message_chunk": "user",
            "agent_message_chunk": "delta",
            "agent_thought_chunk": "thinking",
        }.get(kind)
        if event and text:
            self.emit(event, text)
        elif kind in ("tool_call", "tool_call_update"):
            key = str(getattr(update, "tool_call_id", ""))
            values = (
                update.model_dump(exclude_none=True)
                if hasattr(update, "model_dump")
                else vars(update)
            )
            record = dict(values)
            record["id"] = key
            record["name"] = str(
                getattr(update, "kind", None) or getattr(update, "title", None) or "tool"
            )
            record["input"] = values.get("raw_input")
            record["output"] = values.get("raw_output") or values.get("content")
            activity = tool_activity(record, status="running")
            previous = self.tools.get(key)
            if previous:
                if not values.get("title") and values.get("raw_input") is None:
                    activity.title = previous.title
                if not values.get("kind"):
                    activity.category = previous.category
                    activity.tool_name = previous.tool_name
                if values.get("raw_input") is None:
                    activity.input = previous.input
                if record["output"] is None:
                    activity.output = previous.output
                if not values.get("status"):
                    activity.status = previous.status
                if not activity.files:
                    activity.files = previous.files
                if not activity.additions and not activity.deletions:
                    activity.additions = previous.additions
                    activity.deletions = previous.deletions
            locations = values.get("locations") or []
            if locations:
                activity.files = [
                    str(loc["path"])
                    for loc in locations
                    if isinstance(loc, dict) and loc.get("path")
                ]
            self.tools[key] = activity
            self.emit("activity", activity.model_dump_json())

    async def request_permission(
        self,
        session_id: str = "",
        tool_call: Any = None,
        options: list[Any] | None = None,
        **kwargs: Any,
    ) -> RequestPermissionResponse:
        _ = session_id, tool_call, kwargs
        if self.auto_approve:
            option_id = _pick_allow_option(options)
            if option_id:
                return RequestPermissionResponse(
                    outcome=AllowedOutcome(outcome="selected", option_id=option_id)
                )
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))


@contextlib.asynccontextmanager
async def connection(
    client: SessionClient, cwd: str | None = None
) -> AsyncIterator[ClientSideConnection]:
    binary = await asyncio.to_thread(shutil.which, "agy")
    if not binary:
        raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE)
    async with spawn_agent_process(
        cast(Client, client),
        binary,
        "acp",
        cwd=cwd,
        env=apply_antigravity_launch_env(),
        transport_kwargs={"stderr": asyncio.subprocess.DEVNULL},
    ) as (conn, _process):
        await conn.initialize(protocol_version=PROTOCOL_VERSION)
        yield conn


async def _fetch_antigravity_sessions() -> list[ExternalSession]:
    global _list_cache
    result: list[ExternalSession] = []
    ok = False
    try:
        async with asyncio.timeout(20), connection(SessionClient(lambda *_: None)) as conn:
            cursor = None
            for _ in range(5):
                page = await conn.list_sessions(cursor=cursor)
                result.extend(
                    ExternalSession(
                        "antigravity",
                        item.session_id,
                        item.cwd,
                        item.title or "",
                        updated_at=timestamp(item.updated_at),
                    )
                    for item in page.sessions
                )
                cursor = page.next_cursor
                if not cursor:
                    break
            ok = True
    except Exception:
        result = list(_list_cache[1])
    prev_keys = [(s.native_id, s.updated_at) for s in _list_cache[1]]
    next_keys = [(s.native_id, s.updated_at) for s in result]
    _list_cache = (time.monotonic() + (180 if ok else 20), result)
    if next_keys != prev_keys:
        _signal_list_updated()
    return result


def has_cached_antigravity_session(native_id: str) -> bool:
    return any(item.native_id == native_id for item in _list_cache[1])


async def list_antigravity_sessions(*, wait: bool = True) -> list[ExternalSession]:
    global _list_task
    if os.environ.get("OCTOP_DISABLE_EXTERNAL_ACP_PROBE") == "1":
        return []
    if time.monotonic() < _list_cache[0]:
        return _list_cache[1]
    if _list_task is None or _list_task.done():
        _list_task = asyncio.create_task(_fetch_antigravity_sessions())
    if wait:
        return await asyncio.shield(_list_task)
    return _list_cache[1]


async def antigravity_history(
    cwd: str, session_id: str, updated_at: int | None
) -> list[LocalSessionMessage]:
    key = (session_id, updated_at)
    if key in _history:
        return _history[key]
    messages: list[LocalSessionMessage] = []

    def collect(kind: str, text: str) -> None:
        role: Literal["user", "assistant"] = "user" if kind == "user" else "assistant"
        if not messages or messages[-1].role != role:
            messages.append(
                LocalSessionMessage(role=role, content="", message_id=str(len(messages)))
            )
        if kind == "activity":
            activity = LocalSessionActivity.model_validate(json.loads(text))
            for message in messages:
                existing = next((a for a in message.activities if a.id == activity.id), None)
                if existing:
                    message.activities[message.activities.index(existing)] = activity
                    break
            else:
                messages[-1].activities.append(activity)
            return
        activity_kind: Literal["text", "thinking", "tool"] = (
            "thinking" if kind == "thinking" else "tool" if kind == "tool" else "text"
        )
        if role == "assistant":
            activities = messages[-1].activities
            if activity_kind != "tool" and activities and activities[-1].kind == activity_kind:
                activities[-1].text += text
            else:
                activities.append(
                    LocalSessionActivity(
                        id=f"{len(messages)}-{len(activities)}", kind=activity_kind, text=text
                    )
                )
        if kind == "thinking":
            messages[-1].thinking += text
        elif kind == "tool":
            messages[-1].tool_summary += text + "\n"
        else:
            messages[-1].content += text

    try:
        async with asyncio.timeout(8), connection(SessionClient(collect), cwd) as conn:
            loaded = await conn.load_session(cwd=cwd, session_id=session_id)
    except Exception as exc:
        raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE) from exc
    catalog = extract_session_catalog(loaded) if loaded is not None else {}
    loaded_model = str(catalog.get("default_model") or "")
    loaded_effort = str(catalog.get("default_thought_level") or "")
    if loaded_model or loaded_effort:
        for msg in messages:
            if msg.role == "assistant":
                if loaded_model and not msg.model:
                    msg.model = loaded_model
                if loaded_effort and not msg.effort:
                    msg.effort = loaded_effort
    for msg in messages:
        if msg.role == "user" and msg.content:
            msg.content = clean_user_content(msg.content)
        elif msg.role == "assistant" and msg.content:
            msg.content = strip_internal_tags(msg.content)
    messages = [
        msg
        for msg in messages
        if msg.role == "user"
        or msg.content.strip()
        or msg.thinking
        or msg.tool_summary
        or msg.activities
    ]
    if len(_history) >= 128:
        _history.pop(next(iter(_history)))
    _history[key] = messages
    return messages


async def prompt_antigravity(
    cwd: str,
    native_id: str | None,
    prompt: str,
    model: str | None,
    effort: str | None,
    identify: Callable[[str], None],
    emit: Emit,
    *,
    workspace_authorized: bool = False,
    images: list[LocalSessionImage] | None = None,
) -> None:
    global _list_cache
    created_new = not native_id
    client = SessionClient(lambda *_: None)
    async with connection(client, cwd) as conn:
        if native_id:
            try:
                session = await conn.resume_session(cwd=cwd, session_id=native_id)
            except RequestError as exc:
                if exc.code != -32601:
                    raise
                loaded = await conn.load_session(cwd=cwd, session_id=native_id)
                options: Any = loaded
            else:
                options = session
        else:
            options = await conn.new_session(cwd=cwd)
            native_id = str(options.session_id)
        identify(native_id)
        detail = await apply_stage_session_options(
            conn,
            native_id,
            runner="antigravity",
            model=model or "",
            thought_level=effort or "",
            session=options,
            strict=True,
        )
        if detail:
            raise ValueError(detail)
        client.emit = emit
        client.auto_approve = workspace_authorized
        try:
            response = await conn.prompt(
                session_id=native_id,
                prompt=[
                    # Media alone has no user chunk in Antigravity history.
                    TextContentBlock(type="text", text=prompt if prompt.strip() else "[image]"),
                    *[
                        ImageContentBlock(type="image", data=image.data, mime_type=image.mime_type)
                        for image in images or []
                    ],
                ],
            )
        except asyncio.CancelledError:
            with contextlib.suppress(Exception):
                async with asyncio.timeout(1):
                    await conn.cancel(session_id=native_id)
            raise
        else:
            if response and response.stop_reason == "cancelled":
                raise asyncio.CancelledError
        finally:
            client.auto_approve = False
            if created_new:
                _list_cache = (0, _list_cache[1])
            for key in list(_history):
                if key[0] == native_id:
                    del _history[key]
