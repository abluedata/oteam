"""One small dashboard TXT, as quoted data separately from the user's request."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

from octop_gateway.media import MediaBackend
from octop_gateway.models import FileContent, InboundMessage, TextContent
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .attachment_hints import inbound_attachments_from_parts
from .inbound_store import normalize_inbound_media_type

MAX_TEXT_BYTES = 16 * 1024


def _filename(name: str) -> bool:
    return bool(
        name.lower().endswith(".txt")
        and not name.startswith(".")
        and name.strip() == name
        and name.isprintable()
        and not any(c in name for c in "/\\:")
    )


class TextFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    kind: Literal["file"] = "file"
    media_type: Literal["text/plain"] = "text/plain"
    workspace_path: str
    filename: str
    sha256: str = Field(pattern="^[0-9a-f]{64}$")

    @field_validator("workspace_path")
    @classmethod
    def inbound_only(cls, path: str) -> str:
        if not path.startswith("inbound/") or not _filename(path[8:]):
            raise ValueError("expected a single inbound TXT")
        return path

    @field_validator("filename")
    @classmethod
    def safe_name(cls, name: str) -> str:
        if not _filename(name):
            raise ValueError("invalid TXT name")
        return name


class TextUpload(TextFile):
    message_id: str = Field(min_length=1)


def decode_text(data: bytes) -> str:
    if not 0 < len(data) <= MAX_TEXT_BYTES:
        raise ValueError("text size")
    body = data.decode("utf-8")
    if not body.lstrip("\ufeff").strip() or any(ord(c) < 32 and c not in "\r\n\t" for c in body):
        raise ValueError("not plain text")
    return body


def _part(msg: InboundMessage) -> FileContent | None:
    if (
        msg.metadata.get("octop_bot_browser") is not True
        or msg.channel_type != "dashboard"
        or not msg.text.strip()
    ):
        return None
    files = [part for part in msg.content if not isinstance(part, TextContent)]
    if len(files) != 1 or not isinstance(files[0], FileContent):
        return None
    file = files[0]
    path = file.local_path or ""
    if (
        file.url
        or file.data
        or not path.startswith("inbound/")
        or not _filename(path[8:])
        or not _filename(file.filename)
        or normalize_inbound_media_type(file.mime_type or "") != "text/plain"
    ):
        return None
    return file


async def inline_text(msg: InboundMessage, backend: MediaBackend | None) -> str | None:
    part = _part(msg)
    if not part or not backend:
        return None
    try:
        body = decode_text(await backend.read(part.local_path or ""))
    except Exception:
        return None
    return msg.text + "\n\n" + json.dumps({"txt_material": body}, ensure_ascii=False)


def bind_text(
    mid: str, text: str, content: Any, attachments: list[dict[str, str]]
) -> TextUpload | None:
    prefix = text + "\n\n"
    if len(attachments) != 1 or not isinstance(content, str) or not content.startswith(prefix):
        return None
    try:
        raw = attachments[0]
        if (
            not isinstance(raw, dict)
            or raw.get("kind") != "file"
            or not isinstance(raw.get("media_type"), str)
            or normalize_inbound_media_type(raw["media_type"]) != "text/plain"
        ):
            return None
        body = json.loads(content[len(prefix) :])["txt_material"]
        if (
            not isinstance(body, str)
            or json.dumps({"txt_material": body}, ensure_ascii=False) != content[len(prefix) :]
        ):
            return None
        data = body.encode()
        decode_text(data)
        return TextUpload(
            message_id=mid,
            workspace_path=raw["workspace_path"],
            filename=raw["filename"],
            sha256=hashlib.sha256(data).hexdigest(),
        )
    except (ValueError, TypeError, KeyError, RecursionError):
        return None


def history_caption(content: Any, attachments: list[dict[str, str]]) -> Any:
    """Undo exactly the one quoted TXT appended by inline_text, before parsing markup."""
    if isinstance(content, str) and len(attachments) == 1:
        caption, _, material = content.rpartition("\n\n")
        if (
            caption.strip()
            and material.startswith('{"txt_material": ')
            and bind_text("history", caption, content, attachments)
        ):
            return caption
    return content


def text_attachment(msg: InboundMessage, message: Any, mid: str, key: str) -> list[dict[str, str]]:
    if not _part(msg):
        return []
    attachments = inbound_attachments_from_parts(msg.content)
    if message.additional_kwargs.get(key) != attachments:
        return []
    entry = bind_text(mid, msg.text, message.content, attachments)
    return [entry.model_dump()] if entry else []
