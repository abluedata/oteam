"""Deliver only images bound to the current private intake, never caller-supplied paths."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
from io import BytesIO
from typing import TYPE_CHECKING

from octop_gateway.models import ImageContent
from pydantic import BaseModel, ConfigDict, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.thread_messages import ThreadMessageRepo, ThreadMessageRow
from octop.infra.errors import OctopError
from octop.infra.gateway.media.attachment_hints import (
    VISION_MAX_COUNT,
    fit_inline_image_block,
    make_image_url_block,
    make_workspace_image_ref,
    sniff_image_media_type,
)
from octop.infra.gateway.media.inbound_store import (
    canonicalize_inbound_media_type,
    read_inbound_bytes,
    validate_inbound_size,
)
from octop.infra.gateway.media.private_text import TextUpload, bind_text, decode_text
from octop.infra.gateway.process.message_keys import AUTHOR_USER_ID_KEY, INBOUND_ATTACHMENTS_KEY
from octop.infra.run_control import ControlError

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager

    from .goals import Goal


class PersonalImage(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    message_id: str = Field(min_length=1)
    expert_id: str = Field(default="", exclude_if=lambda v: not v)
    workspace_path: str
    mime_type: str
    sha256: str = Field(pattern="^[0-9a-f]{64}$")


def _metadata(attachments: list[dict[str, str]], mid: str) -> list[tuple[str, str]]:
    if (
        not mid.strip()
        or not isinstance(attachments, list)
        or not 0 < len(attachments) <= VISION_MAX_COUNT
    ):
        raise ControlError("image_unavailable")
    items: list[tuple[str, str]] = []
    for att in attachments:
        if not isinstance(att, dict):
            raise ControlError("image_unavailable")
        if "message_id" in att:
            if att["message_id"] != mid:
                raise ControlError("source_conflict")
            mime = att.get("mime_type")
        else:
            if att.get("kind") != "image":
                raise ControlError("image_unavailable")
            mime = att.get("media_type")
        path = att.get("workspace_path")
        if (
            not isinstance(path, str)
            or not path.startswith("inbound/")
            or not isinstance(mime, str)
        ):
            raise ControlError("image_unavailable")
        name = path.removeprefix("inbound/")
        if (
            not name
            or name.startswith(".")
            or name.strip() != name
            or not name.isprintable()
            or any(c in name for c in "/\\:")
            or any(key == path for key, _ in items)
        ):
            raise ControlError("image_unavailable")
        mime = canonicalize_inbound_media_type(mime)
        if mime not in {"image/png", "image/jpeg", "image/gif", "image/webp"}:
            raise ControlError("image_unavailable")
        items.append((path, mime))
    return items


def matches_image_turn(
    row: ThreadMessageRow, owner: int, text: str, attachments: list[dict[str, str]]
) -> bool:
    """Compare the trusted gateway turn or its frozen copy to a projected human message."""
    if row.role != "human" or not row.message_id:
        return False
    try:
        data = json.loads(row.message_json)["data"]
        kwargs = data["additional_kwargs"]
        author = kwargs[AUTHOR_USER_ID_KEY]
        expected = _metadata(attachments, row.message_id)
        actual = _metadata(kwargs[INBOUND_ATTACHMENTS_KEY], row.message_id)
        if type(author) is not int or author != owner or expected != actual:
            return False
        content = data["content"]
        return isinstance(content, list) and content == [
            {"type": "text", "text": text},
            *[
                make_workspace_image_ref(workspace_path=path, mime_type=mime)
                for path, mime in actual
            ],
        ]
    except (ControlError, ValueError, KeyError, TypeError):
        return False


def matches_upload_turn(
    row: ThreadMessageRow, owner: int, text: str, attachments: list[dict[str, str]]
) -> bool:
    if (
        len(attachments) != 1
        or not isinstance(attachments[0], dict)
        or attachments[0].get("kind") != "file"
    ):
        return matches_image_turn(row, owner, text, attachments)
    try:
        data = json.loads(row.message_json)["data"]
        kwargs = data["additional_kwargs"]
        author = kwargs[AUTHOR_USER_ID_KEY]
        if row.role != "human" or not row.message_id or type(author) is not int or author != owner:
            return False
        entry = bind_text(row.message_id, text, data["content"], kwargs[INBOUND_ATTACHMENTS_KEY])
        return bool(entry and entry.model_dump() == attachments[0])
    except (TypeError, KeyError, ValueError):
        return False


def _verify_source(
    db: DatabasePool,
    owner: int,
    chief_id: str,
    thread_id: str,
    message_id: str,
    attachments: list[dict[str, str]],
    text: str | None,
) -> None:
    from .personal_experts import private_chief_thread

    try:
        if private_chief_thread(db, owner, thread_id).agent_id != chief_id:
            raise ControlError("forbidden")
    except OctopError as exc:
        raise ControlError("forbidden") from exc
    # The gateway may still be projecting this turn. Recheck any existing projection.
    row = ThreadMessageRepo(db).anchored_message(thread_id, None, message_id)
    if row is not None:
        if text is None:
            try:
                text = json.loads(row.message_json)["data"]["content"][0]["text"]
            except (ValueError, KeyError, IndexError, TypeError) as exc:
                raise ControlError("source_conflict") from exc
        if not isinstance(text, str) or not matches_upload_turn(row, owner, text, attachments):
            raise ControlError("source_conflict")


def _prepare_image(data: bytes, mime: str) -> tuple[str, ImageContent]:
    from PIL import Image

    validate_inbound_size(data)
    if sniff_image_media_type(data) != mime:
        raise ControlError("image_unavailable")
    with Image.open(BytesIO(data)) as image:
        image.verify()
    block = fit_inline_image_block(make_image_url_block(base64.b64encode(data).decode(), mime))
    if block.get("type") != "image_url":
        raise ControlError("image_unavailable")
    media, _, payload = block["image_url"]["url"].partition(";base64,")
    if not payload:
        raise ControlError("image_unavailable")
    return hashlib.sha256(data).hexdigest(), ImageContent(
        data=payload, mime_type=media.removeprefix("data:")
    )


def validated_image_digest(data: bytes, mime: str) -> str:
    """Validate the bytes before issuing a scoped upload receipt."""
    try:
        digest, _ = _prepare_image(data, canonicalize_inbound_media_type(mime))
        return digest
    except Exception as exc:
        raise ControlError("image_unavailable") from exc


async def _read(
    registry: AgentManager,
    chief_id: str,
    path: str,
    mime: str,
) -> tuple[str, ImageContent]:
    from octop.infra.gateway.process.agent_resolve import harness_workspace_for_agent

    workspace = harness_workspace_for_agent(registry, chief_id)
    if workspace is None:
        raise ControlError("image_unavailable")
    try:
        data = await read_inbound_bytes(workspace, path)
        return await asyncio.to_thread(_prepare_image, data, mime)
    except Exception as exc:
        raise ControlError("image_unavailable") from exc


async def freeze_images(
    registry: AgentManager,
    owner: int,
    chief_id: str,
    thread_id: str,
    message_id: str,
    attachments: list[dict[str, str]],
    text: str | None = None,
) -> list[PersonalImage]:
    """Called exclusively with gateway-produced attachment metadata for this turn."""
    if not attachments:
        return []
    if not registry.personal_tasks:
        raise ControlError("forbidden")
    items = _metadata(attachments, message_id)
    await asyncio.to_thread(
        _verify_source,
        registry.personal_tasks.db,
        owner,
        chief_id,
        thread_id,
        message_id,
        attachments,
        text,
    )
    result = []
    for path, mime in items:
        digest, _ = await _read(registry, chief_id, path, mime)
        result.append(
            PersonalImage(message_id=message_id, workspace_path=path, mime_type=mime, sha256=digest)
        )
    return result


def _task_source(
    db: DatabasePool,
    goal: Goal,
    images: list[PersonalImage],
    text_file: TextUpload | None = None,
    *,
    preview: bool = False,
) -> str:
    from .goals import Goals

    goals = Goals(db)
    if not preview and not goals.allows(goal.owner_id, goal.group_id, "execute"):
        raise ControlError("forbidden")
    saved = goals.read(goal.owner_id, goal.group_id, include_archived=preview)
    if (
        saved.owner_id != goal.owner_id
        or not saved.plan.personal_chat
        or saved.revoked
        or not saved.plan.execution
        or saved.plan.execution.images != images
        or saved.plan.execution.text_file != text_file
        or saved.plan.experts != goal.plan.experts
    ):
        raise ControlError("forbidden")
    with db.connect() as conn:
        link = conn.execute(
            """SELECT source_id, agent_id, source_kind, created_by, source_message_id
               FROM organization_message_links WHERE group_id=? ORDER BY id LIMIT 1""",
            (goal.group_id,),
        ).fetchone()
    if (
        not link
        or link["source_kind"] != "chat_thread"
        or link["created_by"] != goal.owner_id
        or (text_file and text_file.message_id != link["source_message_id"])
        or any(image.message_id != link["source_message_id"] for image in images)
    ):
        raise ControlError("forbidden")
    chief = str(link["agent_id"])
    _verify_source(
        db,
        goal.owner_id,
        chief,
        link["source_id"],
        link["source_message_id"],
        [text_file.model_dump()] if text_file else [image.model_dump() for image in images],
        saved.plan.original_text or saved.plan.intent.goal,
    )
    if any(image.expert_id for image in images):
        from .personal_experts import assigned_expert

        if (
            not saved.plan.parent_task_id
            or len(saved.plan.experts) != 1
            or any(image.expert_id != saved.plan.experts[0].agent_id for image in images)
        ):
            raise ControlError("forbidden")
        assigned_expert(db, goal.owner_id, saved.plan.experts[0])
        return saved.plan.experts[0].agent_id
    return chief


async def load_task_images(
    db: DatabasePool, registry: AgentManager, goal: Goal, *, preview: bool = False
) -> list[ImageContent]:
    """Resolve only the digest-bound intake of the executing task's original private chat."""
    if not goal.plan.execution or not goal.plan.execution.images:
        return []
    images = goal.plan.execution.images
    agent = await asyncio.to_thread(_task_source, db, goal, images, preview=preview)
    return await verified_images(registry, agent, images)


