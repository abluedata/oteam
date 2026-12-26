"""Unit tests for standalone panoramic workspace explorer domain helpers."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from octop.api.routers.workspaces import WorkspaceGitDiffResponseModel
from octop.infra.errors import OctopError
from octop.infra.workspaces import content_search, save_workspace_text
from octop.infra.workspaces.explorer import (
    _read_git_branch,
    create_workspace_subfolder,
    get_workspace_git_diff_async,
    list_workspace_files,
    list_workspace_memories,
    read_workspace_file,
)
from octop.infra.workspaces.file_actions import apply_workspace_action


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


def test_search_combines_paths_and_first_text_hit_in_deep_sources(tmp_path: Path) -> None:
    source = tmp_path / "module/src/main/java/com/example/service/impl/internal"
    source.mkdir(parents=True)
    (source / "Orders.java").write_bytes("标题\r\n  // 采购.Api 接口\r\n采购.API".encode())
    (tmp_path / "采购.api.md").write_text("采购.API", encoding="utf-8")
    (tmp_path / "采购.api.txt").write_text("other", encoding="utf-8")
    (tmp_path / "unrelated.txt").write_text("采购xAPI", encoding="utf-8")

    result = list_workspace_files(tmp_path, query="  采购.api  ")
    assert [entry["name"] for entry in result["entries"]] == [
        "采购.api.md",
        "采购.api.txt",
        "Orders.java",
    ]
    both, path_only, text_only = result["entries"]
    assert both["content_match"]["line"] == 1
    assert "content_match" not in path_only
    assert text_only["content_match"] == {"line": 2, "preview": "// 采购.Api 接口"}
    assert result["truncated"] is False


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_search_keeps_short_lines_intact(tmp_path: Path, newline: str) -> None:
    line = 'const title = "采购订单审批";'
    (tmp_path / "orders.ts").write_bytes(f"// orders{newline}  {line}{newline}".encode())
    (entry,) = list_workspace_files(tmp_path, query="采购")["entries"]
    assert entry["content_match"] == {"line": 2, "preview": line}


def test_search_limits_snippets_and_excludes_binary_large_and_ignored_files(tmp_path: Path) -> None:
    (tmp_path / "data").write_bytes(b"keyword\x00binary")
    (tmp_path / "controls").write_bytes(b"keyword" + b"\x01" * 50)
    (tmp_path / "invalid").write_bytes(b"keyword\xff")
    (tmp_path / "large").write_bytes(b"keyword" + b"x" * (5 * 1024 * 1024))
    for directory in (".git", "node_modules"):
        (tmp_path / directory).mkdir()
        (tmp_path / directory / "test").write_bytes(b"keyword")
    (tmp_path / "other").write_bytes(b"x" * 500 + b"KEYword" + b"x" * 500)
    (entry,) = list_workspace_files(tmp_path, query="keyword")["entries"]
    snippet = entry["content_match"]["preview"]
    assert "KEYword" in snippet and len(snippet) <= 160
    assert list_workspace_files(tmp_path, query="large")["entries"][0]["name"] == "large"


def test_different_queries_share_one_scan_and_never_mutate_cached_entries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "note.md").write_text("first\n第二行", encoding="utf-8")
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "demo").write_bytes(b"second")
    (first,) = list_workspace_files(tmp_path, query="first")["entries"]
    assert first["content_match"]["line"] == 1
    first["path"] = "corrupted"
    with monkeypatch.context() as patch:

        def fail_scan(*args: object, **kwargs: object) -> None:
            pytest.fail("A different query rescanned the workspace")

        patch.setattr(os, "scandir", fail_scan)
        patch.setattr(Path, "iterdir", fail_scan)
        patch.setattr(Path, "open", fail_scan)
        (second,) = list_workspace_files(tmp_path, query="第二")["entries"]
        assert second["path"] == "note.md"
        assert second["content_match"]["line"] == 2
        (path_hit,) = list_workspace_files(tmp_path, query="note")["entries"]
        assert "content_match" not in path_hit
    assert not list_workspace_files(tmp_path, path="docs", query="first")["entries"]


def test_search_refreshes_after_writes_and_tree_changes(tmp_path: Path) -> None:
    (tmp_path / "note").write_bytes(b"before")
    assert list_workspace_files(tmp_path, query="before")["entries"]
    assert save_workspace_text(tmp_path, path="note", expected_content="before", content="after")
    assert not list_workspace_files(tmp_path, query="before")["entries"]
    create_workspace_subfolder(tmp_path, name="notes")
    assert list_workspace_files(tmp_path, query="notes")["entries"]
    apply_workspace_action(tmp_path, action="move", path="note", destination="new")
    (entry,) = list_workspace_files(tmp_path, query="after")["entries"]
    assert entry["name"] == "new"


def test_search_refreshes_external_edits(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    note = tmp_path / "note"
    note.write_bytes(b"before")
    content_search.warm_search(tmp_path)
    assert list_workspace_files(tmp_path, query="before")["entries"]
    note.write_bytes(b"after")
    deadline = time.monotonic() + 1.5
    while not list_workspace_files(tmp_path, query="after")["entries"]:
        assert time.monotonic() < deadline
        time.sleep(0.02)
    note.unlink()
    monkeypatch.setattr(content_search, "monotonic", lambda: time.monotonic() + 60)
    assert not list_workspace_files(tmp_path, query="after")["entries"]


def test_oversized_search_is_complete_and_does_not_rescan_the_prefix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("one", "two", "three"):
        (tmp_path / name).write_bytes(b"needle")
    monkeypatch.setattr(content_search, "_MAX_CACHE_BYTES", 1)
    with patch.object(content_search, "_read_text", wraps=content_search._read_text) as read:
        assert len(list_workspace_files(tmp_path, query="needle")["entries"]) == 3
        assert read.call_count == 3


def test_search_preserves_path_results_when_content_hits_fill_the_limit(tmp_path: Path) -> None:
    for index in range(201):
        (tmp_path / f"file-{index}.txt").write_bytes(b"needle")
    (tmp_path / "needle.txt").write_bytes(b"")
    result = list_workspace_files(tmp_path, query="needle")
    assert result["truncated"] is True
    assert len(result["entries"]) == 200
    assert result["entries"][0]["path"] == "needle.txt"


@pytest.mark.skipif(os.name != "posix", reason="Requires unprivileged symlinks")
def test_search_does_not_read_through_links(tmp_path: Path) -> None:
    root = tmp_path / "project"
    root.mkdir()
    (root / ".git").mkdir()
    (root / ".git/config").write_bytes(b"needle")
    (tmp_path / "private").write_bytes(b"needle")
    (root / "outside").symlink_to(tmp_path / "private")
    (root / "internal").symlink_to(root / ".git", target_is_directory=True)
    (root / "loop").symlink_to(root, target_is_directory=True)
    (root / "visible").write_bytes(b"needle")
    (entry,) = list_workspace_files(root, query="needle")["entries"]
    assert entry["name"] == "visible"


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
