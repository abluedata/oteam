"""Unit tests for standalone panoramic workspace explorer domain helpers."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from octop.api.routers.workspaces import WorkspaceGitDiffResponseModel
from octop.infra.errors import OctopError
from octop.infra.workspaces import save_workspace_text
from octop.infra.workspaces.explorer import (
    _read_git_branch,
    create_workspace_subfolder,
    get_workspace_git_diff_async,
    list_workspace_files,
    list_workspace_memories,
    read_workspace_file,
)


def test_list_search_read_and_mkdir(tmp_path: Path) -> None:
    (tmp_path / "docs").mkdir()
    md = tmp_path / "docs" / "guide.md"
    md.write_text("# 标题一\n\n## 子章节\n内容\n", encoding="utf-8")
    (tmp_path / "AGENTS.md").write_text("# Agents\n", encoding="utf-8")
    (tmp_path / ".git").mkdir()
    (tmp_path / ".git" / "config").write_text("[core]\n", encoding="utf-8")

    root_listing = list_workspace_files(tmp_path, path=".")
    names = [e["name"] for e in root_listing["entries"]]
    assert "docs" in names
    assert "AGENTS.md" in names
    assert ".git" not in names

    search_res = list_workspace_files(tmp_path, path=".", query="guide")
    assert [e["path"] for e in search_res["entries"]] == ["docs/guide.md"]

    name, data, rel, size, modified_ms = read_workspace_file(tmp_path, path="docs/guide.md")
    assert name == "guide.md"
    assert rel == "docs/guide.md"
    assert size == len(data)
    assert modified_ms > 0
    assert "# 标题一" in data.decode("utf-8")

    created = create_workspace_subfolder(tmp_path, parent_path="docs", name="notes")
    assert created["is_dir"] is True
    assert created["path"] == "docs/notes"
    assert (tmp_path / "docs" / "notes").is_dir()

    memories = list_workspace_memories(tmp_path)
    assert [m["path"] for m in memories] == ["AGENTS.md"]


def test_blocks_path_traversal_and_git_dir(tmp_path: Path) -> None:
    (tmp_path / ".git").mkdir()
    (tmp_path / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")

    with pytest.raises(OctopError):
        read_workspace_file(tmp_path, path="../outside.txt")

    with pytest.raises(OctopError):
        read_workspace_file(tmp_path, path=".git/HEAD")

    with pytest.raises(OctopError):
        create_workspace_subfolder(tmp_path, parent_path=".", name="../evil")


def test_read_git_branch_from_dir_and_worktree_file(tmp_path: Path) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    assert _read_git_branch(plain) == (False, None)

    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    (repo / ".git" / "HEAD").write_text("ref: refs/heads/feature/fast-switch\n", encoding="utf-8")
    assert _read_git_branch(repo) == (True, "feature/fast-switch")

    gitdir = tmp_path / "gitdir"
    gitdir.mkdir()
    (gitdir / "HEAD").write_text("ref: refs/heads/wt-branch\n", encoding="utf-8")
    wt = tmp_path / "wt"
    wt.mkdir()
    (wt / ".git").write_text(f"gitdir: {gitdir}\n", encoding="utf-8")
    assert _read_git_branch(wt) == (True, "wt-branch")


@pytest.mark.asyncio
async def test_get_workspace_git_diff_matches_response_model(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-b", "main", str(repo)], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@local"], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.name", "T"], check=True)
    (repo / "README.md").write_text("before\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
    subprocess.run(
        ["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True
    )
    (repo / "README.md").write_text("after\n", encoding="utf-8")

    payload = await get_workspace_git_diff_async(repo, path="README.md", staged=False)
    model = WorkspaceGitDiffResponseModel.model_validate(payload)
    assert model.path == "README.md"
    assert model.staged is False
    assert model.binary is False
    assert "+after" in model.diff


def test_workspace_text_save_preserves_utf8_bom_and_detects_external_change(tmp_path: Path) -> None:
    target = tmp_path / "index.html"
    target.write_bytes(b"\xef\xbb\xbf<p>old</p>")
    assert save_workspace_text(
        tmp_path, path=target.name, content="\ufeff<p>new</p>", expected_content="\ufeff<p>old</p>"
    )
    assert target.read_bytes() == b"\xef\xbb\xbf<p>new</p>"
    target.write_bytes(b"<p>new</p>")
    assert not save_workspace_text(
        tmp_path,
        path=target.name,
        content="\ufeff<p>stale</p>",
        expected_content="\ufeff<p>new</p>",
    )
    assert target.read_bytes() == b"<p>new</p>"


def test_workspace_text_save_preserves_different_version_and_missing_file(tmp_path: Path) -> None:
    target = tmp_path / "preview.html"
    target.write_bytes(b"<p>agent update</p>")
    assert not save_workspace_text(
        tmp_path, path=target.name, content="<p>draft</p>", expected_content="<p>old</p>"
    )
    assert target.read_bytes() == b"<p>agent update</p>"
    target.unlink()
    assert not save_workspace_text(tmp_path, path=target.name, content="new", expected_content="")
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("path", [".git/HEAD", ".octop/model.json", "../sibling.html"])
def test_workspace_text_save_denies_protected_path(tmp_path: Path, path: str) -> None:
    with pytest.raises(OctopError):
        save_workspace_text(tmp_path, path=path, content="new", expected_content="")
