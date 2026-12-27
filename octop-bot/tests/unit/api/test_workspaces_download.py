"""Standalone workspace downloads keep previews bounded and pin the authorized file."""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor

import pytest
from tests.unit.api.test_workspace_sessions import server as server

from octop.api.routers import workspaces
from octop.infra.utils.paths import PathLayout

ENDPOINT = "/api/workspaces/default/file"


@pytest.fixture
def workspace(server, tmp_path):
    paths = PathLayout(tmp_path / "octop")
    root = paths.root / "workspace"
    root.mkdir()
    server.app.state.octop_server.paths = paths
    server.app.include_router(workspaces.router, prefix="/api/workspaces")
    server.sign_in(server.admin)
    return root


def test_download_over_preview_limit(server, workspace):
    file = workspace / "样本.bin"
    limit = 20 * 1024 * 1024
    with file.open("wb") as output:
        output.seek(limit)
        output.write(b"end")
    size = limit + 3
    params = {"path": file.name}
    assert server.client.get(ENDPOINT, params=params).status_code == 400
    assert (
        server.client.get(ENDPOINT, params=params, headers={"Range": "bytes=0-1"}).status_code
        == 400
    )

    params["inline"] = "false"
    response = server.client.get(ENDPOINT, params=params)
    assert response.status_code == 200
    assert len(response.content) == size
    assert response.content[-3:] == b"end"
    assert response.headers["Content-Type"] == "application/octet-stream"
    assert response.headers["Content-Disposition"].startswith('attachment; filename="download.bin"')
    assert "filename*=UTF-8''" in response.headers["Content-Disposition"]
    assert response.headers["Content-Length"] == response.headers["X-File-Size"] == str(size)
    assert response.headers["X-File-Mtime"] == str(int(file.stat().st_mtime * 1000))
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Accept-Ranges"] == "bytes"

    partial = server.client.get(ENDPOINT, params=params, headers={"Range": "bytes=-3"})
    assert partial.status_code == 206
    assert partial.headers["Content-Range"] == f"bytes {limit}-{size - 1}/{size}"
    assert partial.content == b"end"


def test_concurrent_downloads_have_independent_bounded_ranges(server, workspace):
    (workspace / "sample").write_bytes(b"abcdef")
    params = {"path": "sample", "inline": "false"}

    def get(part):
        return server.client.get(ENDPOINT, params=params, headers={"Range": part})

    ranges = {
        "bytes=1-3": ("1-3", b"bcd"),
        "bytes=1-1": ("1-1", b"b"),
        "bytes=3-": ("3-5", b"def"),
        "bytes=2-99": ("2-5", b"cdef"),
        "bytes=-2": ("4-5", b"ef"),
        "bytes=-99": ("0-5", b"abcdef"),
    }
    with ThreadPoolExecutor(max_workers=3) as pool:
        for response, (interval, data) in zip(pool.map(get, ranges), ranges.values(), strict=True):
            assert response.status_code == 206
            assert response.headers["Content-Range"] == f"bytes {interval}/6"
            assert response.headers["Content-Length"] == str(len(data))
            assert response.headers["X-File-Size"] == "6"
            assert response.content == data

    for invalid in ("bytes=6-", "bytes=4-3", "bytes=-0", "bytes=-", "bytes=0-1,4-5"):
        response = get(invalid)
        assert response.status_code == 416
        assert response.headers["Content-Range"] == "bytes */6"
        assert response.content == b""

    (workspace / "sample").write_bytes(b"")
    assert server.client.get(ENDPOINT, params=params).content == b""
    empty = get("bytes=0-")
    assert empty.status_code == 416
    assert empty.headers["Content-Range"] == "bytes */0"


