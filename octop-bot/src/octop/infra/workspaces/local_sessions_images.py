"""Validated inline images for local session transports."""

from __future__ import annotations

import asyncio
import base64
import binascii
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, Literal, Self

from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field, model_validator

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGES = 4


class LocalSessionImage(BaseModel):
    name: str = Field(default="image", max_length=255)
    mime_type: Literal["image/png", "image/jpeg", "image/gif", "image/webp"]
    data: str = Field(min_length=1, max_length=4 * ((MAX_IMAGE_BYTES + 2) // 3))

    @model_validator(mode="after")
    def validate_image(self) -> Self:
        try:
            raw = base64.b64decode(self.data, validate=True)
            if len(raw) > MAX_IMAGE_BYTES:
                raise ValueError("Image exceeds 5 MiB")
            with Image.open(BytesIO(raw)) as image:
                expected = {
                    "PNG": "image/png",
                    "JPEG": "image/jpeg",
                    "GIF": "image/gif",
                    "WEBP": "image/webp",
                }.get(image.format or "")
                if expected != self.mime_type:
                    raise ValueError("Image content does not match its media type")
                image.verify()
        except (
            binascii.Error,
            OSError,
            UnidentifiedImageError,
            Image.DecompressionBombError,
        ) as exc:
            raise ValueError("Invalid image data") from exc
        return self


@asynccontextmanager
async def cli_image_files(images: list[LocalSessionImage]) -> AsyncIterator[list[str]]:
    if not images:
        yield []
        return
    with TemporaryDirectory(prefix="oteam-session-images-") as folder:

        def write() -> list[str]:
            paths: list[str] = []
            for index, image in enumerate(images):
                suffix = image.mime_type.split("/")[1]
                path = Path(folder) / f"{index}.{suffix}"
                path.write_bytes(base64.b64decode(image.data))
                paths.append(str(path))
            return paths

        yield await asyncio.to_thread(write)


def image_block_markdown(block: dict[str, Any]) -> str:
    """Retain inline transcript images without loading arbitrary URLs or local files."""
    url = block.get("image_url") if block.get("type") == "input_image" else None
    source = block.get("source")
    if block.get("type") == "image" and isinstance(source, dict) and source.get("type") == "base64":
        mime, data = source.get("media_type"), source.get("data")
        if isinstance(mime, str) and isinstance(data, str):
            url = f"data:{mime};base64,{data}"
    if not isinstance(url, str) or len(url) > 4 * ((MAX_IMAGE_BYTES + 2) // 3) + 64:
        return ""
    if not re.fullmatch(r"data:image/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}", url):
        return ""
    return f"![image]({url})"


_IMAGE_LABEL = re.compile(
    r"(?P<code>```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)"
    r'|<image\s+name=(?:\[Image #\d+\]|"\[Image #\d+\]"|\'\[Image #\d+\]\')'
    r'\s+path=(?:"[^"]*"|\'[^\']*\')\s*>\s*</image>'
)
_INLINE_IMAGE = re.compile(
    r"!\[image\]\(data:image/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}\)"
)


def strip_image_labels(text: str) -> str:
    """Hide empty Codex attachment wrappers, preserving literal tags inside code."""
    return _IMAGE_LABEL.sub(lambda match: match.group("code") or "", text).strip()


def image_text_preview(text: str) -> str:
    """Keep generated image data out of sidebar titles and previews."""
    return _INLINE_IMAGE.sub("", text).strip() or "🖼️"


def strip_inline_images(text: str) -> str:
    """Replace inline base64 image payloads with a compact placeholder for text handoffs."""
    return _INLINE_IMAGE.sub("[image]", text).strip()
