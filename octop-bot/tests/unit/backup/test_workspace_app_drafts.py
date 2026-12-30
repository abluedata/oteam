"""Keep editable app sources portable without copying unrelated workspace contents."""

import json
import os
import tarfile
from pathlib import Path

import pytest

from octop.config import DatabaseConfig
from octop.infra.backup.store import backup_file_info, peek_backup_contents
from octop.infra.backup.system_archive import create_system_backup, restore_system_backup
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.user_policies import UserPolicyRepo
from octop.infra.db.repos.workspace_apps import WorkspaceAppRepo
from octop.infra.users.resource_policy import POLICY_WORKSPACE_ROOT_DIR
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.app_directory import app_workspace_dir

APP = "app_" + "a" * 26
ENTRY = f"apps/{APP}/index.html"
ARCHIVED = f"app-drafts/1/{APP}/index.html"
DRAFT = "<h1>未提交的合同看板</h1>\r\n"


@pytest.fixture
def home(tmp_path: Path):
    paths = PathLayout(tmp_path / "original")
    paths.root.mkdir()
    db = SqlitePool(paths.db)
    run_migrations(db)
    with db.transaction() as c:
        c.execute(
            "INSERT INTO users(username, password_hash, role, created_at) VALUES (?,?,?,?)",
            ("maker", "test", "admin", 1),
        )
    WorkspaceAppRepo(db).create(
        app_id=APP, owner_id=1, title="看板", brief="", audience="internal", template="blank"
    )
    try:
        yield paths, db
    finally:
        db.close()


def save(home, *, include=True):
    paths, db = home
    archive = paths.root / "backup.tar.gz"
    create_system_backup(
        paths=paths,
        pool=db,
        db_config=DatabaseConfig(),
        agent_rows=[],
        dest=archive,
        include_workspaces=include,
    )
    with tarfile.open(archive, "r:gz") as tf:
        assert tf.getnames()[0] == "manifest.json"
        manifest = json.load(tf.extractfile("manifest.json"))
        members = [m for m in tf.getnames() if m.startswith("app-drafts/")]
    return archive, manifest, members


def restore(archive, target):
    paths = PathLayout(target)
    paths.root.mkdir(exist_ok=True)
    db = SqlitePool(paths.db)
    run_migrations(db)
    try:
        return restore_system_backup(
            archive, paths=paths, pool=db, db_config=DatabaseConfig(), restore_config=False
        )
    finally:
        db.close()


def write_draft(home: Path, *, root=None):
    draft = app_workspace_dir(1, home, root) / ENTRY
    draft.parent.mkdir(parents=True)
    draft.write_bytes(DRAFT.encode())
    return draft


def test_restore_unsubmitted_draft_without_exposing_other_workspace_files(home, tmp_path):
    draft = write_draft(home[0].root)
    (draft.parent / "private.txt").write_text("other file")
    (draft.parent.parent / "unregistered.html").write_text("not an app")
    archive, manifest, files = save(home)
    assert files == [ARCHIVED]
    assert manifest["app_drafts"] == 1
    assert backup_file_info(archive).to_dict()["app_drafts"] == 1
    assert peek_backup_contents(archive).includes_workspaces
    target = tmp_path / "new-site"
    result = restore(archive, target)
    assert result["app_drafts"] == 1 and not result["app_drafts_skipped"]
    new = app_workspace_dir(1, target, None) / ENTRY
    assert new.read_bytes() == DRAFT.encode()
    assert list(new.parent.iterdir()) == [new]


def test_omit_workspaces_also_omits_drafts(home, tmp_path):
    write_draft(home[0].root)
    archive, _, files = save(home, include=False)
    assert not files and not peek_backup_contents(archive).includes_workspaces
    target = tmp_path / "no-files"
    restore(archive, target)
    assert not (app_workspace_dir(1, target, None) / ENTRY).exists()


def test_preserve_existing_draft_and_report_a_conflict(home, tmp_path):
    write_draft(home[0].root)
    archive, _, _ = save(home)
    target = tmp_path / "installed"
    draft = write_draft(target)
    draft.write_text("newer local edits")
    result = restore(archive, target)
    assert result["app_drafts"] == 0 and result["app_drafts_skipped"] == 1
    assert draft.read_text() == "newer local edits"


@pytest.mark.skipif(os.name != "posix", reason="POSIX link semantics")
@pytest.mark.parametrize("kind", ["hard", "symbolic"])
def test_exclude_linked_sources(home, tmp_path, kind):
    original = tmp_path / "private.html"
    original.write_text("not for export")
    draft = app_workspace_dir(1, home[0].root, None) / ENTRY
    draft.parent.mkdir(parents=True)
    if kind == "hard":
        draft.hardlink_to(original)
    else:
        draft.symlink_to(original)
    archive, manifest, files = save(home)
    assert not files and manifest["app_drafts_skipped"] == 1
    assert backup_file_info(archive).to_dict()["app_drafts_skipped"] == 1


def test_archive_includes_custom_drafts_without_using_imported_host_paths(
    home, tmp_path, monkeypatch
):
    monkeypatch.setattr("octop.infra.users.resource_policy.running_in_container", lambda: False)
    custom = tmp_path / "custom"
    UserPolicyRepo(home[1]).set(1, POLICY_WORKSPACE_ROOT_DIR, str(custom))
    draft = write_draft(home[0].root, root=str(custom))
    archive, _, files = save(home)
    assert files == [ARCHIVED]
    moved = tmp_path / "original-custom"
    custom.rename(moved)
    result = restore(archive, tmp_path / "new-site")
    assert result["app_drafts_skipped"] == 1
    assert not draft.exists() and not custom.exists()
