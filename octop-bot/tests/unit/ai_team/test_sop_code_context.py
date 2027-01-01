"""A check receipt can authorize signoff only for the task code binding it inspected."""

import asyncio
import json
import threading
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from octop.infra.bot_groups.ai_team_domain import (
    code_sources,
    drain_background_tasks,
    pipeline,
    sop_dispatch,
    sop_runtime,
)
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.sop_store import create_sop_template, get_task_sop_run
from octop.infra.bot_groups.ai_team_domain.task_workspace_sync import (
    persist_workspace_meta,
    workspaces_base_dir,
)
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import OctopError


@pytest.fixture
def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SqlitePool]:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    pool = SqlitePool(tmp_path / "binding.db")
    try:
        run_migrations(pool)
        with pool.transaction() as conn:
            conn.execute("""INSERT INTO users(id,username,password_hash,role,created_at)
                            VALUES (1,'owner','','admin',1)""")
            conn.execute("""INSERT INTO bot_groups(group_id,user_id,creator_user_id,approver_user_id,
                            name,admin_id,member_ids,reply_mode,goal,created_at,group_kind)
                            VALUES ('task',1,1,1,'回归','ai','[]','admin_first','校验',1,'task')""")
        yield pool
    finally:
        pool.close()


def _source(db: SqlitePool, name: str) -> str:
    source = code_sources.create_code_source(
        db, 1, location=f"https://example.com/org/{name}.git", default_branch="main"
    )
    return str(source["source_id"])


async def _bind(
    db: SqlitePool, source: str | None, branch: str = "", subdir: str = ""
) -> dict[str, Any]:
    return await pipeline.bind_task_code_source_async(
        db,
        caller_user_id=1,
        group_id="task",
        code_source_id=source,
        code_branch=branch,
        code_subdirectory=subdir,
    )


def _start(db: SqlitePool, *, pytest_gate: bool = False, parallel: bool = False) -> None:
    gate = (
        {"check_id": "pytest_subset_gate", "check_params": {"paths": ["test_sample.py"]}}
        if pytest_gate
        else {"check_id": "python_script_gate", "check_params": {"required_keywords": ["修复"]}}
    )
    template = create_sop_template(
        db,
        1,
        name="检查和预览",
        publish=True,
        graph={
            "nodes": [
                {"id": "gate", "kind": "check", **gate},
                {"id": "preview", "kind": "preview"},
                {"id": "sign", "kind": "human"},
            ],
            "edges": [
                {"id": "next", "from": "gate", "to": "sign" if parallel else "preview"},
                {"id": "end", "from": "preview", "to": "sign"},
            ],
        },
    )
    sop_runtime.init_task_sop_run(db, caller_user_id=1, group_id="task", sop_id=template["sop_id"])


async def _checked(db: SqlitePool) -> dict[str, Any]:
    await sop_dispatch.execute_sop_node(db, 1, "task", "gate", payload={"content": "修复完成"})
    run = await sop_dispatch.execute_sop_node(db, 1, "task", "preview")
    assert run["signoff_gate"]["allowed"]
    return run


def _assert_revoked(db: SqlitePool, old: dict[str, Any], new: dict[str, Any]) -> None:
    assert old["deliverable_version"] == new["deliverable_version"] == 1
    assert new["run_rev"] == old["run_rev"] + 1
    assert new["transitions"][-1]["action"] == "code_context_updated"
    assert new["receipts_by_node"] == old["receipts_by_node"]
    assert new["artifacts"] == old["artifacts"]
    assert new["status"] == "blocked" and new["active_node_id"] == "gate"
    assert new["node_states"]["gate"]["status"] == "waiting"
    assert new["node_states"]["preview"]["status"] == "todo"
    assert not new["signoff_gate"]["allowed"]
    with pytest.raises(OctopError) as conflict:
        sop_runtime.signoff_task_sop_run(db, 1, "task", expected_run_rev=old["run_rev"])
    assert conflict.value.status == 409
    with pytest.raises(AiTeamInputError):
        sop_runtime.signoff_task_sop_run(db, 1, "task")


