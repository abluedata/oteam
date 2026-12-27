"""Workspace downloads and media previews shared by sessions and the file browser."""

import asyncio
import mimetypes
from pathlib import Path

from fastapi.responses import Response

from octop.api.common.content_disposition import content_disposition
from octop.api.common.workspace_download import workspace_download
from octop.infra.workspaces.app_directory import is_app_directory
from octop.infra.workspaces.explorer import read_workspace_file


async def workspace_file_response(
    root: Path, path: str, *, inline: bool = True, byte_range: str | None = None
) -> Response:
    if inline:
        name, data, _, size, modified_ms = await asyncio.to_thread(
            read_workspace_file, root, path=path
        )
        response = Response(
            content=data,
            media_type=mimetypes.guess_type(name)[0] or "application/octet-stream",
            headers={
                "Content-Disposition": content_disposition(name, disposition="inline"),
                "X-File-Size": str(size),
                "X-File-Mtime": str(modified_ms),
                "Cache-Control": "no-store",
            },
        )
    else:
        response = await asyncio.to_thread(workspace_download, root, path, byte_range)
    if is_app_directory(root):
        # The executable preview is confined to AppFrame. Raw source URLs
        # must not run app code on the dashboard's origin.
        response.headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
        response.headers["X-Content-Type-Options"] = "nosniff"
    return response
