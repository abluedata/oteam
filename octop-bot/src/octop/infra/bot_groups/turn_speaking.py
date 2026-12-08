"""Room mention parsing, history formatting, and single-member turn streaming."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Protocol

from octop_gateway.models import ChannelSubject, InboundMessage, TextContent
from pydantic import ValidationError

from octop.i18n import tr
from octop.i18n.domains.stream import format_stream_error
from octop.infra.bot_groups.calls import (
    RoomTurnContext,
    active_turn,
    batch_id,
)
from octop.infra.bot_groups.service import (
    Goal,
    Group,
    eligible_members,
    group_row,
)
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.users.identity import User

if TYPE_CHECKING:
    from octop.infra.db.repos.bot_groups import BotGroupRepo
    from octop.infra.server import AppRuntime

logger = logging.getLogger(__name__)

_GOAL_BLOCK = re.compile(r"(?:^|\n)```octop-goal\s*\n(.*?)\n```\s*$", re.DOTALL)


def mentions(text: str, names: dict[str, str]) -> list[str]:
    """Use @id for ambiguous names. Longest names win, including names with spaces."""
    handles: dict[str, list[str]] = {}
    for key, name in names.items():
        hyphenated = re.sub(r"\s+", "-", name.strip())
        for label in {key, name, hyphenated}:
            if not label:
                continue
            handles.setdefault(label, []).append(key)
    if not handles:
        return []
    pattern = (
        r"(?<![a-zA-Z0-9_@])@("
        + "|".join(re.escape(s) for s in sorted(handles, key=len, reverse=True))
        + r")(?![a-zA-Z0-9_-])"
    )
    return list(
        dict.fromkeys(
            handles[m[1]][0] for m in re.finditer(pattern, text) if len(handles[m[1]]) == 1
        )
    )


def room_request(prompt: str) -> str | None:
    """What the user said in the room, from the prompt a member received for it."""
    for part in reversed(prompt.split("\n\n")):
        if not part.startswith("{"):
            continue
        try:
            context = json.loads(part)
        except ValueError:
            continue
        if isinstance(context, dict) and isinstance(context.get("user_request"), str):
            return str(context["user_request"])
    return None


def show_room_history(messages: list[dict[str, Any]], repo: BotGroupRepo, thread_id: str) -> None:
    """Present the user's request and the answer actually published to the room."""
    for message in messages:
        if not isinstance(message.get("content"), list):
            continue
        text = "".join(
            str(block.get("text") or "")
            for block in message["content"]
            if isinstance(block, dict) and block.get("type") == "text"
        )
        visible = None
        if message.get("role") == "user":
            visible = room_request(text)
        elif message.get("role") == "assistant" and (block := _GOAL_BLOCK.search(text)):
            try:
                goal = Goal.model_validate_json(block[1])
            except ValidationError:
                continue
            visible = repo.published_reply(
                thread_id,
                text.strip(),
                text[: block.start()].strip() or goal.title,
                message.get("timestamp") or 0,
            )
        if visible is not None and visible != text:
            message["content"] = [
                *(
                    b
                    for b in message["content"]
                    if not (isinstance(b, dict) and b.get("type") == "text")
                ),
                {"type": "text", "text": visible},
            ]


@dataclass(frozen=True)
class Spoken:
    """A member turn as stored: ``role`` is assistant, error or pass."""

    role: str
    text: str
    message_id: str | None
    created_batch: bool


def normalized_words(text: str) -> str:
    """Words only: no mentions, case, spacing or punctuation."""
    return re.sub(r"[\W_]+", "", re.sub(r"@\S+", "", text.casefold()))


def is_pass_reply(reply: str) -> bool:
    return reply.strip().rstrip("。.!！").strip().upper() == "[PASS]"


class MemberTurnHost(Protocol):
    services: SharedServices
    repo: BotGroupRepo
    runtime: AppRuntime
    user: User
    group: Group
    request_id: str
    token: str
    text: str
    attachment_paths: list[str]


def slot_message_id(
    repo: BotGroupRepo,
    group_id: str,
    request_id: str,
    slot: str,
) -> str | None:
    return next(
        (
            str(m["message_id"])
            for m in repo.messages(group_id, request_id=request_id, internal=True)
            if m["slot"] == slot
        ),
        None,
    )


def has_call_batch(
    repo: BotGroupRepo,
    group_id: str,
    request_id: str,
    batch: str,
) -> bool:
    return any(c["batch_id"] == batch for c in repo.calls(group_id, request_id))