async def test_project_switch_revokes_pytest_and_preview_until_both_run_again(
    db: SqlitePool,
) -> None:
    def workspace(name: str) -> None:
        folder = workspaces_base_dir() / "1" / "task" / name
        folder.mkdir(parents=True)
        (folder / "test_sample.py").write_text("def test_ok(): pass", encoding="utf-8")
        persist_workspace_meta(db, "task", {"work_dir": str(folder)})

    source = _source(db, "a")
    await _bind(db, source)
    workspace("a")
    _start(db, pytest_gate=True)
    old = await _checked(db)
    assert (await _bind(db, source, "main"))["sop_run"] == old
    target = _source(db, "b")
    new = (await _bind(db, target))["sop_run"]
    _assert_revoked(db, old, new)
    missing = await sop_dispatch.execute_sop_node(db, 1, "task", "gate")
    assert missing["node_states"]["gate"]["status"] == "failed"
    assert "工作区" in missing["node_states"]["gate"]["summary"]
    workspace("b")
    passed = await sop_dispatch.rerun_sop_from_node(db, 1, "task", "gate")
    assert passed["node_states"]["gate"]["status"] == "done"
    assert not passed["signoff_gate"]["allowed"]
    ready = await sop_dispatch.execute_sop_node(db, 1, "task", "preview")
    assert ready["signoff_gate"]["allowed"]
    assert ready["node_states"]["preview"]["attempt"] == 2
    signed = sop_runtime.signoff_task_sop_run(db, 1, "task")
    assert signed["status"] == "signed_off"
    code_sources.delete_code_source(db, 1, target)
    assert get_task_sop_run(db, 1, "task") == signed


@pytest.mark.parametrize("change", ["bind", "unbind", "branch", "subdir", "delete", "location"])
async def test_binding_changes_revoke_old_evidence(db: SqlitePool, change: str) -> None:
    source = _source(db, "a")
    if change != "bind":
        await _bind(db, source)
    _start(db)
    old = await _checked(db)
    if change == "delete":
        code_sources.delete_code_source(db, 1, source)
        new = get_task_sop_run(db, 1, "task")
        assert new
    else:
        if change == "location":
            code_sources.update_code_source(db, 1, source, location="https://example.com/new.git")
        new = (
            await _bind(
                db,
                None if change == "unbind" else source,
                "develop" if change == "branch" else "",
                "src" if change == "subdir" else "",
            )
        )["sop_run"]
    _assert_revoked(db, old, new)


async def test_first_check_cannot_commit_after_switching_away_and_back(db: SqlitePool) -> None:
    source = _source(db, "a")
    await _bind(db, source)
    _start(db)
    pending = sop_runtime.SopExecution(db, 1, "task", None)
    await pending.perform(pending.flow, "gate", {"content": "修复完成"}, "")
    await _bind(db, None)
    current = (await _bind(db, source))["sop_run"]
    with pytest.raises(OctopError) as conflict:
        pending.save()
    assert conflict.value.status == 409
    assert get_task_sop_run(db, 1, "task") == current


