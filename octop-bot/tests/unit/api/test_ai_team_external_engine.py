"""Tests for AI Team unified task workspaces and external-agent pipeline execution."""

from __future__ import annotations

import pathlib
import subprocess
import tempfile
from collections.abc import Iterator
from typing import Any

import pytest

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.bot_groups import ai_team
from octop.infra.bot_groups.ai_team_domain import llm, pipeline, task_workspace
from octop.infra.bot_groups.ai_team_domain.code_sources import (
    create_code_source,
    format_task_code_source,
)
from octop.infra.bot_groups.ai_team_domain.external_runner import (
    ExternalStageResult,
    is_stage_tool_allowed,
)
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.settings import SettingsRepo


def _init_git_repo(repo_dir: pathlib.Path) -> None:
    repo_dir.mkdir(parents=True, exist_ok=True)
    (repo_dir / "README.md").write_text("# Demo Repo\n", encoding="utf-8")
    (repo_dir / "app.py").write_text("VALUE = 1\n", encoding="utf-8")
    subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "t@example.com"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Tester"], cwd=repo_dir, check=True, capture_output=True
    )
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo_dir, check=True, capture_output=True)


@pytest.fixture()
def ai_team_db() -> Iterator[tuple[SqlitePool, pathlib.Path, int]]:
    ee.clear_probe_cache()
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        pool = SqlitePool(tmp_path / "team.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users = {u["username"]: u for u in ai_team.list_demo_users(pool)}
            yield pool, tmp_path, int(users["xiaoli"]["id"])
        finally:
            ee.clear_probe_cache()
            pool.close()


@pytest.mark.asyncio
async def test_prepare_document_workspace_and_collect_deliverable(
    ai_team_db: tuple[SqlitePool, pathlib.Path, int],
) -> None:
    pool, tmp_path, uid = ai_team_db
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO bot_groups (group_id, user_id, admin_id, member_ids, reply_mode, name, group_kind, project_id, goal, memory, pipeline_stage, created_at) "
            "VALUES (?, ?, 'ai-planner', '[]', 'admin_first', ?, 'task', 'default', ?, ?, 'planning', 100)",
            ("group_doc_1", uid, "产品策划文档", "产出发布方案", "原始调研笔记内容"),
        )
        group = conn.execute(
            "SELECT * FROM bot_groups WHERE group_id = ?", ("group_doc_1",)
        ).fetchone()

    ws = await task_workspace.prepare_task_workspace(
        pool,
        group,
        goal_text="产出发布方案",
        criteria_text="结构清晰",
        input_doc_name="调研.md",
        input_content="原始调研笔记内容",
        octop_home=tmp_path / "octop_home",
    )
    assert ws.mode == "documents"
    assert (ws.work_dir / "inbound" / "task_brief.md").is_file()
    assert ws.deliverable_path is not None

    # Persisting document workspace metadata must NOT make format_task_code_source treat it as a Git repo.
    with pool.connect() as conn:
        reloaded = conn.execute(
            "SELECT * FROM bot_groups WHERE group_id = ?", ("group_doc_1",)
        ).fetchone()
    assert format_task_code_source(reloaded, is_admin=True) is None

    # External agent writes deliverable directly to deliverables/deliverable.md
    ws.deliverable_path.write_text("# 最终发布方案\n\n- 步骤一\n- 步骤二\n", encoding="utf-8")
    outcome = await task_workspace.collect_workspace_outcome(ws, fallback_text="简短回复")
    assert outcome.mode == "documents"
    assert "# 最终发布方案" in outcome.deliverable_markdown
    assert any(a["path"] == "deliverables/deliverable.md" for a in outcome.artifacts)


@pytest.mark.asyncio
async def test_prepare_local_git_worktree_isolates_user_working_tree(
    ai_team_db: tuple[SqlitePool, pathlib.Path, int],
) -> None:
    pool, tmp_path, uid = ai_team_db
    repo_dir = tmp_path / "my_repo"
    _init_git_repo(repo_dir)
    # Dirty user file in original repo must remain completely untouched
    (repo_dir / "UNCOMMITTED.txt").write_text("do not touch", encoding="utf-8")

    src = create_code_source(
        pool,
        caller_user_id=uid,
        name="My Repo",
        source_type="local_dir",
        location=str(repo_dir),
        is_admin=True,
    )
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO bot_groups (group_id, user_id, admin_id, member_ids, reply_mode, name, group_kind, project_id, goal, memory, code_source_id, pipeline_stage, created_at) "
            "VALUES (?, ?, 'ai-planner', '[]', 'admin_first', ?, 'task', 'default', ?, ?, ?, 'planning', 100)",
            ("group_git_1", uid, "修复 app.py", "把 VALUE 改成 2", "", src["source_id"]),
        )
        group = conn.execute(
            "SELECT * FROM bot_groups WHERE group_id = ?", ("group_git_1",)
        ).fetchone()

    ws = await task_workspace.prepare_task_workspace(
        pool,
        group,
        octop_home=tmp_path / "octop_home",
    )
    assert ws.mode == "git_worktree"
    assert ws.work_dir != repo_dir
    assert ws.branch.startswith("oteam-task/")
    assert not (ws.work_dir / "UNCOMMITTED.txt").exists()

    # Simulate external agent editing inside isolated worktree
    (ws.work_dir / "app.py").write_text("VALUE = 2\n", encoding="utf-8")
    outcome = await task_workspace.collect_workspace_outcome(
        ws, fallback_text="# 完成报告\n已将 VALUE 修改为 2。"
    )
    assert "app.py" in outcome.changed_files
    assert "## 实际改动文件与工作区摘要" in outcome.deliverable_markdown
    # Original user repo remained intact
    assert (repo_dir / "app.py").read_text(encoding="utf-8") == "VALUE = 1\n"
    assert (repo_dir / "UNCOMMITTED.txt").read_text(encoding="utf-8") == "do not touch"


