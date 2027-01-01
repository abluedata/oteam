"""Exercise the SOP pytest gate against actual pytest subprocess outcomes."""

import json
import subprocess
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from octop.infra.bot_groups.ai_team_domain import (
    events,
    sop_checks,
    sop_dispatch,
    sop_runtime,
    sop_store,
)
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.sop_checks import execute_registered_check
from octop.infra.bot_groups.ai_team_domain.task_workspace_sync import workspaces_base_dir
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool


@pytest.mark.parametrize(
    ("additional", "exit_code", "allowed"),
    [
        ("", 0, False),
        ("def test_ok(): assert 2 + 2 == 4", 0, True),
        ("def test_ok(): pass\ndef test_bad(): assert False", 1, False),
    ],
)
def test_pytest_subset_requires_a_real_pass_and_clean_exit(
    tmp_path: Path, additional: str, exit_code: int, allowed: bool
) -> None:
    sample = tmp_path / "test_subset.py"
    sample.write_text(
        "import pytest\n"
        "def test_skipped(): pytest.skip('no fixture')\n"
        "def test_expected_failure(): pytest.xfail('known issue')\n" + additional,
        encoding="utf-8",
    )
    result = execute_registered_check(
        "pytest_subset_gate", {"paths": [sample.name]}, work_dir=tmp_path
    )
    assert result["exit_code"] == exit_code
    assert result["passed"] is allowed
    assert all(item["pass"] for item in result["checks"]) is allowed
    if not additional:
        assert "1 skipped" in result["stdout_excerpt"]
        assert "1 xfailed" in result["stdout_excerpt"]
        assert "至少一个用例通过" in result["summary"]


@pytest.fixture
def task(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SqlitePool]:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    db = SqlitePool(tmp_path / "sop.db")
    try:
        run_migrations(db)
        folder = workspaces_base_dir() / "1" / "task" / "repo"
        folder.mkdir(parents=True)
        (folder / "test_sample.py").write_text("def test_pass(): pass", encoding="utf-8")
        ctx = json.dumps({"task_workspace": {"work_dir": str(folder)}})
        with db.transaction() as conn:
            conn.execute("""INSERT INTO users(id,username,password_hash,role,created_at)
                VALUES (1,'admin','','admin',1)""")
            conn.execute(
                """INSERT INTO bot_groups(group_id,user_id,creator_user_id,approver_user_id,
                   name,admin_id,member_ids,reply_mode,goal,created_at,group_kind,code_context_json)
                   VALUES ('task',1,1,1,'回归测试','ai','[]','admin_first','校验',1,'task',?)""",
                (ctx,),
            )
        template = sop_store.create_sop_template(
            db,
            1,
            name="回归",
            publish=True,
            graph={
                "nodes": [
                    {
                        "id": "gate",
                        "kind": "check",
                        "check_id": "pytest_subset_gate",
                        "check_params": {"paths": ["test_sample.py"]},
                    },
                    {"id": "sign", "kind": "human"},
                ],
                "edges": [{"id": "next", "from": "gate", "to": "sign"}],
            },
        )
        sop_runtime.init_task_sop_run(
            db, caller_user_id=1, group_id="task", sop_id=template["sop_id"]
        )
        yield db
    finally:
        db.close()


@pytest.mark.parametrize("lost_workspace", [True, False])
async def test_rerun_revokes_signoff_before_retry_and_keeps_failed_receipt(
    task: SqlitePool, monkeypatch: pytest.MonkeyPatch, lost_workspace: bool
) -> None:
    original = await sop_dispatch.execute_sop_node(task, 1, "task", "gate")
    assert original["signoff_gate"]["allowed"]
    seen = []
    if lost_workspace:
        with task.transaction() as conn:
            conn.execute("UPDATE bot_groups SET code_context_json=NULL WHERE group_id='task'")
        retried = await sop_dispatch.rerun_sop_from_node(task, 1, "task", "gate")
    else:

        def timeout(argv: list[str], **kwargs: Any) -> None:
            current = sop_store.get_task_sop_run(task, 1, "task")
            assert current is not None
            seen.append(
                (
                    current["node_states"]["gate"]["status"],
                    current["signoff_gate"]["allowed"],
                    events.has_active_task_lease(task, "task"),
                )
            )
            raise subprocess.TimeoutExpired(argv, kwargs["timeout"])

        monkeypatch.setattr(
            sop_checks,
            "subprocess",
            SimpleNamespace(run=timeout, TimeoutExpired=subprocess.TimeoutExpired),
        )
        retried = await sop_dispatch.execute_sop_node(task, 1, "task", "gate")
        assert seen == [("running", False, True)]
    assert retried["status"] == "blocked" and not retried["signoff_gate"]["allowed"]
    assert not events.has_active_task_lease(task, "task")
    assert sop_store.get_task_sop_run(task, 1, "task") == retried
    first, second = retried["receipts_by_node"]["gate"]
    assert first == original["receipts_by_node"]["gate"][0]
    assert not second["passed"] and second["exit_code"] is None and second["attempt"] == 2
    assert ("工作区" if lost_workspace else "超时") in second["summary"]
    with pytest.raises(AiTeamInputError):
        sop_runtime.signoff_task_sop_run(task, 1, "task")
