"""Resolve only the selected, visible human messages of a private turn."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.thread_messages import ThreadMessageRepo, ThreadMessageRow
from octop.infra.gateway.media.private_text import TextUpload
from octop.infra.run_control import ControlError

from .personal_experts import private_task_thread
from .personal_images import PersonalImage, matches_upload_turn


def owned_text(row: ThreadMessageRow, owner: int) -> str:
    try:
        data = json.loads(row.message_json)["data"]
        author = data["additional_kwargs"]["octop_author_user_id"]
        if type(author) is not int or data["additional_kwargs"].get("octop_inbound_attachments"):
            return ""
        content = data["content"]
    except (ValueError, KeyError, TypeError):
        return ""
    if row.role == "human" and author == owner and isinstance(content, str):
        return content
    return ""


def matches_source(row: ThreadMessageRow, owner: int, turn: dict[str, Any]) -> bool:
    if attachments := turn.get("attachments"):
        return matches_upload_turn(row, owner, turn["text"], attachments)
    return bool(owned_text(row, owner) == turn["text"])


def check_budget(*parts: str) -> None:
    # Leave space for the execution envelope, instructions and previous outputs.
    if sum(len(json.dumps(p, ensure_ascii=False).encode()) for p in parts) > 48000:
        raise ControlError("context_budget")


TASK_PREFIXES = ("result:", "file:")


def check_material_scope(text: str, refs: list[str]) -> None:
    """An explicit exclusion narrows the material, never authorizes a recipient."""
    for prefix, nouns in (
        ("result:", r"(?:交付(?:结果|物)|结果|成果)"),
        ("file:", r"(?:原始?|源)?(?:附件|文件|TXT)"),
    ):
        if any(ref.startswith(prefix) for ref in refs) and re.search(
            rf"(?:不要|不得|禁止|不|别|勿)\s*(?:转发?|发送?|引用|携带|包含|带上?|转交)\s*{nouns}",
            text,
            re.I,
        ):
            raise ControlError("dispatch_declined")


def has_task_material(materials: str) -> bool:
    if not materials:
        return False
    try:
        header = json.loads(materials.partition("\n")[0])
    except ValueError:
        return False
    return isinstance(header, dict) and any(ref.startswith(TASK_PREFIXES) for ref in header)


def referenced_material(
    db: DatabasePool,
    owner: int,
    tid: str,
    turn: dict[str, Any],
    refs: list[str],
    *,
    verifying: bool = False,
) -> str:
    private_task_thread(db, owner, tid)
    mid = str(turn["message_id"])
    repo = ThreadMessageRepo(db)
    anchor = repo.anchored_message(tid, None, mid)
    if anchor and not matches_source(anchor, owner, turn):
        raise ControlError("source_conflict")
    if not refs:
        return ""
    check_material_scope(text=turn["text"], refs=refs)
    if len(refs) > 32 or (
        any(not ref.startswith(TASK_PREFIXES) for ref in refs)
        and (not turn.get("history_ready") or repo.projection_status(tid) != "ready")
    ):
        raise ControlError("clarify_missing_material")
    visible = turn.get("refs") or {}
    sources: dict[str, str] = {}
    bodies: list[str] = []
    for ref in dict.fromkeys(refs):
        if ref.startswith(TASK_PREFIXES):
            from .personal_actions import task_material

            expected = (turn.get("task_refs") or {}).get(ref)
            if not verifying and not expected:
                raise ControlError("clarify_missing_material")
            body, digest = task_material(db, owner, tid, ref, expected)
            sources[ref] = digest
            bodies.append(f"[source_message_id={json.dumps(ref, ensure_ascii=False)}]\n{body}")
            continue
        if not ref or ref == mid or ref not in visible:
            raise ControlError("clarify_missing_material")
        row = repo.anchored_message(tid, None, ref)
        if not row or row.seq > turn["history_end"] or (anchor and row.seq >= anchor.seq):
            raise ControlError("clarify_missing_material")
        text = owned_text(row, owner)
        digest = hashlib.sha256(text.encode()).hexdigest()
        if not text.strip() or digest != visible[ref]:
            raise ControlError("clarify_missing_material")
        sources[ref] = digest
        bodies.append(f"[source_message_id={json.dumps(ref, ensure_ascii=False)}]\n{text}")
    result = json.dumps(sources, ensure_ascii=False) + "\n" + "\n\n".join(bodies)
    check_budget(turn["text"], result)
    return result


def verify_source(
    db: DatabasePool,
    owner: int,
    tid: str,
    mid: str,
    text: str,
    materials: str,
    images: list[PersonalImage] | None = None,
    text_file: TextUpload | None = None,
) -> None:
    """Re-read the exact frozen sources under the intake transaction."""
    try:
        sources = json.loads(materials.partition("\n")[0]) if materials else {}
    except ValueError as exc:
        raise ControlError("clarify_missing_material") from exc
    if not isinstance(sources, dict):
        raise ControlError("clarify_missing_material")
    turn = {
        "message_id": mid,
        "text": text,
        "refs": sources,
        "attachments": [text_file.model_dump()]
        if text_file
        else [image.model_dump() for image in images or []],
        "history_ready": True,
        "history_end": ThreadMessageRepo(db).head(tid),
    }
    if referenced_material(db, owner, tid, turn, list(sources), verifying=True) != materials:
        raise ControlError("clarify_missing_material")
