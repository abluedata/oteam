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


def test_task_snapshot_requires_owner_and_stops_on_revocation(granted):
    root, copy = granted
    job = copy("old job")
    db, owner, wid = job.db, job.owner, job.grant.workspace_id
    set_delegation(db, owner, wid, False)
    with pytest.raises(OctopError):
        workspace_grant(db, owner + 1, wid, task_only=True)
    grant = workspace_grant(db, owner, wid, task_only=True)
    assert grant.mode == "read" and not authorized_workspaces(db, owner)
    snap = SimpleNamespace(run_id="task", generation=1, requirements_version=1)
    task = AssignmentCopy.for_run(db, owner, grant, snap)
    task.prepare()
    task.before_tool("read_file", "intro.md")
    with pytest.raises(ControlError, match="workspace_readonly"):
        task.before_tool("write_file", "intro.md")
    set_delegation(db, owner, wid, False)
    with pytest.raises(ControlError, match="workspace_revoked"):
        task.before_tool("read_file", "intro.md")
    assert (root / "intro.md").read_bytes().startswith(b"first")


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


async def test_multi_mount_routing_readonly_conflicts_and_revocation(env, tmp_path, monkeypatch):  # noqa: F811
    from octop.infra.agents.middleware.team_file_target import run_assignment_tool
    from octop.infra.organization.personal_routing import TaskOptions
    from octop.infra.workspaces.assignment_copy import AssignmentMounts, bind_assignment
    from octop.infra.workspaces.delegation import WorkspaceBinding, assign_mount_grants

    _, runs, _, users = env
    db, owner = runs.org.db, users["xiaoli"]
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "home"))
    repo_a = tmp_path / "ai-team"
    repo_b = tmp_path / "plugin-ego-lite"
    repo_a.mkdir()
    repo_b.mkdir()
    (repo_a / "api.md").write_text("v1\n", encoding="utf-8")
    (repo_b / "ext.ts").write_text("export const a = 1;\n", encoding="utf-8")
    wid_a = add_local_workspace(db, owner, location=str(repo_a), name="repo", is_admin=True)["id"]
    wid_b = add_local_workspace(db, owner, location=str(repo_b), name="repo", is_admin=True)["id"]
    set_delegation(db, owner, wid_a, True)
    set_delegation(db, owner, wid_b, True)

    opts = TaskOptions(
        workspace_bindings=[
            WorkspaceBinding(workspace_id=wid_a, mode="write"),
            WorkspaceBinding(workspace_id=wid_b, mode="read"),
        ]
    )
    assert len(opts.requested_bindings) == 2
    with pytest.raises(ValueError):
        TaskOptions(workspace_id=wid_a, workspace_bindings=[WorkspaceBinding(workspace_id=wid_b)])
    with pytest.raises(ValueError):
        TaskOptions(
            workspace_bindings=[
                WorkspaceBinding(workspace_id=wid_a),
                WorkspaceBinding(workspace_id=wid_a),
            ]
        )
    with pytest.raises(ValueError):
        TaskOptions(
            workspace_bindings=[
                WorkspaceBinding(workspace_id=wid_a, alias="same"),
                WorkspaceBinding(workspace_id=wid_b, alias="same"),
            ]
        )
    with pytest.raises(ValueError):
        TaskOptions(mode="codex", workspace_bindings=[WorkspaceBinding(workspace_id=wid_a)])

    grants = assign_mount_grants(
        [(workspace_grant(db, owner, b.workspace_id), b) for b in opts.requested_bindings]
    )
    assert [g.alias for g in grants] == ["repo", "repo-2"]
    assert [g.mode for g in grants] == ["write", "read"]

    snap = SimpleNamespace(run_id="multi", generation=1, requirements_version=1)
    mounts = AssignmentMounts.for_run(db, owner, grants, snap)
    async with mounts.scope():
        mounts.prepare()

    with bind_assignment(mounts, "thr_1", "agent_1") as target:
        assert target is not None and target.mounts is mounts
        listed = await run_assignment_tool(target, "ls", {"path": "."})
        assert listed.splitlines() == ["repo/", "repo-2/"]
        assert "repo/api.md" in await run_assignment_tool(target, "ls", {"path": "repo"})
        found = await run_assignment_tool(target, "glob", {"pattern": "*", "path": "."})
        assert "repo/api.md" in found and "repo-2/ext.ts" in found
        assert (
            await run_assignment_tool(target, "read_file", {"file_path": "repo-2/ext.ts"})
        ).startswith("export const a = 1;")
        assert (
            await run_assignment_tool(
                target,
                "edit_file",
                {"file_path": "repo-2/ext.ts", "old_string": "1", "new_string": "2"},
            )
            == "Error: workspace_readonly"
        )
        assert (
            await run_assignment_tool(
                target, "write_file", {"file_path": "root.txt", "content": "nope"}
            )
            == "Error: workspace_forbidden"
        )
        assert (
            await run_assignment_tool(
                target, "write_file", {"file_path": "repo/../repo-2/x.ts", "content": "nope"}
            )
            == "Error: workspace_forbidden"
        )
        res = await run_assignment_tool(
            target,
            "edit_file",
            {"file_path": "repo/api.md", "old_string": "v1", "new_string": "v2"},
        )
        assert not res.startswith("Error:"), res

    assert (repo_a / "api.md").read_text(encoding="utf-8") == "v1\n"
    mounts.merge()
    receipt = mounts.receipt()
    assert not receipt.conflicts
    assert (repo_a / "api.md").read_text(encoding="utf-8") == "v2\n"
    assert (repo_b / "ext.ts").read_text(encoding="utf-8") == "export const a = 1;\n"
    assert len(receipt.mounts) == 2
    assert receipt.mounts[0].merged_count == 1 and receipt.mounts[0].mode == "write"
    assert receipt.mounts[1].merged_count == 0 and receipt.mounts[1].mode == "read"
    mounts.release_merged_copy()
    assert not mounts.copies[0].work.exists()

    # Revoking any mounted workspace blocks further access and merging.
    snap2 = SimpleNamespace(run_id="multi-revoke", generation=1, requirements_version=1)
    mounts2 = AssignmentMounts.for_run(db, owner, grants, snap2)
    mounts2.prepare()
    set_delegation(db, owner, wid_b, False)
    with pytest.raises(ControlError, match="workspace_revoked"):
        mounts2.root()
    with pytest.raises(ControlError, match="workspace_revoked"):
        mounts2.merge()


