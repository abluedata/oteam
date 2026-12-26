"""Tests for AI Team unified task workspaces and external-agent pipeline execution."""

from __future__ import annotations

import pathlib
import subprocess
import tempfile
from collections.abc import Iterator
from typing import Any

import pytest

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.bot_groups import ai_team_domain as ai_team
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
    # Planning & checking allow read-only file reads and strictly read-only workspace inspection commands
    assert (
        is_stage_tool_allowed("planning", "read_file", "read", {"path": "app.py"}, cwd)[0] is True
    )
    assert (
        is_stage_tool_allowed("planning", "read_file", "read", {"path": "../../etc/passwd"}, cwd)[0]
        is False
    )
    assert (
        is_stage_tool_allowed(
            "planning",
            "run_command",
            "execute",
            {"CommandLine": "ls -la && find . -maxdepth 3"},
            cwd,
        )[0]
        is True
    )
    assert (
        is_stage_tool_allowed(
            "planning",
            "run_shell",
            "bash",
            {"command": "rg Controller src 2>/dev/null | head -n 30"},
            cwd,
        )[0]
        is True
    )
    assert (
        is_stage_tool_allowed(
            "checking",
            "run_shell",
            "bash",
            {"command": "git status --short && git log -n 5 --oneline"},
            cwd,
        )[0]
        is True
    )
    assert (
        is_stage_tool_allowed("planning", "write_file", "edit", {"path": "app.py"}, cwd)[0] is False
    )
    assert (
        is_stage_tool_allowed("checking", "run_shell", "bash", {"command": "pytest"}, cwd)[0]
        is False
    )
    # Reject mutating flags, redirections, command substitution, and workspace escape in read-only shell
    for blocked_cmd in (
        "echo hi > leak.txt",
        "find . -delete",
        "find . -exec rm {} +",
        "sed -i 's/a/b/' app.py",
        "ls /etc",
        "cat ../../etc/passwd",
        "echo $(whoami)",
        "git commit -m nope",
        "git branch hack",
        "git diff --output=out.patch",
    ):
        assert (
            is_stage_tool_allowed("planning", "run_shell", "bash", {"command": blocked_cmd}, cwd)[0]
            is False
        ), f"Expected readonly stage to block: {blocked_cmd}"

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


