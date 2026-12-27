"""Dashboard turn frames shared by the initial stream and follow-ups."""

from __future__ import annotations

from typing import Any

from octop_gateway.models import InboundMessage

from octop.infra.gateway.media.attachment_hints import inbound_attachments_from_parts
from octop.infra.gateway.process.message_keys import (
    INBOUND_ATTACHMENTS_KEY,
    resolve_user_id_for_message,
)


def with_turn_id(frame: dict[str, Any], turn_id: str) -> dict[str, Any]:
    """Keep each streamed chunk tied to its turn so clients do not merge replies."""
    if not turn_id or frame.get("turn_id"):
        return frame
    return {**frame, "turn_id": turn_id}


def turn_user_frame(message: InboundMessage, thread_id: str, processor: Any) -> dict[str, Any]:
    """Question bubble for every subscriber, including someone who did not send it."""
    meta = message.metadata if isinstance(message.metadata, dict) else {}
    frame: dict[str, Any] = {
        "type": "user",
        "content": message.text or "",
        "thread_id": thread_id,
    }
    message_id = meta.get("client_message_id")
    if isinstance(message_id, str) and message_id.strip():
        frame["message_id"] = message_id.strip()
    user_id = resolve_user_id_for_message(message, agent_owner_id=None)
    if user_id > 0:
        author: dict[str, Any] = {
            "user_id": user_id,
            "display_name": "",
            "username": "",
            "avatar_icon": None,
            "avatar_url": f"/api/users/{user_id}/avatar",
        }
        repo = getattr(processor, "_user_repo", None)
        get = getattr(repo, "get", None)
        if callable(get):
            row = get(user_id)
            username = getattr(row, "username", None)
            if isinstance(username, str):
                author["username"] = username
            display_name = getattr(row, "display_name", None)
            if isinstance(display_name, str):
                author["display_name"] = display_name
            icon = getattr(row, "avatar_icon", None)
            if isinstance(icon, str) and icon.strip():
                author["avatar_icon"] = icon.strip()
        frame["author"] = author
    attachments = meta.get(INBOUND_ATTACHMENTS_KEY)
    if not isinstance(attachments, list) or not attachments:
        attachments = inbound_attachments_from_parts(message.content)
    if attachments:
        frame["attachments"] = attachments
    return frame