def test_download_cannot_bypass_workspace_or_path_permissions(server, workspace, tmp_path):
    outside = tmp_path / "private"
    outside.mkdir()
    (outside / "secret").write_bytes(b"private")
    item = server.client.post("/api/workspaces", json={"location": str(outside)}).json()
    project_file = f"/api/workspaces/{item['id']}/file"
    params = {"path": "secret", "inline": "false"}
    assert server.client.get(project_file, params=params).content == b"private"
    server.sign_in(server.other)
    assert server.client.get(project_file, params=params).status_code in (403, 404)
    server.sign_in(server.admin)

    (workspace / ".git").mkdir()
    (workspace / ".git/config").write_bytes(b"git")
    (workspace / "sub/.git").mkdir(parents=True)
    (workspace / "sub/.git/config").write_bytes(b"git")
    paths = [".git/config", "../secret", "sub/.git/config"]
    if os.name == "posix":
        (workspace / "outside").symlink_to(outside, target_is_directory=True)
        (workspace / "hidden").symlink_to(workspace / ".git/config")
        paths.extend(["outside/secret", "hidden"])
    for path in paths:
        response = server.client.get(
            ENDPOINT, params={"path": path, "inline": "false"}, headers={"Range": "bytes=-1"}
        )
        assert response.status_code == 403, path


@pytest.mark.skipif(os.name != "posix", reason="Requires unprivileged symlinks")
def test_cyclic_link_is_not_a_server_error(server, workspace):
    (workspace / "loop").symlink_to(workspace / "loop")
    for inline in (False, True):
        response = server.client.get(ENDPOINT, params={"path": "loop", "inline": inline})
        assert response.status_code in (403, 404)


@pytest.mark.skipif(os.name != "posix", reason="Replacing an open file is POSIX-specific")
async def test_download_streams_the_original_file_even_if_path_is_replaced(tmp_path):
    from octop.api.common.workspace_download import workspace_download

    root = tmp_path / "root"
    root.mkdir()
    original = root / "download"
    content = b"a" * 600_000 + b"last"
    original.write_bytes(content)
    response = workspace_download(root, original.name, None)
    original.unlink()
    outside = tmp_path / "elsewhere"
    outside.write_bytes(b"wrong content")
    original.symlink_to(outside)

    chunks = []

    async def send(message):
        if message.get("body"):
            chunks.append(message["body"])

    async def receive():
        return {"type": "http.disconnect"}

    await response({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, send)
    assert len(chunks) > 1
    assert b"".join(chunks) == content


@pytest.mark.parametrize("disconnect_at", ["http.response.start", "http.response.body"])
async def test_download_closes_on_disconnect_or_invalid_range(tmp_path, monkeypatch, disconnect_at):
    import asyncio

    from octop.api.common import workspace_download

    opened = []
    original = workspace_download.open_workspace_file

    def capture(*args, **kwargs):
        result = original(*args, **kwargs)
        opened.append(result[1])
        return result

    async def send(message):
        if message["type"] == disconnect_at:
            raise asyncio.CancelledError()

    async def receive():
        return {"type": "http.disconnect"}

    monkeypatch.setattr(workspace_download, "open_workspace_file", capture)
    (tmp_path / "sample").write_bytes(b"test")
    response = workspace_download.workspace_download(tmp_path, "sample", "bytes=0-")
    with pytest.raises(asyncio.CancelledError):
        await response({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, send)
    assert opened[-1].closed
    assert workspace_download.workspace_download(tmp_path, "sample", "bytes=5-").status_code == 416
    assert opened[-1].closed


@pytest.mark.skipif(os.name != "posix", reason="Requires unprivileged symlinks")
def test_download_rejects_replaced_workspace_root(server, workspace, tmp_path, monkeypatch):
    outside = tmp_path / "other"
    outside.mkdir()
    (outside / "same").write_bytes(b"private")
    (workspace / "same").write_bytes(b"public")
    resolve = workspaces.resolve_workspace_root

    def replace_after_check(*args, **kwargs):
        root = resolve(*args, **kwargs)
        root.rename(root.with_name("original"))
        root.symlink_to(outside, target_is_directory=True)
        return root

    monkeypatch.setattr(workspaces, "resolve_workspace_root", replace_after_check)
    response = server.client.get(ENDPOINT, params={"path": "same", "inline": "false"})
    assert response.status_code == 403