@pytest.mark.asyncio
async def test_readonly_stage_selects_reject_option_and_recovers_empty_turn(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    import acp
    from acp.schema import AgentMessageChunk, TextContentBlock
    from octop_harness.acp.models import ACPRunnerConfig

    from octop.infra.bot_groups.ai_team_domain import external_runner as er

    client = er._TeamStageAcpClient(
        stage="planning",
        workspace=tmp_path,
        on_delta=None,
        on_event=None,
    )
    resp = await client.request_permission(
        "sess-1",
        SimpleNamespace(title="powershell", kind="execute", raw_input={"command": "rm -rf build"}),
        [
            {"optionId": "allow", "kind": "allow_once", "name": "Allow"},
            {"optionId": "deny", "kind": "reject_once", "name": "Deny"},
        ],
    )
    assert getattr(resp.outcome, "outcome", None) == "selected"
    assert getattr(resp.outcome, "option_id", None) == "deny"
    assert client.denied_reasons == ["readonly_stage"]

    prompts_seen: list[str] = []

    class _FakeConn:
        async def initialize(self, *, client_capabilities: Any, **_kwargs: Any) -> Any:
            assert not client_capabilities.terminal
            assert not client_capabilities.fs.write_text_file
            return SimpleNamespace(protocol_version=acp.PROTOCOL_VERSION)

        async def new_session(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(session_id="sess-rec")

        async def set_session_mode(self, **_kwargs: Any) -> None:
            return None

        async def prompt(self, *, session_id: str, prompt: list[Any]) -> None:
            _ = session_id
            text = str(getattr(prompt[0], "text", ""))
            prompts_seen.append(text)
            if len(prompts_seen) == 1:
                await current_client.request_permission(
                    "sess-rec",
                    SimpleNamespace(
                        title="run_shell", kind="execute", raw_input={"command": "pytest -q"}
                    ),
                    [{"optionId": "deny", "kind": "reject_once", "name": "Deny"}],
                )
                return
            await current_client.session_update(
                "sess-rec",
                AgentMessageChunk(
                    session_update="agent_message_chunk",
                    content=TextContentBlock(type="text", text="## 规划大纲\n直接输出方案。"),
                ),
            )

    current_client: Any = None

    @asynccontextmanager
    async def _fake_spawn(spawn_client: Any, *_args: Any, **_kwargs: Any):
        nonlocal current_client
        current_client = spawn_client
        yield _FakeConn(), SimpleNamespace(pid=1, returncode=0)

    monkeypatch.setattr(acp, "spawn_agent_process", _fake_spawn)
    monkeypatch.setattr(
        er,
        "external_runner_config_for",
        lambda _runner: ACPRunnerConfig(enabled=True, command="agy", args=["acp"], env={}),
    )

    res = await er.run_external_agent_stage(
        runner="antigravity",
        stage="planning",
        cwd=tmp_path,
        prompt="请制定审查规划",
    )
    assert res.ok is True
    assert "规划大纲" in (res.text or "")
    assert len(prompts_seen) == 2
    assert "只读规划/检查阶段" in prompts_seen[0]


@pytest.mark.asyncio
async def test_acp_client_emits_thinking_tool_detail_and_planning_stage_delta(
    tmp_path: pathlib.Path,
) -> None:
    from acp.schema import (
        AgentMessageChunk,
        AgentThoughtChunk,
        TextContentBlock,
        ToolCallProgress,
        ToolCallStart,
    )

    from octop.infra.bot_groups.ai_team_domain import external_runner as er

    events: list[tuple[str, dict[str, Any]]] = []
    client = er._TeamStageAcpClient(
        stage="planning",
        workspace=tmp_path,
        on_delta=None,
        on_event=lambda name, payload: events.append((name, payload)),
    )

    await client.session_update(
        "s1",
        AgentThoughtChunk(
            session_update="agent_thought_chunk",
            content=TextContentBlock(type="text", text="正在检查后端 pom.xml 与控制器目录"),
        ),
    )
    await client.session_update(
        "s1",
        ToolCallStart(
            session_update="tool_call",
            tool_call_id="call-1",
            title="read_file",
            kind="read",
            status="in_progress",
            raw_input={"Path": "/repo/service/pom.xml"},
        ),
    )
    await client.session_update(
        "s1",
        ToolCallProgress(
            session_update="tool_call_update",
            tool_call_id="call-1",
            title="read_file",
            status="completed",
            raw_input={"Path": "/repo/service/pom.xml"},
        ),
    )
    await client.session_update(
        "s1",
        AgentMessageChunk(
            session_update="agent_message_chunk",
            content=TextContentBlock(type="text", text="## 规划大纲\n1. 后端模块"),
        ),
    )

    names = [n for n, _ in events]
    assert names == ["thinking_progress", "tool_progress", "tool_finished", "stage_delta"]
    assert "pom.xml" in events[0][1]["text"]
    assert "service/pom.xml" in events[1][1]["title"]
    assert events[2][1]["status"] == "completed"
    assert "规划大纲" in events[3][1]["delta"]


@pytest.mark.asyncio
async def test_external_engine_managed_expert_builds_runtime_ctx_without_api_providers(
    tmp_path: pathlib.Path,
) -> None:
    """Regression: external-agent chat must not fail pick_default_model_ref when 0 API providers are enabled."""
    from dataclasses import replace

    from octop_harness import ChatRequest, HarnessAgent
    from octop_harness.llm.factory import ChatModelFactory
    from octop_harness.slash.runtime import build_runtime_ctx

    from octop.config import OctopConfig
    from octop.infra.agents.manager import AgentManager
    from octop.infra.db.services import RepoBundle
    from octop.infra.utils.paths import PathLayout

    home = tmp_path / "octop_home"
    home.mkdir(parents=True, exist_ok=True)
    paths = PathLayout(home)
    pool = SqlitePool(paths.db)
    try:
        run_migrations(pool)
        repos = RepoBundle.from_pool(pool)
        uid = repos.user_repo.create(username="xiaoli", password_hash="x", role="admin")
        ee.set_external_execution_engine(
            repos.settings_repo,
            "antigravity",
            activated_by=uid,
        )
        repos.agent_repo.create(
            agent_id="chief_test",
            user_id=uid,
            name="Chief",
            description="Coordinator",
            persona_mbti="INTJ",
            default_model=None,
            system_prompt="You are Chief.",
            config_json=None,
            icon=None,
            template_name=None,
        )
        mgr = AgentManager(paths=paths, config=OctopConfig(), repos=repos)
        row = repos.agent_repo.get("chief_test")
        assert row is not None
        hcfg = mgr._build_harness_config(row)
        assert hcfg.managed_runner == "antigravity"
        assert hcfg.pick_default_model_ref() == "acp/antigravity"
        # dataclasses.replace is called by HarnessAgentManager._register_agent / _rebuild_agent
        rebuilt_cfg = replace(hcfg)
        assert rebuilt_cfg.pick_default_model_ref() == "acp/antigravity"

        empty_shared_factory = ChatModelFactory([])
        agent = HarnessAgent(rebuilt_cfg, model_factory=empty_shared_factory, agent_id="chief_test")
        try:
            ctx = build_runtime_ctx(
                agent, ChatRequest.coerce({"messages": "你好", "thread_id": "t1"})
            )
            assert ctx.default_model == "acp/antigravity"
        finally:
            await agent.aclose()
    finally:
        pool.close()


@pytest.mark.asyncio
async def test_external_runner_rejects_error_text_reply_and_marks_task_error(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Regression: external CLI error text like '⚠ failed to construct executor...' must fail the task, not become a deliverable."""
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    import acp
    from acp.schema import AgentMessageChunk, TextContentBlock
    from octop_harness.acp.models import ACPRunnerConfig

    from octop.infra.bot_groups.ai_team_domain import external_runner as er
    from octop.infra.bot_groups.ai_team_domain import pipeline
    from octop.infra.bot_groups.ai_team_domain.events import acquire_task_lease_in_conn
    from octop.infra.db.repos.users import UserRepo

    raw_err = (
        "⚠ failed to construct executor: plan model not specified; you must specify a valid model"
    )
    deltas_seen: list[str] = []
    current_client: Any = None

    class _FakeErrConn:
        async def initialize(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(protocol_version=acp.PROTOCOL_VERSION)

        async def new_session(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(session_id="sess-err")

        async def set_session_mode(self, **_kwargs: Any) -> None:
            return None

        async def prompt(self, **_kwargs: Any) -> None:
            await current_client.session_update(
                "sess-err",
                AgentMessageChunk(
                    session_update="agent_message_chunk",
                    content=TextContentBlock(type="text", text=raw_err),
                ),
            )

    @asynccontextmanager
    async def _fake_spawn(spawn_client: Any, *_args: Any, **_kwargs: Any):
        nonlocal current_client
        current_client = spawn_client
        yield _FakeErrConn(), SimpleNamespace(pid=1, returncode=0)

    monkeypatch.setattr(acp, "spawn_agent_process", _fake_spawn)
    monkeypatch.setattr(
        er,
        "external_runner_config_for",
        lambda _runner: ACPRunnerConfig(enabled=True, command="agy", args=["acp"], env={}),
    )

    stage_res = await er.run_external_agent_stage(
        runner="antigravity",
        stage="executing",
        cwd=tmp_path,
        prompt="检查项目是否有 computer use 能力",
        on_delta=deltas_seen.append,
    )
    assert stage_res.ok is False
    assert stage_res.text is None
    assert stage_res.error_code == "external_model_unavailable"
    assert "未获取到可用模型" in stage_res.error_message
    assert "plan model not specified" in stage_res.error_message
    assert deltas_seen == []

    # End-to-end through pipeline._run_pipeline with a single executor role (mirrors the real failure).
    pool = SqlitePool(tmp_path / "err_pipeline.db")
    try:
        run_migrations(pool)
        uid = UserRepo(pool).create(username="ablue", password_hash="x", role="admin")
        settings_repo = SettingsRepo(pool)
        ee.set_external_execution_engine(settings_repo, "antigravity", activated_by=uid)
        monkeypatch.setattr(
            pipeline,
            "run_external_agent_stage",
            er.run_external_agent_stage,
        )
        with pool.transaction() as conn:
            conn.execute(
                "INSERT INTO bot_groups ("
                "group_id, user_id, admin_id, member_ids, reply_mode, name, group_kind, project_id, "
                "goal, memory, pipeline_stage, pipeline_roles_json, created_at"
                ") VALUES (?, ?, 'ai-checker', '[\"ai-checker\"]', 'admin_first', ?, 'task', 'default', ?, '', 'executing', ?, 100)",
                (
                    "group_ext_err",
                    uid,
                    "当前项目是否有compute use类似的功能",
                    '{"goal":"当前项目是否有compute use类似的功能？"}',
                    '[{"agent_id":"ai-checker","name":"检查 AI","role_slot":"executor","order":1,"system_prompt":"","default_model":""}]',
                ),
            )
            lease = acquire_task_lease_in_conn(conn, pool.dialect, "group_ext_err", "draft")

        await pipeline._run_pipeline(
            pool,
            "group_ext_err",
            lease=lease,
            note="",
            caller_user_id=uid,
            runtime=None,
            caller_user=None,
            reviewer_id=None,
        )

        with pool.connect() as conn:
            row = conn.execute(
                "SELECT pipeline_stage, error_message, current_version FROM bot_groups WHERE group_id = ?",
                ("group_ext_err",),
            ).fetchone()
            deliverable_count = conn.execute(
                "SELECT COUNT(*) FROM deliverable_versions WHERE group_id = ?",
                ("group_ext_err",),
            ).fetchone()[0]
            msgs = conn.execute(
                "SELECT slot, text FROM bot_group_messages WHERE group_id = ?",
                ("group_ext_err",),
            ).fetchall()

        assert row["pipeline_stage"] == "error"
        assert row["current_version"] == 0
        assert "未获取到可用模型" in row["error_message"]
        assert "plan model not specified" in row["error_message"]
        assert deliverable_count == 0
        assert any(m["slot"] == "system:llm_error" for m in msgs)
        assert not any("已完成交付物正文" in m["text"] for m in msgs)
    finally:
        pool.close()


@pytest.mark.asyncio
async def test_ask_task_question_is_readonly_preserves_report_and_supports_followup(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Asking questions after report generation must not rewrite deliverables or change task stage."""
    from octop.infra.bot_groups.ai_team_domain import (
        AiTeamInputError,
        ask_task_question_async,
        create_deliverable_version,
        drain_background_tasks,
        pipeline,
        post_task_message_async,
    )
    from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
    from octop.infra.db.repos.users import UserRepo

    pool = SqlitePool(tmp_path / "qa_flow.db")
    try:
        run_migrations(pool)
        uid = UserRepo(pool).create(username="ablue", password_hash="x", role="admin")
        with pool.transaction() as conn:
            conn.execute(
                "INSERT INTO bot_groups ("
                "group_id, user_id, creator_user_id, approver_user_id, admin_id, member_ids, "
                "reply_mode, name, group_kind, project_id, goal, memory, pipeline_stage, created_at"
                ") VALUES (?, ?, ?, ?, 'ai-planner', '[]', 'admin_first', ?, 'task', 'default', ?, '', 'awaiting_human', 100)",
                ("group_qa", uid, uid, uid, "技术调研任务", '{"goal":"评估 computer use 能力"}'),
            )

        # Reject Q&A before any report exists
        with pytest.raises(AiTeamInputError, match="尚未生成报告"):
            await ask_task_question_async(
                pool, caller_user_id=uid, group_id="group_qa", text="为什么还没写？"
            )

        create_deliverable_version(
            pool,
            group_id="group_qa",
            title="技术调研任务",
            content_md="# 调研报告\n\n## 结论\n目前已有浏览器与远程桌面基础能力。",
            author_agent_id="ai-executor",
            author_label="执行 AI",
            checker_agent_id="ai-checker",
            checker_verdict="passed",
            checker_summary="通过",
            check_fixed="已核对",
            check_attention="",
            citations=[],
            experiences=[],
            input_doc_name="任务输入资料.md",
            caller_user_id=uid,
        )

        llm_calls: list[list[dict[str, str]]] = []

        async def _fake_llm(
            _db: Any, messages: list[dict[str, str]], **kwargs: Any
        ) -> LLMCallResult:
            llm_calls.append(messages)
            on_delta = kwargs.get("on_delta")
            if len(llm_calls) == 1:
                if on_delta:
                    on_delta("已有浏览器与远程桌面模块。")
                return LLMCallResult(
                    text="已有浏览器与远程桌面模块。", used_real_llm=True, mode="real"
                )
            if len(llm_calls) == 2:
                return LLMCallResult(
                    text="主要还差视觉坐标点击闭环。", used_real_llm=True, mode="real"
                )
            return LLMCallResult(text=None, used_real_llm=False, mode="error", error="模拟网络抖动")

        monkeypatch.setattr(pipeline, "call_llm_chat_async", _fake_llm)

        # Round 1: ask via dedicated function
        res1 = await ask_task_question_async(
            pool, caller_user_id=uid, group_id="group_qa", text="已有能力有哪些？"
        )
        assert res1["qa_running"] is True
        await drain_background_tasks()

        # Round 2: follow-up via post_task_message_async(mode="ask")
        res2 = await post_task_message_async(
            pool, caller_user_id=uid, group_id="group_qa", text="那还差什么？", mode="ask"
        )
        assert res2["qa_running"] is True
        await drain_background_tasks()

        # Round 3: Q&A failure must NOT corrupt task pipeline_stage or error_message
        await ask_task_question_async(
            pool, caller_user_id=uid, group_id="group_qa", text="再查一次"
        )
        await drain_background_tasks()

        # Verify follow-up included Round 1 Q&A history
        assert len(llm_calls) == 3
        round2_contents = [m["content"] for m in llm_calls[1]]
        assert any("已有能力有哪些？" in c for c in round2_contents)
        assert any("已有浏览器与远程桌面模块。" in c for c in round2_contents)

        with pool.connect() as conn:
            group_row = conn.execute(
                "SELECT pipeline_stage, current_version, error_message FROM bot_groups WHERE group_id = ?",
                ("group_qa",),
            ).fetchone()
            ver_count = conn.execute(
                "SELECT COUNT(*) FROM deliverable_versions WHERE group_id = ?",
                ("group_qa",),
            ).fetchone()[0]
            slots = [
                (r["slot"], r["text"])
                for r in conn.execute(
                    "SELECT slot, text FROM bot_group_messages WHERE group_id = ? ORDER BY id",
                    ("group_qa",),
                ).fetchall()
            ]

        assert group_row["pipeline_stage"] == "awaiting_human"
        assert group_row["current_version"] == 1
        assert group_row["error_message"] == ""
        assert ver_count == 1
        assert ("human:question", "已有能力有哪些？") in slots
        assert ("qa:answer", "已有浏览器与远程桌面模块。") in slots
        assert ("qa:answer", "主要还差视觉坐标点击闭环。") in slots
        assert ("system:qa_error", "模拟网络抖动") in slots

        # External agent mode must run in strictly read-only stage="checking"
        settings_repo = SettingsRepo(pool)
        ee.set_external_execution_engine(settings_repo, "antigravity", activated_by=uid)
        seen_ext_stages: list[str] = []

        async def _fake_ext(**kwargs: Any) -> ExternalStageResult:
            seen_ext_stages.append(str(kwargs["stage"]))
            return ExternalStageResult(ok=True, text="已只读核对仓库：远程桌面在 bridge 模块。")

        monkeypatch.setattr(pipeline, "run_external_agent_stage", _fake_ext)
        await ask_task_question_async(
            pool, caller_user_id=uid, group_id="group_qa", text="代码在哪实现的？"
        )
        await drain_background_tasks()
        assert seen_ext_stages == ["checking"]
    finally:
        pool.close()


def test_pi_team_role_override_and_managed_expert() -> None:
    from octop.infra.bot_groups.ai_team_domain.role_engine_store import (
        extract_managed_runner,
        parse_role_engines_map,
    )

    raw = {"mode": "external", "runner": "pi", "model": "local/coder", "thought_level": "high"}
    roles = parse_role_engines_map({"ai-executor": raw}, allowed_agent_ids={"ai-executor"})
    assert roles["ai-executor"].to_dict() == raw
    assert extract_managed_runner("managed", {"managed_runner": "pi"}) == "pi"
