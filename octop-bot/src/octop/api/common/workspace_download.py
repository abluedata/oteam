"""Stream single-range downloads from an already authorized workspace."""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path
from typing import BinaryIO

from fastapi.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from octop.api.common.content_disposition import content_disposition
from octop.infra.workspaces.explorer import open_workspace_file


def _interval(header: str, size: int) -> tuple[int, int] | None:
    """Return a half-open byte range, including suffixes and open ends."""
    match = re.fullmatch(r"bytes=([0-9]*)-([0-9]*)", header.strip(), re.IGNORECASE)
    if not match:
        return None
    first, last = match.groups()
    try:
        start = int(first) if first else max(0, size - int(last))
        end = min(int(last) + 1, size) if first and last else size
    except ValueError:
        return None
    return (start, end) if start < end else None


def _chunks(stream: BinaryIO, remaining: int) -> Iterator[bytes]:
    while remaining:
        data = stream.read(min(remaining, 256 * 1024))
        if not data:
            break
        remaining -= len(data)
        yield data


class _Download(StreamingResponse):
    """Close even when the client disconnects before receiving the first chunk."""

    cleanup: ExitStack

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        with self.cleanup:
            await super().__call__(scope, receive, send)


def workspace_download(root: Path, path: str, byte_range: str | None) -> Response:
    with ExitStack() as stack:
        name, stream, _, size, modified_ms = open_workspace_file(root, path=path)
        stack.enter_context(stream)
        headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
        start, end = 0, size
        if byte_range is not None:
            interval = _interval(byte_range, size)
            if interval is None:
                headers["Content-Range"] = f"bytes */{size}"
                return Response(status_code=416, headers=headers)
            start, end = interval
            headers["Content-Range"] = f"bytes {start}-{end - 1}/{size}"
            stream.seek(start)
        response = _Download(
            _chunks(stream, end - start),
            status_code=206 if byte_range is not None else 200,
            media_type="application/octet-stream",
            headers={
                **headers,
                "Content-Disposition": content_disposition(name),
                "Content-Length": str(end - start),
                "X-File-Size": str(size),
                "X-File-Mtime": str(modified_ms),
            },
        )
        response.cleanup = stack.pop_all()
        return response
