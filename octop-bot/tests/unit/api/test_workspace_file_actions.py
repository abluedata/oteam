"""Workspace explorer menu actions and authorization."""

import os
from pathlib import Path

import pytest
from tests.unit.api.test_local_sessions import hub as hub
from tests.unit.api.test_local_sessions import workspace_server as workspace_server

from octop.api.routers import workspaces
from octop.infra.errors import OctopError
from octop.infra.workspaces import file_actions
from octop.infra.workspaces.file_actions import apply_workspace_action


def test_workspace_file_actions(hub, tmp_path, monkeypatch):
    hub.app.include_router(workspaces.router, prefix="/api/workspaces")
    project = tmp_path / "menu"
    project.mkdir()
    result = hub.client.post("/api/workspaces", json={"location": str(project)})
    assert result.json()["can_write"] is True
    workspace = f"/api/workspaces/{result.json()['id']}"
    endpoint = f"{workspace}/file-actions"
    assert hub.client.post(f"{workspace}/folders", json={"name": "docs"}).status_code == 200
    assert (
        hub.client.post("/api/workspaces/default/folders", json={"name": "docs"}).status_code == 403
    )

    def mutate(action, path, destination=None):
        return hub.client.post(
            endpoint, json={"action": action, "path": path, "destination": destination}
        ).status_code

    assert mutate("create", "docs/one.md") == 200
    original = project / "docs" / "one.md"
    assert original.read_bytes() == b""
    original.write_bytes(b"one")
    assert mutate("create", "docs/one.md") == 409
    assert mutate("copy", "docs", "notes") == 200
    assert (project / "notes" / "one.md").read_bytes() == b"one"
    assert mutate("move", "docs/one.md", "two.md") == 200
    assert not original.exists()
    assert mutate("move", "two.md", "notes/one.md") == 409
    assert mutate("copy", "two.md", "notes/one.md") == 409
    assert mutate("move", "notes", "notes/archive") == 403
    assert mutate("copy", "notes", "notes/archive") == 403
    assert mutate("create", "missing/one") == 404
    trashed = []
    monkeypatch.setattr(file_actions, "send2trash", trashed.append)
    assert mutate("trash", "notes") == 200
    assert trashed == [str(project.resolve() / "notes")]
    assert (
        hub.client.post(
            "/api/workspaces/default/file-actions", json={"action": "trash", "path": "two.md"}
        ).status_code
        == 403
    )
    hub.sign_in(hub.other)
    assert mutate("trash", "two.md") in {403, 404}
    assert hub.client.post(f"{workspace}/folders", json={"name": "other"}).status_code in {403, 404}
    assert len(trashed) == 1
    assert (project / "two.md").read_bytes() == b"one"


@pytest.mark.parametrize("path", [".", "../outside", ".git/config", "docs/.env", "/tmp", "C:\\x"])
def test_protected_paths(tmp_path: Path, path: str) -> None:
    (tmp_path / "file").touch()
    with pytest.raises(OctopError):
        apply_workspace_action(tmp_path, action="create", path=path)
    with pytest.raises(OctopError):
        apply_workspace_action(tmp_path, action="move", path="file", destination=path)


@pytest.mark.skipif(os.name != "posix", reason="requires symlink support")
def test_block_links(tmp_path: Path) -> None:
    root = tmp_path / "root"
    folder = root / "folder"
    folder.mkdir(parents=True)
    (folder / "link").symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(OctopError):
        apply_workspace_action(root, action="create", path="folder/link/escape")
    with pytest.raises(OctopError):
        apply_workspace_action(root, action="copy", path="folder", destination="new")
    assert not (root / "new").exists()
    assert not (tmp_path / "escape").exists()


def test_unavailable_trash_never_unlinks(tmp_path: Path, monkeypatch) -> None:
    def unavailable(path: str) -> None:
        raise PermissionError(path)

    original = tmp_path / "document.txt"
    original.write_bytes(b"content")
    monkeypatch.setattr(file_actions, "send2trash", unavailable)
    with pytest.raises(OctopError):
        apply_workspace_action(tmp_path, action="trash", path=original.name)
    assert original.read_bytes() == b"content"
