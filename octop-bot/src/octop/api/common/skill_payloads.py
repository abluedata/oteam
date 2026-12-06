"""Canonical Pydantic request DTOs and Base64 file decoders shared by skills and skill-packages APIs."""

from __future__ import annotations

import base64

from pydantic import BaseModel

from octop.infra.errors import ErrorCode, OctopError


class SkillFilePart(BaseModel):
    path: str
    content_base64: str


class LocalizedSkillCopy(BaseModel):
    zh: str | None = None
    en: str | None = None


def decode_skill_body_files(
    *,
    content: str,
    files: list[SkillFilePart] | None,
) -> list[tuple[str, bytes]]:
    """Decode multi-file Base64 skill payloads or fall back to single ``SKILL.md`` content."""
    if files:
        decoded: list[tuple[str, bytes]] = []
        for part in files:
            try:
                decoded.append((part.path, base64.b64decode(part.content_base64, validate=True)))
            except Exception as exc:
                raise OctopError(
                    ErrorCode.SLASH_BAD_ARGS,
                    f"invalid base64 content for {part.path!r}",
                ) from exc
        return decoded
    if not content:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "content or files is required")
    return [("SKILL.md", content.encode("utf-8"))]