def collect_batch_results(
    repo: BotGroupRepo,
    group_id: str,
    request_id: str,
    batch: list[dict[str, Any]],
    names: dict[str, str],
) -> list[dict[str, Any]]:
    texts = {m["message_id"]: m["text"] for m in repo.messages(group_id, request_id=request_id)}
    return [
        {
            "member": names.get(c["to_agent"], c["to_agent"]),
            "task": c["task"],
            "status": c["status"],
            "result": texts.get(c["result_message_id"] or "", "")[-3000:],
            "message_id": c["result_message_id"],
        }
        for c in batch
    ]


async def speak_member_turn(
    turn: MemberTurnHost,
    agent_id: str,
    names: dict[str, str],
    *,
    wrap: bool = False,
    stage_index: int | None = None,
    goal_note: str | None = None,
    goal_slot: str | None = None,
    may_pass: bool = False,
    call: dict[str, Any] | None = None,
    collect: list[dict[str, Any]] | None = None,
    group_row_fn: Callable[..., dict[str, Any]] = group_row,
    eligible_members_fn: Callable[..., dict[str, Any]] = eligible_members,
) -> Spoken:
    """Run one member's turn and store its reply.

    Only a member that may stay silent (``may_pass``: a non-administrator in
    an all-members round it was not mentioned in) is offered ``[PASS]``.
    Everyone else must answer: a ``[PASS]`` from them is asked again once,
    and a second one leaves a visible notice instead of an empty turn.

    ``call`` is a hand-off this member works on; ``collect`` is the settled batch of
    hand-offs this member made, whose results it now reads.
    """
    group = turn.group
    if call is not None:
        slot = f"call:{call['call_id']}"
        depth, serving = int(call["depth"]), str(call["call_id"])
    elif collect:
        slot = f"collect:{collect[0]['batch_id']}"
        depth, serving = int(collect[0]["depth"]) - 1, collect[0]["parent_call_id"]
    elif goal_slot is not None:
        slot, depth, serving = goal_slot, 0, None
    else:
        slot = "wrap:" + agent_id if wrap else "reply:" + agent_id
        if stage_index is not None:
            slot = f"stage-{stage_index}:{slot}"
        depth, serving = 0, None
    own_batch = batch_id(turn.request_id, slot)
    # On retry, continue from existing member replies (including silent [PASS] turns).
    for saved in await asyncio.to_thread(
        turn.repo.messages, group.group_id, request_id=turn.request_id, internal=True
    ):
        if saved["slot"] in {slot, "wrap:" + slot}:
            return Spoken(
                str(saved["role"]),
                str(saved["text"]),
                str(saved["message_id"]),
                await asyncio.to_thread(
                    has_call_batch, turn.repo, group.group_id, turn.request_id, own_batch
                ),
            )
    thread_id: str | None = None
    try:
        room = await asyncio.to_thread(group_row_fn, turn.services, turn.user.id, group.group_id)
        current_members = Group.from_record(room).member_ids
        if agent_id not in current_members:
            raise OctopError.localized(ErrorCode.TEAM_MEMBER_INVALID)
        live_members = await asyncio.to_thread(
            eligible_members_fn, turn.services, turn.user.id, current_members
        )
        row = live_members[agent_id]
        if not row.enabled:
            raise OctopError.localized(ErrorCode.AGENT_NOT_RUNNING)
        # Recheck membership for each handoff. Removed and private agents receive no group data.
        active_names = {key: value for key, value in names.items() if key in current_members}
        history = await asyncio.to_thread(turn.repo.messages, group.group_id, recent=40)
        quoted = [
            {
                "message_id": m["message_id"],
                "speaker": m["agent_id"] or "user",
                "text": m["text"][-2200:],
                **({"attachment_paths": m["attachment_paths"]} if m["attachment_paths"] else {}),
            }
            for m in history
            if m["role"] != "error"
            and not (m["role"] == "user" and m["request_id"] == turn.request_id)
        ]
        prompt = [
            tr(
                "bot_rooms.context",
                turn.user.locale,
                name=row.name,
                room=group.name,
                members=", ".join(f"{n} ({i})" for i, n in active_names.items()),
            )
        ]
        prompt.append(
            tr("bot_rooms.may_pass" if may_pass else "bot_rooms.must_answer", turn.user.locale)
        )
        if agent_id == group.admin_id:
            prompt.append(tr("bot_rooms.admin", turn.user.locale))
        if (
            agent_id == group.admin_id
            and not room["goal"]
            and not wrap
            and call is None
            and not collect
        ):
            prompt.append(tr("bot_rooms.first_answer", turn.user.locale))
        context = {
            "team_memory": await asyncio.to_thread(
                turn.services.settings_repo.get, f"octop_bot:memory:{turn.user.id}"
            )
            or "",
            "group_memory": room["memory"],
            "goal": json.loads(room["goal"]) if room["goal"] else None,
            "recent_messages": quoted,
            "user_request": turn.text,
            **({"attachment_paths": turn.attachment_paths} if turn.attachment_paths else {}),
        }
        if turn.attachment_paths:
            prompt.append(tr("bot_rooms.attachments", turn.user.locale))
        prompt.append(json.dumps(context, ensure_ascii=False))
        if goal_note is not None:
            prompt.append(goal_note)
        elif call is not None and call["kind"] != "delegate":
            # Goal work: the program composed the whole assignment in the owner's language.
            prompt.append(call["task"])
        elif call is not None:
            sender = names.get(call["from_agent"] or "", call["from_agent"] or "")
            prompt.append(
                tr("bot_rooms.delegated", turn.user.locale, sender=sender, task=call["task"])
            )
            if call["expect"]:
                prompt.append(
                    tr("bot_rooms.delegated_expect", turn.user.locale, expect=call["expect"])
                )
        elif collect:
            results = await asyncio.to_thread(
                collect_batch_results,
                turn.repo,
                group.group_id,
                turn.request_id,
                collect,
                names,
            )
            prompt.append(tr("bot_rooms.collect", turn.user.locale))
            if agent_id == group.admin_id and depth == 0:
                prompt.append(tr("bot_rooms.collect_admin", turn.user.locale))
            prompt.append(json.dumps(results, ensure_ascii=False))
        registry = turn.runtime.gateway.thread_registry
        channel_type = ThreadRegistry.CHANNEL_BOT_GROUP
        session_key = ThreadRegistry.make_key(
            agent_id=agent_id,
            channel_type=channel_type,
            channel_subject_id=str(turn.user.id),
            channel_chat_type=group.group_id,
        )
        thread_id = await registry.get_or_create_by_key(
            session_key=session_key,
            agent_id=agent_id,
            user_id=turn.user.id,
            channel_type=channel_type,
            channel_channel_id="octop-bot",
        )
        # Named after the room, so the member's history lists it and no title is generated.
        await asyncio.to_thread(
            registry.update_title,
            thread_id,
            tr("bot_rooms.thread_title", turn.user.locale, room=group.name),
        )

        def inbound(text: str) -> InboundMessage:
            return InboundMessage(
                channel_id="octop-bot",
                channel_type=channel_type,
                tenant_id=agent_id,
                channel_subject=ChannelSubject(subject_id=str(turn.user.id)),
                channel_session_id=session_key,
                content=[TextContent(text=text)],
                metadata={
                    "thread_id": thread_id,
                    "session_key": session_key,
                    "user_is_admin": turn.user.is_admin,
                },
            )

        async def stream(text: str) -> tuple[str, str]:
            pieces: list[str] = []
            role = "assistant"
            flushed_at = 0.0
            started = time.monotonic()
            last_draft = ""
            phase = ""
            async for chunk in turn.runtime.gateway.processor.iter_turn_chunks(inbound(text)):
                kind = chunk.get("type")
                if kind in {"token", "delta"}:
                    pieces.append(str(chunk.get("content") or chunk.get("text") or ""))
                    if not last_draft or time.monotonic() - flushed_at >= 0.5:
                        draft = "".join(pieces).split("```octop-goal", 1)[0]
                        if (
                            not draft.strip()
                            or draft == last_draft
                            or (not last_draft and re.fullmatch(r"[\s*_`#>~-]+", draft))
                        ):
                            flushed_at = time.monotonic()
                            continue
                        await asyncio.to_thread(
                            turn.repo.draft,
                            group.group_id,
                            turn.request_id,
                            turn.token,
                            slot,
                            agent_id,
                            draft,
                        )
                        flushed_at = time.monotonic()
                        if not last_draft:
                            logger.info(
                                "Group reply first draft thread=%s request=%s elapsed_ms=%d",
                                thread_id,
                                turn.request_id,
                                (flushed_at - started) * 1000,
                            )
                        last_draft = draft
                elif not last_draft and kind in {"reasoning", "tool_call_chunk"} and kind != phase:
                    phase = str(kind)
                    await asyncio.to_thread(
                        turn.repo.draft,
                        group.group_id,
                        turn.request_id,
                        turn.token,
                        slot,
                        agent_id,
                        tr(
                            "bot_rooms.thinking" if kind == "reasoning" else "bot_rooms.using_tool",
                            turn.user.locale,
                        ),
                    )
                elif kind == "hitl_required":
                    pieces.append("\n" + tr("bot_rooms.approval", turn.user.locale))
                elif kind == "error":
                    role = "error"
                    pieces.append(
                        str(chunk.get("message") or tr("errors.INTERNAL_ERROR", turn.user.locale))
                    )
            logger.info(
                "Group reply finished thread=%s request=%s elapsed_ms=%d",
                thread_id,
                turn.request_id,
                (time.monotonic() - started) * 1000,
            )
            reply = "".join(pieces).strip()
            if role == "assistant" and is_pass_reply(reply):
                return "pass", reply
            if not reply:
                return "error", tr("bot_rooms.no_reply", turn.user.locale)
            return role, reply

        began = await asyncio.to_thread(
            turn.repo.begin_reply, group.group_id, turn.request_id, turn.token, slot, agent_id
        )
        if not began:
            # The old process may already have executed tools. A missing final response
            # does not establish that repeating its side effects is safe.
            await asyncio.to_thread(
                turn.repo.reply,
                group.group_id,
                turn.request_id,
                turn.token,
                slot,
                "error",
                agent_id,
                tr("bot_rooms.interrupted", turn.user.locale),
                thread_id,
            )
            return Spoken(
                "error",
                tr("bot_rooms.interrupted", turn.user.locale),
                await asyncio.to_thread(
                    slot_message_id, turn.repo, group.group_id, turn.request_id, slot
                ),
                await asyncio.to_thread(
                    has_call_batch, turn.repo, group.group_id, turn.request_id, own_batch
                ),
            )
        context_for_tools = RoomTurnContext(
            group_id=group.group_id,
            request_id=turn.request_id,
            token=turn.token,
            owner_id=turn.user.id,
            agent_id=agent_id,
            admin_id=group.admin_id,
            turn_key=slot,
            depth=depth,
            serving_call_id=serving,
            names=active_names,
            may_delegate=stage_index is None and (call is None or call["kind"] == "delegate"),
            goal_review_task=call["goal_task_id"]
            if call is not None and call["kind"] == "goal_review"
            else None,
        )
        with active_turn(thread_id, context_for_tools):
            role, reply = await stream("\n\n".join(prompt))
            if role == "pass" and not may_pass:
                # This member has to answer this turn; ask once more in the same thread.
                role, reply = await stream(tr("bot_rooms.pass_retry", turn.user.locale))
                if role == "pass":
                    role, reply = "error", tr("bot_rooms.pass_fallback", turn.user.locale)
        if role == "assistant" and (block := _GOAL_BLOCK.search(reply)):
            # Goals are saved with the group_goal tool; a fenced block changes nothing.
            reply = (
                reply[: block.start()].strip()
                + "\n\n"
                + tr("bot_rooms.goal_not_saved", turn.user.locale)
            ).strip()
    except Exception as exc:
        role, reply = "error", format_stream_error(exc, turn.user.locale)
    created = await asyncio.to_thread(
        has_call_batch, turn.repo, group.group_id, turn.request_id, own_batch
    )
    # The coordinator's last reading of results is the team summary.
    final = bool(collect) and agent_id == group.admin_id and depth == 0 and not created
    stored = "wrap:" + slot if final else slot
    await asyncio.to_thread(
        turn.repo.reply,
        group.group_id,
        turn.request_id,
        turn.token,
        stored,
        role,
        agent_id,
        reply,
        thread_id,
        draft_slot=slot,
    )
    message_id = await asyncio.to_thread(
        slot_message_id, turn.repo, group.group_id, turn.request_id, stored
    )
    return Spoken(role, reply, message_id, created)


__all__ = [
    "MemberTurnHost",
    "Spoken",
    "collect_batch_results",
    "has_call_batch",
    "is_pass_reply",
    "mentions",
    "normalized_words",
    "room_request",
    "show_room_history",
    "slot_message_id",
    "speak_member_turn",
]
