"""Workspace downloads and media previews shared by sessions and the file browser."""

import asyncio
import mimetypes
from pathlib import Path

from fastapi.responses import Response

from octop.api.common.content_disposition import content_disposition
from octop.infra.workspaces.app_directory import is_app_directory
from octop.infra.workspaces.explorer import read_workspace_file


async def workspace_file_response(root: Path, path: str, *, inline: bool = True) -> Response:
    name, data, _, size, modified_ms = await asyncio.to_thread(read_workspace_file, root, path=path)
    headers = {
        "Content-Disposition": content_disposition(
            name, disposition="inline" if inline else "attachment"
        ),
        "X-File-Size": str(size),
        "X-File-Mtime": str(modified_ms),
        "Cache-Control": "no-store",
    }
    if is_app_directory(root):
        # The executable preview is confined to AppFrame. Raw source URLs
        # must not run app code on the dashboard's origin.
        headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
        headers["X-Content-Type-Options"] = "nosniff"
    mime = mimetypes.guess_type(name)[0] if inline else None
    return Response(content=data, media_type=mime or "application/octet-stream", headers=headers)