def test_permission_guard_stage_policy(tmp_path: pathlib.Path) -> None:
    cwd = tmp_path / "task_ws"
    cwd.mkdir()
    # Planning & checking are strictly read-only
    assert (
        is_stage_tool_allowed("planning", "read_file", "read", {"path": "app.py"}, cwd)[0] is True
    )
    assert (
        is_stage_tool_allowed("planning", "write_file", "edit", {"path": "app.py"}, cwd)[0] is False
    )
    assert (
        is_stage_tool_allowed("checking", "run_shell", "bash", {"command": "pytest"}, cwd)[0]
        is False
    )

    # Executing allows workspace-scoped edits and safe commands, blocks escape & destructive commands
    assert (
        is_stage_tool_allowed("executing", "write_file", "edit", {"path": "src/a.py"}, cwd)[0]
        is True
    )
    assert (
        is_stage_tool_allowed("executing", "write_file", "edit", {"path": "../../etc/passwd"}, cwd)[
            0
        ]
        is False
    )
    assert (
        is_stage_tool_allowed("executing", "run_shell", "bash", {"command": "rm -rf /"}, cwd)[0]
        is False
    )
    assert (
        is_stage_tool_allowed(
            "executing", "run_shell", "bash", {"command": "git push origin main"}, cwd
        )[0]
        is False
    )


@pytest.mark.asyncio
async def test_pipeline_runs_with_zero_api_key_using_external_engine(
    ai_team_db: tuple[SqlitePool, pathlib.Path, int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pool, tmp_path, uid = ai_team_db
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "octop_home"))
    settings_repo = SettingsRepo(pool)
    ee.set_external_execution_engine(settings_repo, "codex", activated_by=uid)
    ee.set_multi_user_external_agents_allowed(settings_repo, True)

    monkeypatch.setattr(
        ee,
        "quick_external_agent_snapshot",
        lambda runner, locale="zh": {
            "runner": runner,
            "label": "Codex",
            "status": "ready",
            "ready": True,
            "binary_found": True,
        },
    )

    # get_llm_config reports enabled=True even with zero API key
    cfg = llm.get_llm_config(pool, mask_key=True)
    assert cfg["enabled"] is True
    assert cfg["execution_engine"]["kind"] == "external_agent"
    assert cfg["execution_engine"]["runner"] == "codex"

    # Fake external runner records stages and writes deliverable file
    stages_seen: list[str] = []

    async def _fake_stage(**kwargs: Any) -> ExternalStageResult:
        stage = kwargs["stage"]
        cwd = kwargs["cwd"]
        stages_seen.append(stage)
        if stage == "planning":
            return ExternalStageResult(ok=True, text="## 规划大纲\n1. 背景\n2. 方案")
        if stage == "executing":
            deliv = pathlib.Path(cwd) / "deliverables" / "deliverable.md"
            deliv.parent.mkdir(parents=True, exist_ok=True)
            body = "# 项目方案\n\n## 背景\n完整背景说明。\n\n## 方案\n具体落地步骤与验收标准。"
            deliv.write_text(body, encoding="utf-8")
            return ExternalStageResult(ok=True, text=body)
        return ExternalStageResult(
            ok=True,
            text='{"verdict":"passed","fixed_gap":"","attention":"请确认时间节点"}',
        )

    monkeypatch.setattr(pipeline, "run_external_agent_stage", _fake_stage)

    from octop.infra.bot_groups.ai_team_domain.events import acquire_task_lease_in_conn

    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO bot_groups (group_id, user_id, admin_id, member_ids, reply_mode, name, group_kind, project_id, goal, memory, pipeline_stage, created_at) "
            "VALUES (?, ?, 'ai-planner', '[]', 'admin_first', ?, 'task', 'default', ?, ?, 'planning', 100)",
            ("group_ext_run", uid, "外部智能体实战任务", "制定上线方案", "需求摘要"),
        )
        lease = acquire_task_lease_in_conn(conn, pool.dialect, "group_ext_run", "draft")

    await pipeline._run_pipeline(
        pool,
        "group_ext_run",
        lease=lease,
        note="初稿生成",
        caller_user_id=uid,
        runtime=None,
        caller_user=None,
        reviewer_id=None,
    )

    assert stages_seen == ["planning", "executing", "checking"]
    with pool.connect() as conn:
        row = conn.execute(
            "SELECT pipeline_stage, current_version FROM bot_groups WHERE group_id = ?",
            ("group_ext_run",),
        ).fetchone()
        ver = conn.execute(
            "SELECT content_md FROM deliverable_versions WHERE group_id = ? AND version = ?",
            ("group_ext_run", row["current_version"]),
        ).fetchone()
    assert row["pipeline_stage"] == "awaiting_human"
    assert "# 项目方案" in ver["content_md"]