async def test_propose_dispatch_resolves_statuses_and_flags_parent_dir(env, tmp_path, monkeypatch):  # noqa: F811
    from octop.infra.agents.bot_dispatch import (
        ProposedQuestion,
        ProposedWorkspace,
        build_dispatch_proposal,
    )

    _, runs, _, users = env
    db, owner = runs.org.db, users["xiaoli"]
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "home"))
    parent = tmp_path / "ce"
    child_a = parent / "ai-team"
    child_b = parent / "plugin-ego-lite"
    child_c = parent / "new-repo"
    for d in (child_a, child_b, child_c):
        d.mkdir(parents=True)
    wid_a = add_local_workspace(db, owner, location=str(child_a), name="ai-team", is_admin=True)[
        "id"
    ]
    wid_b = add_local_workspace(
        db, owner, location=str(child_b), name="plugin-ego-lite", is_admin=True
    )["id"]
    set_delegation(db, owner, wid_a, True)

    result = build_dispatch_proposal(
        SimpleNamespace(db=db),
        owner,
        "新增数据库凭据类型",
        "保留网页登录，新增数据库账号密码并支持 VNC 自动填入。",
        [
            ProposedWorkspace(path_or_id=str(child_a), mode="write"),
            ProposedWorkspace(path_or_id=str(child_b)),
            ProposedWorkspace(path_or_id=str(child_c), mode="write"),
            ProposedWorkspace(path_or_id=str(parent), mode="write"),
        ],
        [ProposedQuestion(id="vnc", label="凭据形态", options=["按类型二选一", "允许同时配置"])],
        "single",
    )
    assert result["type"] == "dispatch_proposal"
    by_name = {w["name"]: w for w in result["workspaces"]}
    assert by_name["ai-team"]["status"] == "authorized"
    assert by_name["ai-team"]["workspace_id"] == wid_a
    assert by_name["plugin-ego-lite"]["status"] == "needs_grant"
    assert by_name["plugin-ego-lite"]["workspace_id"] == wid_b
    assert by_name["plugin-ego-lite"]["mode"] == "read"
    assert by_name["plugin-ego-lite"]["task_access"] is True
    assert not by_name["ai-team"].get("task_access")
    assert not by_name["new-repo"].get("task_access")
    assert by_name["new-repo"]["status"] == "unregistered"
    assert by_name["ce"]["warning"] == "parent_directory"
    assert result["questions"][0]["default"] == "按类型二选一"
