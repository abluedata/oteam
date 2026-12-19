"""Review real temporary Git changes with deterministic external stage responses."""

import pytest
from tests.unit.api import test_ai_team_mixed_engines as mixed

from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.bot_groups.ai_team_domain import pipeline
from octop.infra.bot_groups.ai_team_domain.code_sources import create_code_source
from octop.infra.bot_groups.ai_team_domain.external_runner import ExternalStageResult

mixed_env = mixed.mixed_env


@pytest.mark.asyncio
@pytest.mark.parametrize("final", ["passed", "needs_fix", "invalid"])
async def test_inspect_current_patch_and_recheck_after_fix(mixed_env, monkeypatch, final):
    db, root, users, tid = mixed_env
    uid = users["xiaoli"]
    repo = root / "source"
    mixed._init_git_repo(repo)
    src = create_code_source(
        db,
        caller_user_id=uid,
        name="sample",
        source_type="local_dir",
        location=str(repo),
        team_id=tid,
        is_admin=True,
    )
    roles = ["lead", "service", "client", "reviewer"]
    for role in roles:
        mixed._seed_custom_agent(db, agent_id=role, owner_uid=uid, name=role)
        team.update_role_engine(
            db,
            caller_user_id=uid,
            agent_id=role,
            engine={"mode": "external", "runner": "antigravity" if role == "service" else "codex"},
            team_id=tid,
        )
    planning = []
    checks = []
    writes = []

    async def run(**kwargs):
        cwd = kwargs["cwd"]
        prompt = kwargs["prompt"]
        if kwargs["stage"] == "planning":
            planning.append(prompt)
            answer = '接口验收\n<assignments>[{"executor":1,"task":"修正状态检查"},{"executor":2,"task":"提供页面说明"}]</assignments>'
        elif kwargs["stage"] == "executing":
            writes.append((kwargs["runner"], prompt))
            if len(writes) == 1:
                (cwd / "service.py").write_text("STATUS = 'bug'\n", encoding="utf-8")
                (cwd / "fresh.py").write_text("NEW = True\n", encoding="utf-8")
                (cwd / ".env").write_text("KEY=private-marker\n", encoding="utf-8")
            elif len(writes) == 4:
                (cwd / "service.py").write_text("STATUS = 'reviewed'\n", encoding="utf-8")
            elif len(writes) == 3:
                (cwd / "service.py").write_text("STATUS = 'fixed'\n", encoding="utf-8")
            answer = "# 说明\n\n已处理当前分工，保留验证记录与回归用例说明。"
        else:
            checks.append(prompt)
            answer = '{"verdict":"needs_fix","fixed_gap":"service.py:1 状态错误","executor":1}'
            if len(checks) == 3:
                answer = '{"verdict":"passed","summary":"按批注复核通过"}'
            if len(checks) == 2 and final != "needs_fix":
                answer = (
                    '{"verdict":"passed","summary":"状态已更正"}'
                    if final == "passed"
                    else "probably fine"
                )
        return ExternalStageResult(ok=True, text=answer)

    monkeypatch.setattr(pipeline, "run_external_agent_stage", run)
    bundle = await team.create_task_and_run_pipeline_async(
        db,
        caller_user_id=uid,
        name="修复",
        goal="实现状态校验并核对代码",
        team_id=tid,
        member_agent_ids=roles,
        code_source_id=src["source_id"],
    )
    await team.drain_background_tasks()
    detail = team.get_task_detail(db, uid, bundle["group"]["group_id"], team_id=tid)
    assert "1. service（可修改代码）" in planning[0]
    assert len(checks) == 2
    assert "+STATUS = 'bug'" in checks[0] and "fresh.py" in checks[0]
    assert "+STATUS = 'fixed'" in checks[1] and "+STATUS = 'bug'" not in checks[1]
    assert "private-marker" not in str(checks)
    assert "修正状态检查" in writes[0][1] and "提供页面说明" not in writes[0][1]
    assert "提供页面说明" in writes[1][1]
    assert [r for r, _ in writes] == ["antigravity", "codex", "antigravity"]
    assert "service.py:1" in writes[2][1]
    assert (repo / "service.py").read_text() == "STATUS = 'v0'\n"
    if final == "passed":
        assert detail["group"]["pipeline_stage"] == "awaiting_human"
        version = detail["deliverable_versions"][0]
        assert version["checker_verdict"] == "self_fixed"
        assert "service.py:1" in version["check_fixed"]
        assert "状态已更正" in version["checker_summary"]
        assert version["author_label"] == "service"
        comment = "service.py#L1 请处理空值\nfresh.py#L1 请增加测试"
        gid = bundle["group"]["group_id"]
        await team.reject_deliverable_version_async(
            db, caller_user_id=uid, group_id=gid, version=1, comment=comment
        )
        await team.drain_background_tasks()
        revised = team.get_task_detail(db, uid, gid, team_id=tid)
        assert comment in writes[3][1] and comment in checks[2]
        assert "+STATUS = 'reviewed'" in checks[2]
        assert revised["group"]["pipeline_stage"] == "awaiting_human"
        assert revised["group"]["current_version"] == 2
        assert (repo / "service.py").read_text() == "STATUS = 'v0'\n"
    else:
        assert detail["group"]["pipeline_stage"] == "error"
        assert not detail["deliverable_versions"]
        if final == "needs_fix":
            assert "service.py:1" in detail["group"]["error_message"]


def test_text_checker_gets_json_instructions():
    from octop.infra.bot_groups.ai_team_domain.pipeline_launch import build_node_workspace_prompt

    prompt = build_node_workspace_prompt(None, stage="checking", engine_kind="model")
    assert "JSON" in prompt and "Markdown" not in prompt


@pytest.mark.parametrize(
    "raw",
    [
        '<assignments>[{"executor":2,"task":"越权"}]</assignments>',
        '<assignments>[{"executor":1,"task":"越权","shell":"bad"}]</assignments>',
        '<assignments>[{"executor":1,"task":"A"},{"executor":1,"task":"B"}]</assignments>',
    ],
)
def test_invalid_project_assignment_rejected(raw):
    from octop.infra.bot_groups.ai_team_domain.pipeline_guards import ModelExecutionError
    from octop.infra.bot_groups.ai_team_domain.project_review import distribute

    with pytest.raises(ModelExecutionError, match="."):
        distribute(raw, 1, "zh")


@pytest.mark.asyncio
async def test_patch_scoped_to_task_subdirectory(tmp_path):
    import subprocess

    from octop.infra.bot_groups.ai_team_domain.project_review import review_material
    from octop.infra.bot_groups.ai_team_domain.task_workspace import TaskWorkspace

    repo = tmp_path / "source"
    mixed._init_git_repo(repo)
    (repo / "service.py").write_text("outside-task-marker", encoding="utf-8")
    task = repo / "scope"
    task.mkdir()
    (task / "part one.py").write_text("staged_marker = 42", encoding="utf-8")
    subprocess.run(["git", "add", "--", "part one.py"], cwd=task, check=True)
    (task / "new.py").write_text("new_marker = 42", encoding="utf-8")
    (task / ".env.local").write_text("sensitive-marker", encoding="utf-8")
    (task / "artifact.bin").write_bytes(b"\x00binary-marker")
    ws = TaskWorkspace("group", 1, "git_worktree", tmp_path, task)
    patch = await review_material(ws, "zh")
    assert "+staged_marker" in patch and "+new_marker" in patch
    assert "outside-task-marker" not in patch and "sensitive-marker" not in patch
    assert "binary-marker" not in patch
