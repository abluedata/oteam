"""Shared edit handling for the expert workspace text endpoint."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from pydantic import BaseModel

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.doc_edit import get_doc_converter
from octop.infra.utils.read_content import coerce_read_content

if TYPE_CHECKING:
    from octop_harness.backends.workspace import BackendWorkspace

_TEXT_SAVE_LOCKS = tuple(asyncio.Lock() for _ in range(32))


class WriteFileBody(BaseModel):
    content: str
    """UTF-8 text content. Use ``/upload`` for binary."""

    expected_content: str | None = None


async def write_workspace_text(
    agent_id: str, ws: BackendWorkspace, io_path: str, path: str, body: WriteFileBody
) -> dict[str, Any]:
    converter = get_doc_converter(path)
    if converter is not None:
        # Editable-document paths are always stored as the binary document
        # format. This matters for workspace "new file": an empty .docx created
        # here must be a valid package so its preview (and edit round-trip)
        # works immediately instead of showing a 0-byte file.
        try:
            data = converter.from_markdown(body.content)
        except Exception as exc:
            raise OctopError(
                ErrorCode.SLASH_BAD_ARGS,
                f"cannot build document for {path!r}: {exc}",
            ) from exc
    else:
        data = body.content.encode("utf-8")
    try:
        async with _TEXT_SAVE_LOCKS[hash((agent_id, io_path)) % len(_TEXT_SAVE_LOCKS)]:
            if body.expected_content is not None:
                current = await ws.aread_text(io_path)
                if current is None or coerce_read_content(current) != body.expected_content:
                    raise HTTPException(status_code=409, detail="Workspace file changed")
            await ws.aupload_bytes(io_path, data)
    except HTTPException:
        raise
    except Exception as exc:
        raise OctopError(ErrorCode.NOT_FOUND, f"cannot write {path!r}: {exc}") from exc
    return {"path": path, "size": len(data)}