async def verified_images(
    registry: AgentManager, agent: str, images: list[PersonalImage]
) -> list[ImageContent]:
    """Only read after validating the complete set of upload paths and source grants."""
    items = _metadata([item.model_dump() for item in images], images[0].message_id)
    result = []
    for item, (path, mime) in zip(images, items, strict=True):
        digest, image = await _read(registry, agent, path, mime)
        if digest != item.sha256:
            raise ControlError("image_unavailable")
        result.append(image)
    return result


async def read_text_upload(registry: AgentManager, agent: str, item: TextUpload) -> str:
    from octop.infra.gateway.process.agent_resolve import harness_workspace_for_agent

    workspace = harness_workspace_for_agent(registry, agent)
    if workspace is None:
        raise ControlError("attachment_unavailable")
    try:
        data = await read_inbound_bytes(workspace, item.workspace_path)
        if hashlib.sha256(data).hexdigest() != item.sha256:
            raise ControlError("attachment_unavailable")
        return decode_text(data)
    except Exception as exc:
        raise ControlError("attachment_unavailable") from exc


async def load_task_text(
    db: DatabasePool, registry: AgentManager, goal: Goal, *, preview: bool = False
) -> str:
    upload = goal.plan.execution.text_file if goal.plan.execution else None
    if not upload:
        raise ControlError("forbidden")
    agent = await asyncio.to_thread(_task_source, db, goal, [], upload, preview=preview)
    return await read_text_upload(registry, agent, upload)
