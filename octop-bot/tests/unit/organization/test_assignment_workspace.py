"""An owner grants one folder. Every job works from its own snapshot of that folder."""

from types import SimpleNamespace

import pytest
from tests.unit.organization.test_message_links import env  # noqa: F401

from octop.infra.errors import OctopError
from octop.infra.run_control import ControlError
from octop.infra.workspaces.assignment_copy import AssignmentCopy, combine_text
from octop.infra.workspaces.delegation import (
    authorized_workspaces,
    set_delegation,
    workspace_grant,
)
from octop.infra.workspaces.explorer import add_local_workspace


@pytest.fixture
def granted(env, tmp_path, monkeypatch):  # noqa: F811
    _, runs, _, users = env
    db, owner = runs.org.db, users["xiaoli"]
    home = tmp_path / "private"
    monkeypatch.setenv("OCTOP_HOME", str(home))
    root = tmp_path / "project"
    root.mkdir()
    (root / "intro.md").write_bytes(b"first\nsecond\nthird\n")
    (root / ".secret").write_text("private", encoding="utf-8")
    item = add_local_workspace(db, owner, location=str(root), name="example", is_admin=True)
    wid = item["id"]
    assert not authorized_workspaces(db, owner)
    with pytest.raises(OctopError):
        workspace_grant(db, owner, wid)
    assert set_delegation(db, owner, wid, True)
    grant = workspace_grant(db, owner, wid)
    assert authorized_workspaces(db, owner) == [grant]
    assert set_delegation(db, owner, wid, True)
    assert workspace_grant(db, owner, wid) == grant
    assert not authorized_workspaces(db, owner + 1)
    with pytest.raises(OctopError):
        set_delegation(db, owner + 1, wid, True)
    with pytest.raises(OctopError):
        set_delegation(db, owner, "default", True)

    def copy(rid):
        snap = SimpleNamespace(run_id=rid, generation=1, requirements_version=1)
        job = AssignmentCopy.for_run(db, owner, grant, snap)
        job.prepare()
        return job

    return root, copy


def write(job, rel, content):
    job.before_tool("write_file", rel)
    target = job.work / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)


def test_concurrent_jobs_merge_disjoint_changes_and_preserve_conflicting_files(granted):
    root, copy = granted
    a, b, c = map(copy, "abc")
    assert len({a.work, b.work, c.work}) == 3
    assert not (a.work / ".secret").exists()
    write(a, "intro.md", b"updated\nsecond\nthird\n")
    write(b, "intro.md", b"first\nsecond\nend\n")
    write(c, "intro.md", b"different\nsecond\nthird\n")
    write(a, "notes/item.md", b"A")
    write(b, "notes/item.md", b"B")
    write(b, "notes/other.md", b"other")
    assert (root / "intro.md").read_bytes().startswith(b"first")
    assert not (root / "notes").exists()
    assert "notes/item.md" in a.merge()
    report = b.merge()
    assert "notes/item.md" in report and b.work.parent.name in report
    assert (root / "intro.md").read_bytes() == b"updated\nsecond\nend\n"
    assert (root / "notes/item.md").read_bytes() == b"A"
    assert (root / "notes/other.md").read_bytes() == b"other"
    report = c.merge()
    assert "intro.md" in report and c.work.parent.name in report
    assert (root / "intro.md").read_bytes() == b"updated\nsecond\nend\n"
    assert (c.work / "intro.md").read_bytes().startswith(b"different")
    assert str(root.parent) not in report


def test_revoked_or_replaced_root_cannot_publish_even_after_new_grant(granted):
    root, copy = granted
    job = copy("old job")
    write(job, "intro.md", b"new")
    db, owner, wid = job.db, job.owner, job.grant.workspace_id
    assert not set_delegation(db, owner, wid, False)
    assert not authorized_workspaces(db, owner)
    with pytest.raises(ControlError, match="workspace_revoked"):
        job.before_tool("read_file", "intro.md")
    set_delegation(db, owner, wid, True)
    grant = workspace_grant(db, owner, wid)
    assert grant != job.grant
    with pytest.raises(ControlError, match="workspace_revoked"):
        job.merge()
    assert (root / "intro.md").read_bytes().startswith(b"first")
    root.rename(root.with_name("previous"))
    root.mkdir()
    assert not authorized_workspaces(db, owner)
    with pytest.raises(OctopError):
        workspace_grant(db, owner, wid)
    assert not set_delegation(db, owner, wid, False)


def test_file_scope_and_intervening_edits(granted):
    root, copy = granted
    job = copy("one")
    for name in ["../outside", ".secret", str(root / "intro.md"), ".git/index", "nested/../x"]:
        with pytest.raises(ControlError, match="workspace_forbidden"):
            job.before_tool("write_file", name)
    with pytest.raises(ControlError, match="workspace_forbidden"):
        job.before_tool("execute", "")
    write(job, "intro.md", b"proposal")
    write(job, "intro.md", b"revised proposal")
    (root / "intro.md").write_bytes(b"owner change")
    assert "intro.md" in job.merge()
    assert (root / "intro.md").read_bytes() == b"owner change"


def test_merge_text_identical_edits_insertions_and_conflicts():
    assert combine_text("x", "y", "y") == "y"
    assert combine_text("a\nb\n", "a\nc\nb\n", "a\nd\nb\n") is None
    assert combine_text("a\nb\n", "c\na\nb\n", "a\nb\nd\n") == "c\na\nb\nd\n"
    assert combine_text("a\nb\n", "a\n", "a\nc\n") is None


def test_new_destination_does_not_resolve_a_partially_created_parent(granted, monkeypatch):
    from pathlib import Path

    root, copy = granted
    job = copy("nested")
    resolve = Path.resolve

    def concurrent_parent(path, strict=False):
        if path.name == "new.md" and not path.exists():
            # Windows can return a different spelling while the parent is being created.
            return path.parent
        return resolve(path, strict=strict)

    monkeypatch.setattr(Path, "resolve", concurrent_parent)
    write(job, "nested/new.md", b"checked")
    assert "nested/new.md" in job.merge()
    assert (root / "nested/new.md").read_bytes() == b"checked"