def test_rebinding_during_snapshot_load_cannot_pair_old_workspace_with_new_revision(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = _source(db, "a")
    asyncio.run(_bind(db, source))
    _start(db)
    load = sop_runtime.require_sop_task

    def load_then_rebind(*args: Any) -> dict[str, Any]:
        task = load(*args)
        with closing(SqlitePool(db.path)) as other:
            code_sources.update_code_source(other, 1, source, location="https://example.com/b.git")
            asyncio.run(_bind(other, source))
        return task

    with monkeypatch.context() as patch:
        patch.setattr(sop_runtime, "require_sop_task", load_then_rebind)
        pending = sop_runtime.SopExecution(db, 1, "task", None)
    asyncio.run(pending.perform(pending.flow, "gate", {"content": "修复完成"}, ""))
    with pytest.raises(OctopError) as conflict:
        pending.save()
    assert conflict.value.status == 409
    current = get_task_sop_run(db, 1, "task")
    assert current and not current["receipts_by_node"]["gate"]


async def test_source_deletion_preserves_archived_task_snapshot(db: SqlitePool) -> None:
    source = _source(db, "a")
    await _bind(db, source)
    _start(db)
    old = await _checked(db)
    pipeline.archive_task(db, caller_user_id=1, group_id="task")
    code_sources.delete_code_source(db, 1, source)
    assert get_task_sop_run(db, 1, "task") == old
    with db.connect() as conn:
        row = conn.execute("SELECT code_source_id, archived_at FROM bot_groups").fetchone()
    assert row["code_source_id"] == source and row["archived_at"] is not None


async def test_restarting_one_invalidated_check_dispatches_the_other_branch(db: SqlitePool) -> None:
    _start(db, parallel=True)
    await _checked(db)
    source = _source(db, "a")
    blocked = (await _bind(db, source))["sop_run"]
    assert blocked["status"] == "blocked" and blocked["active_node_id"] == "gate"
    assert {blocked["node_states"][key]["status"] for key in ("gate", "preview")} == {"waiting"}
    changed_again = (await _bind(db, source, "develop"))["sop_run"]
    assert changed_again["status"] == "blocked" and changed_again["active_node_id"] == "gate"
    restarted = await sop_dispatch.execute_sop_node(db, 1, "task", "gate")
    assert not restarted["signoff_gate"]["allowed"]
    await sop_dispatch.dispatch_sop_async(db, 1, restarted, runtime=None, caller_user=None)
    await drain_background_tasks()
    ready = get_task_sop_run(db, 1, "task")
    assert ready and ready["signoff_gate"]["allowed"]
    assert ready["node_states"]["preview"]["attempt"] == 2


async def test_explicit_unbind_clears_orphan_workspace_and_revokes_nested_override(
    db: SqlitePool,
) -> None:
    persist_workspace_meta(db, "task", {"work_dir": str(workspaces_base_dir() / "1" / "task")})
    child = create_sop_template(
        db,
        1,
        name="子检查",
        publish=True,
        graph={
            "nodes": [
                {
                    "id": "test",
                    "kind": "check",
                    "check_id": "python_script_gate",
                    "check_params": {"required_keywords": ["回归"]},
                }
            ]
        },
    )
    template = create_sop_template(
        db,
        1,
        name="流程",
        publish=True,
        graph={"nodes": [{"id": "sub", "kind": "sub", "sub_sop_id": child["sop_id"]}]},
    )
    sop_runtime.init_task_sop_run(db, caller_user_id=1, group_id="task", sop_id=template["sop_id"])
    failed = await sop_dispatch.execute_sop_node(db, 1, "task", "sub", payload={"content": "提交"})
    cleared = sop_runtime.override_sop_node(
        db,
        1,
        "task",
        "sub",
        reason="本次已人工复核",
        expected_receipt_id=failed["node_states"]["sub"]["last_receipt_id"],
        expected_deliverable_version=failed["deliverable_version"],
        expected_run_rev=failed["run_rev"],
    )
    assert cleared["signoff_gate"]["allowed"]
    run = (await _bind(db, None))["sop_run"]
    assert run["node_states"]["sub"]["status"] == "waiting"
    assert "override_reason" not in run["node_states"]["sub"]
    assert run["receipts_by_node"] == cleared["receipts_by_node"]
    assert not run["signoff_gate"]["allowed"]
    with db.connect() as conn:
        assert conn.execute("SELECT code_context_json FROM bot_groups").fetchone()[0] is None


async def test_slow_snapshot_cannot_restore_old_branch_workspace(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = _source(db, "a")
    await _bind(db, source)
    _start(db)
    persist_workspace_meta(db, "task", {"work_dir": str(workspaces_base_dir() / "1" / "task")})
    started, resume = threading.Event(), threading.Event()

    def wait_for_switch(_git: str | None) -> None:
        started.set()
        assert resume.wait(10)

    monkeypatch.setattr(code_sources, "resolve_git_binary", wait_for_switch)
    refresh = asyncio.create_task(code_sources.refresh_task_code_snapshot_async(db, "task"))
    try:
        assert await asyncio.to_thread(started.wait, 10)
        await _bind(db, source, "develop")
    finally:
        resume.set()
        await refresh
    with db.connect() as conn:
        ctx = json.loads(conn.execute("SELECT code_context_json FROM bot_groups").fetchone()[0])
    assert ctx["branch"] == "develop"
    assert "task_workspace" not in ctx
