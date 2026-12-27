"""Document selection, scan budgets and Git order at the end of a task."""

import io
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from octop.infra.bot_groups.ai_team_domain import task_workspace as workspace


@pytest.fixture
def docs(tmp_path: Path) -> workspace.TaskWorkspace:
    target = tmp_path / "deliverables" / "deliverable.md"
    target.parent.mkdir()
    target.write_text("  initial  ", encoding="utf-8")
    return workspace.TaskWorkspace(
        "group",
        1,
        "documents",
        tmp_path,
        tmp_path,
        baseline_files=workspace._snapshot_files(tmp_path),
        deliverable_path=target,
    )


@pytest.mark.asyncio
async def test_collect_only_scans_once_and_syncs_unchanged_disk_text(docs):
    with patch.object(workspace, "_snapshot_files", wraps=workspace._snapshot_files) as scan:
        result = await workspace.collect_workspace_outcome(docs, fallback_text="stage")
    assert result.deliverable_markdown == "initial"
    assert result.changed_files == []
    assert scan.call_count == 1


@pytest.mark.parametrize("fallback", ["", "  ", " 已完成工作区执行。 "])
def test_preferred_disk_draft_needs_no_tree_walk(docs, fallback):
    with patch.object(workspace, "_snapshot_files", wraps=workspace._snapshot_files) as scan:
        assert workspace.read_workspace_deliverable_draft(docs, fallback_text=fallback) == "initial"
    scan.assert_not_called()


def test_substantive_fallback_only_yields_to_changed_documents(docs):
    def read():
        return workspace.read_workspace_deliverable_draft(docs, fallback_text=" stage ")

    assert read() == " stage "
    alternate = docs.deliverable_path.with_name("alternate.md")
    alternate.write_text("  another draft ", encoding="utf-8")
    assert read() == "another draft"
    docs.deliverable_path.write_text("primary", encoding="utf-8")
    assert read() == "primary"
    docs.deliverable_path.write_text(" ", encoding="utf-8")
    assert read() == "another draft"


@pytest.mark.parametrize("source", ["main", "alternate", "sync"])
def test_read_only_the_utf8_byte_budget(docs, source, monkeypatch):
    limit = 512 * 1024
    prefix = b"z" * (limit - 1)
    data = prefix + "你好".encode()
    target = docs.deliverable_path
    if source == "alternate":
        target.unlink()
        target = target.with_name("alternate.md")
        target.touch()
    target.write_bytes(data)
    consumed = []

    class TrackingReader(io.BufferedReader):
        def __exit__(self, *args):
            consumed.append(self.tell())
            super().__exit__(*args)

    real_open = Path.open

    def open_file(path, *args, **kwargs):
        if path == target:
            return TrackingReader(io.FileIO(path, mode="rb"))
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", open_file)
    if source == "sync":
        text = workspace.sync_workspace_deliverable_draft(
            docs, stage_text="stage", engine_kind="external", before_stat=None
        )
    else:
        text = workspace.read_workspace_deliverable_draft(docs)
    assert text == prefix.decode() + "�"
    assert consumed == [limit]


@pytest.mark.asyncio
async def test_git_status_and_snapshot_keep_first_order_counts_and_limits(tmp_path, monkeypatch):
    root = tmp_path / "repo"
    (root / ".git").mkdir(parents=True)
    ws = workspace.TaskWorkspace("group", 1, "git_checkout", tmp_path, root)
    for i in range(110):
        (root / f"{i:03d}.md").write_bytes(b"one")
    (root / "inbound").mkdir()
    (root / "inbound" / "brief").touch()
    (root / "dist").mkdir()
    (root / "dist" / "ignored").touch()
    monkeypatch.setattr(workspace, "resolve_git_binary", lambda _: object())
    monkeypatch.setattr(workspace, "_git_head_sha", AsyncMock(return_value="new"))
    monkeypatch.setattr(
        workspace,
        "_run_git_cmd",
        AsyncMock(side_effect=[(0, " M 109.md\n?? extra.md\n M 109.md\n", ""), (0, "diff", "")]),
    )
    result = await workspace.collect_workspace_outcome(ws, fallback_text="done")
    assert result.changed_files == ["109.md", "extra.md", *(f"{i:03d}.md" for i in range(98))]
    assert result.artifacts == [{"path": f"{i:03d}.md", "size": 3} for i in range(50)]
    assert "其余 72 个文件" in result.deliverable_markdown
    assert result.diff_stat == "diff"


def test_small_draft_does_not_request_a_large_buffer(docs, monkeypatch):
    target = docs.deliverable_path
    target.write_bytes(b"a" * 4096)
    requests = []

    class Reader(io.BufferedReader):
        def read(self, size=-1):
            requests.append(size)
            return super().read(size)

    monkeypatch.setattr(Path, "open", lambda path, *args, **kwargs: Reader(io.FileIO(path, "rb")))
    assert workspace.read_workspace_deliverable_draft(docs) == "a" * 4096
    assert requests and all(0 < size <= 8192 for size in requests)


@pytest.mark.asyncio
async def test_git_commit_fallback_keeps_order_and_merges_snapshot(tmp_path, monkeypatch):
    root = tmp_path / "repo"
    (root / ".git").mkdir(parents=True)
    ws = workspace.TaskWorkspace("group", 1, "git_checkout", tmp_path, root, baseline_commit="base")
    (root / "a.md").touch()
    (root / "added.md").touch()
    monkeypatch.setattr(workspace, "resolve_git_binary", lambda _: object())
    monkeypatch.setattr(workspace, "_git_head_sha", AsyncMock(return_value="new"))
    monkeypatch.setattr(
        workspace,
        "_run_git_cmd",
        AsyncMock(
            side_effect=[
                (0, "", ""),
                (0, "", ""),
                (0, "z.md\na.md\n", ""),
                (0, "commit stat", ""),
            ]
        ),
    )
    result = await workspace.collect_workspace_outcome(ws, fallback_text="done")
    assert result.changed_files == ["z.md", "a.md", "added.md"]
    assert result.diff_stat == "commit stat"
    assert [item["path"] for item in result.artifacts] == ["a.md", "added.md"]
