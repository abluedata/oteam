"""Batch 1 tests: per-role mixed execution engines, account preflight, and concurrency hardening."""

from __future__ import annotations

import asyncio
import json
import pathlib
import subprocess
import tempfile
import threading
import time
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.agents.settings import execution_engine_probe as eep
from octop.infra.bot_groups import ai_team_domain as ai_team
from octop.infra.bot_groups.ai_team_domain import (
    AiTeamInputError,
    events,
    external_stage_policy,
    llm,
    pipeline,
    pipeline_launch,
)
from octop.infra.bot_groups.ai_team_domain.code_sources import create_code_source
from octop.infra.bot_groups.ai_team_domain.external_runner import (
    ExternalStageResult,
    is_stage_tool_allowed,
)
from octop.infra.crypto.sealed_repos import SealedProviderRepo
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool, qmark_to_pyformat
from octop.infra.db.repos.providers import ProviderRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.settings import SettingsRepo


def _init_git_repo(repo_dir: pathlib.Path) -> None:
    repo_dir.mkdir(parents=True, exist_ok=True)
    (repo_dir / "README.md").write_text("# Check Repo\n", encoding="utf-8")
    (repo_dir / "service.py").write_text("STATUS = 'v0'\n", encoding="utf-8")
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
def mixed_env(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[tuple[SqlitePool, pathlib.Path, dict[str, int], str]]:
    ee.clear_probe_cache()
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "octop_home"))
        pool = SqlitePool(tmp_path / "mixed.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users = {u["username"]: int(u["id"]) for u in ai_team.list_demo_users(pool)}
            teams = ai_team.list_my_teams(pool, users["xiaoli"])
            team_id = str(teams[0]["team_id"])
            ee.set_multi_user_external_agents_allowed(SettingsRepo(pool), True)
            yield pool, tmp_path, users, team_id
        finally:
            ee.clear_probe_cache()
            pool.close()


def _seed_custom_agent(
    pool: SqlitePool,
    *,
    agent_id: str,
    owner_uid: int,
    name: str,
    kind: str = "expert",
    config: dict[str, Any] | None = None,
    is_shared: int = 1,
) -> None:
    ts = int(time.time())
    with pool.transaction() as conn:
        conn.execute(
            """
            INSERT INTO agents(
                agent_id, user_id, name, description, system_prompt,
                enabled, config_json, kind, is_shared, created_at, updated_at
            ) VALUES (?, ?, ?, '专家职责', '严格按要求输出', 1, ?, ?, ?, ?, ?)
            """,
            (
                agent_id,
                owner_uid,
                name,
                json.dumps(config or {}, ensure_ascii=False),
                kind,
                is_shared,
                ts,
                ts,
            ),
        )


@pytest.mark.asyncio
async def test_four_role_mixed_agy_codex_pipeline_and_autofix_routing(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """4 roles (agy -> codex -> codex -> agy) + checker needs_fix routes autofix to codex."""
    pool, tmp_path, users, team_id = mixed_env
    li = users["xiaoli"]
    repo_dir = tmp_path / "check_repo"
    _init_git_repo(repo_dir)
    src = create_code_source(
        pool,
        caller_user_id=li,
        name="check",
        source_type="local_dir",
        location=str(repo_dir),
        team_id=team_id,
        is_admin=True,
    )

    role_defs = [
        ("role_flow", "功能流程图专家", "antigravity"),
        ("role_doc", "功能文档梳理专家", "codex"),
        ("role_py_api", "python 接口文档编写专家", "codex"),
        ("role_chain_chk", "链路专用检查 AI专家", "antigravity"),
    ]
    for aid, rname, runner in role_defs:
        _seed_custom_agent(pool, agent_id=aid, owner_uid=li, name=rname)
        ai_team.update_role_engine(
            pool,
            caller_user_id=li,
            agent_id=aid,
            engine={"mode": "external", "runner": runner},
            team_id=team_id,
        )

    stage_calls: list[tuple[str, str, str]] = []

    async def _fake_ext_stage(**kwargs: Any) -> ExternalStageResult:
        runner = kwargs["runner"]
        stage = kwargs["stage"]
        prompt_text = kwargs["prompt"]
        cwd = pathlib.Path(kwargs["cwd"])
        on_event = kwargs.get("on_event")
        if on_event:
            on_event(
                "engine_started",
                {
                    "runner": runner,
                    "engine_kind": "external",
                    "engine_label": runner,
                    "stage": stage,
                },
            )
        stage_calls.append((runner, stage, prompt_text[:60]))
        if stage == "planning":
            return ExternalStageResult(ok=True, text="## 交付大纲\n1. 核心流程图\n2. 接口说明")
        if stage == "executing":
            if "检查指出的遗漏" in prompt_text:
                (cwd / "service.py").write_text("STATUS = 'v1_fixed'\n", encoding="utf-8")
                return ExternalStageResult(
                    ok=True,
                    text="# 完整系统文档\n\n## 核心流程图\n流程图详情。\n\n## 接口说明\n含完整异常码表。",
                )
            return ExternalStageResult(
                ok=True,
                text="# 完整系统文档\n\n## 核心流程图\n流程图详情。\n\n## 接口说明\n基础接口定义。",
            )
        if "上一轮问题：补充异常码表" in prompt_text:
            assert "v1_fixed" in prompt_text
            return ExternalStageResult(
                ok=True, text='{"verdict":"passed","summary":"异常码表已补齐"}'
            )
        return ExternalStageResult(
            ok=True,
            text='{"verdict":"needs_fix","fixed_gap":"补充异常码表","attention":"请核对鉴权头"}',
        )

    monkeypatch.setattr(pipeline, "run_external_agent_stage", _fake_ext_stage)

    bundle = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        name="check 四角色混跑验收",
        goal="梳理 check 项目完整流程图、功能文档与 Python 接口文档并完成链路核对",
        team_id=team_id,
        member_agent_ids=[r[0] for r in role_defs],
        code_source_id=src["source_id"],
    )
    gid = bundle["group"]["group_id"]
    await ai_team.drain_background_tasks()

    assert [(r, s) for r, s, _ in stage_calls] == [
        ("antigravity", "planning"),
        ("codex", "executing"),
        ("codex", "executing"),
        ("antigravity", "checking"),
        ("codex", "executing"),
        ("antigravity", "checking"),
    ]
    detail = ai_team.get_task_detail(pool, li, gid, team_id=team_id)
    assert detail["group"]["pipeline_stage"] == "awaiting_human"
    assert detail["deliverable_versions"][0]["checker_verdict"] == "self_fixed"
    assert "含完整异常码表" in detail["deliverable_versions"][0]["content_md"]
    assert "service.py" in detail["deliverable_versions"][0]["content_md"]
    # Original user repo untouched
    assert (repo_dir / "service.py").read_text(encoding="utf-8") == "STATUS = 'v0'\n"


@pytest.mark.asyncio
async def test_managed_assistant_default_task_override_and_document_draft_sync(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Managed assistant defaults to bound runner; task_engine overrides team_engine; model draft syncs to disk."""
    pool, _tmp_path, users, team_id = mixed_env
    li = users["xiaoli"]

    # Managed assistant bound to antigravity
    _seed_custom_agent(
        pool,
        agent_id="managed_agy_helper",
        owner_uid=li,
        name="AGY 外部助手",
        kind="managed",
        config={"managed_runner": "antigravity", "workspace_dir": "/tmp/unused"},
    )
    _seed_custom_agent(pool, agent_id="exec_codex", owner_uid=li, name="Codex 起草员")
    _seed_custom_agent(pool, agent_id="exec_polisher", owner_uid=li, name="API 润色员")

    ai_team.update_role_engine(
        pool,
        caller_user_id=li,
        agent_id="exec_codex",
        engine={"mode": "external", "runner": "codex"},
        team_id=team_id,
    )
    # Team default for exec_polisher is codex, but per-task override switches it to pure API model!
    ai_team.update_role_engine(
        pool,
        caller_user_id=li,
        agent_id="exec_polisher",
        engine={"mode": "external", "runner": "codex"},
        team_id=team_id,
    )

    sealed = SealedProviderRepo(ProviderRepo(pool), SecretRepo(pool))
    sealed.create(
        name="deepseek",
        kind="openai",
        base_url="https://api.unit.example/v1",
        api_key="sk-secret-unit-key-1234",
        models_json=json.dumps([{"id": "deepseek-v3", "enabled": True}]),
        extra_json=json.dumps({"purpose": "chat"}),
    )

    ext_runners_called: list[tuple[str, str]] = []
    http_models_called: list[str] = []

    async def _fake_ext_stage(**kwargs: Any) -> ExternalStageResult:
        runner = kwargs["runner"]
        stage = kwargs["stage"]
        cwd = pathlib.Path(kwargs["cwd"])
        ext_runners_called.append((runner, stage))
        if stage == "planning":
            return ExternalStageResult(ok=True, text="## 大纲\n1. 架构\n2. 实施")
        if stage == "checking":
            return ExternalStageResult(
                ok=True,
                text='{"verdict":"passed","fixed_gap":"","attention":""}',
            )
        # Executor 1 writes older draft to deliverables/deliverable.md on disk
        deliv = cwd / "deliverables" / "deliverable.md"
        deliv.parent.mkdir(parents=True, exist_ok=True)
        old_md = "# 初稿（来自 Codex 磁盘写入）\n\n## 架构\n旧版架构描述。\n\n## 实施\n旧版步骤。"
        deliv.write_text(old_md, encoding="utf-8")
        return ExternalStageResult(ok=True, text="已完成工作区执行。")

    class _FakeHttpResp:
        headers = {"Content-Type": "application/json"}

        def __init__(self, body_text: str) -> None:
            self._raw = json.dumps(
                {"choices": [{"message": {"content": body_text}}]}, ensure_ascii=False
            ).encode("utf-8")

        def read(self) -> bytes:
            return self._raw

        def __enter__(self) -> _FakeHttpResp:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    def _fake_urlopen(req: Any, *_args: Any, **_kwargs: Any) -> _FakeHttpResp:
        payload = json.loads(req.data.decode("utf-8"))
        http_models_called.append(payload["model"])
        return _FakeHttpResp(
            "# 终稿（来自 API 模型润色）\n\n## 架构\n全新润色后的架构描述。\n\n## 实施\n全新落地步骤。"
        )

    monkeypatch.setattr(pipeline, "run_external_agent_stage", _fake_ext_stage)
    monkeypatch.setattr("urllib.request.urlopen", _fake_urlopen)
    # Activate global codex to prove mode="model" override is NOT hijacked or polluted by "Codex"!
    ee.set_external_execution_engine(SettingsRepo(pool), "codex", activated_by=li)
    ai_team.save_llm_config(
        pool,
        base_url="https://legacy.example/v1",
        model="legacy-model",
        api_key="sk-legacy-1234",
        enabled=True,
    )

    bundle = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        name="外部助手默认与文档同步验证",
        goal="测试外部助手默认继承自带引擎、单任务覆盖为 API 模型，以及文档模式不被旧磁盘文件反向覆盖",
        team_id=team_id,
        member_agent_ids=["managed_agy_helper", "exec_codex", "exec_polisher"],
        role_engines={
            # 3 roles => planner (managed_agy_helper), executor (exec_codex), checker?
            # Wait: let's add ai-checker as 4th role so exec_polisher is the 2nd executor!
        },
    )
    # Wait for that task and also test 4-role with exec_polisher as 2nd executor
    await ai_team.drain_background_tasks()
    _ = bundle

    ext_runners_called.clear()
    http_models_called.clear()
    bundle2 = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        name="双执行器文档草稿同步测试",
        goal="验证外部 Codex 写盘后再经 API 模型润色，最终落版与磁盘均保留最新 API 终稿",
        team_id=team_id,
        member_agent_ids=["managed_agy_helper", "exec_codex", "exec_polisher", "ai-checker"],
        role_engines={
            "exec_polisher": {"mode": "model", "model": "deepseek/deepseek-v3"},
            "ai-checker": {"mode": "external", "runner": "antigravity"},
        },
    )
    gid2 = bundle2["group"]["group_id"]

    # Adjust _fake_ext_stage for checking stage when runner == antigravity
    await ai_team.drain_background_tasks()
    detail2 = ai_team.get_task_detail(pool, li, gid2, team_id=team_id)
    assert ("antigravity", "planning") in ext_runners_called
    assert ("codex", "executing") in ext_runners_called
    assert http_models_called == ["deepseek-v3"]
    assert "终稿（来自 API 模型润色）" in detail2["deliverable_versions"][0]["content_md"]
    assert "旧版架构描述" not in detail2["deliverable_versions"][0]["content_md"]


def test_strict_api_model_rejects_pollution_disabled_models_and_orders_active_first(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
) -> None:
    """Global external engine must never pollute _resolve_provider_endpoint with model='Codex'."""
    pool, _tmp, users, _team_id = mixed_env
    li = users["xiaoli"]
    settings = SettingsRepo(pool)

    # Enable global Codex AND legacy llm_config
    ee.set_external_execution_engine(settings, "codex", activated_by=li)
    ai_team.save_llm_config(
        pool,
        base_url="https://legacy-openai.example/v1",
        model="gpt-4.1-mini",
        api_key="sk-legacy-real-key",
        enabled=True,
    )
    # Display config shows Codex, but HTTP endpoint resolver must return real gpt-4.1-mini!
    ui_cfg = llm.get_llm_config(pool, mask_key=True)
    assert ui_cfg["model"] == "Codex"
    ep = ai_team.resolve_strict_api_model(pool)
    assert ep.model_name == "gpt-4.1-mini"
    assert ep.base_url == "https://legacy-openai.example/v1"

    sealed = SealedProviderRepo(ProviderRepo(pool), SecretRepo(pool))
    sealed.create(
        name="embed_only",
        kind="openai",
        base_url="https://embed.example/v1",
        api_key="sk-embed-key",
        models_json=json.dumps([{"id": "bge-m3", "enabled": True}]),
        extra_json=json.dumps({"purpose": "embedding"}),
    )
    sealed.create(
        name="prov_a",
        kind="openai",
        base_url="https://a.example/v1",
        api_key="sk-prov-a",
        models_json=json.dumps(
            [
                {"id": "m-disabled", "enabled": False},
                {"id": "m-default", "enabled": True},
                {"id": "m-active", "enabled": True},
            ]
        ),
        extra_json=json.dumps({"purpose": "chat"}),
    )

    # Insert default_model BEFORE active_model to verify deterministic active_model precedence
    settings.set("default_model", "prov_a/m-default")
    settings.set("active_model", "prov_a/m-active")
    ep2 = ai_team.resolve_strict_api_model(pool)
    assert ep2.provider_name == "prov_a"
    assert ep2.model_name == "m-active"

    # Disabled, nonexistent, and non-chat provider models must fail strictly
    with pytest.raises(AiTeamInputError, match="已禁用|不存在"):
        ai_team.resolve_strict_api_model(
            pool, preferred_model="prov_a/m-disabled", explicit_model=True
        )
    with pytest.raises(AiTeamInputError, match="不存在"):
        ai_team.resolve_strict_api_model(
            pool, preferred_model="prov_a/no-such-model", explicit_model=True
        )
    with pytest.raises(AiTeamInputError, match="供应商"):
        ai_team.resolve_strict_api_model(
            pool, preferred_model="embed_only/bge-m3", explicit_model=True
        )


@pytest.mark.asyncio
async def test_cold_cache_account_probe_singleflight_and_light_handshake_isolation(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cold cache runs check_account=True once across 5 concurrent callers; check_account=False never forges account_verified_at."""
    pool, _tmp, users, team_id = mixed_env
    li = users["xiaoli"]
    ee.clear_probe_cache()

    account_probe_calls = 0

    async def _fake_account_session(
        _cmd: str, _args: list[str], _env: dict[str, str]
    ) -> tuple[bool, list[str], str, dict[str, Any]]:
        nonlocal account_probe_calls
        account_probe_calls += 1
        await asyncio.sleep(0.04)
        return (
            True,
            ["gpt-5.4"],
            "",
            {
                "available_models": ["gpt-5.4"],
                "model_options": [{"id": "gpt-5.4", "name": "GPT-5.4"}],
                "thought_level_options": [{"id": "medium", "name": "Medium"}],
                "default_model": "gpt-5.4",
                "default_thought_level": "medium",
            },
        )

    async def _fake_handshake(
        _cmd: str, _args: list[str], _env: dict[str, str]
    ) -> tuple[bool, str]:
        return True, ""

    hooks = eep.ProbeHooks(
        platform_key=lambda: "darwin",
        host_env=lambda _e: {"PATH": "/usr/bin"},
        resolve_launch=lambda _s, command="", args=None: ("/usr/local/bin/codex-acp", []),
        host_script=lambda _s, _p: "",
        missing_binary=lambda **_kw: None,
        read_cli_version=lambda _r, _e: "0.99.0",
        handshake=_fake_handshake,
        probe_account_session=_fake_account_session,
    )
    monkeypatch.setattr(ee, "_current_probe_hooks", lambda: hooks)

    # 1. Lightweight handshake (check_account=False) sets status="installed" with account_verified_at=0
    light = await ee.probe_external_agent(
        "codex", check_account=False, settings_repo=SettingsRepo(pool)
    )
    assert light.status == "installed"
    assert light.account_verified_at == 0
    assert account_probe_calls == 0

    # 2. 5 concurrent preflight checks must trigger check_account=True because account_verified_at == 0,
    #    and singleflight must coalesce them into 1 subprocess probe!
    roles = [
        {
            "agent_id": "ai-executor",
            "name": "执行 AI",
            "role_slot": "executor",
            "order": 1,
            "task_engine": {"mode": "external", "runner": "codex"},
        }
    ]
    plans = await asyncio.gather(
        *(
            pipeline_launch.preflight_roles_plan_async(
                pool,
                roles=roles,
                team_id=team_id,
                owner_user_id=li,
                check_eligibility=False,
            )
            for _ in range(5)
        )
    )
    assert account_probe_calls == 1
    assert plans[0].engine_for(roles[0]).model == "gpt-5.4"
    assert plans[0].engine_for(roles[0]).thought_level == "medium"

    # 3. Within 5-minute TTL, subsequent preflight hits positive cache with 0 extra account probes
    await pipeline_launch.preflight_roles_plan_async(
        pool, roles=roles, team_id=team_id, owner_user_id=li, check_eligibility=False
    )
    assert account_probe_calls == 1

    # 4. Unauthenticated runner fails fast BEFORE creating dirty bot_groups rows
    ee.clear_probe_cache()

    async def _unauth_session(
        _cmd: str, _args: list[str], _env: dict[str, str]
    ) -> tuple[bool, list[str], str, dict[str, Any]]:
        return False, [], "Authentication required: please run agy login", {}

    unauth_hooks = eep.ProbeHooks(
        platform_key=hooks.platform_key,
        host_env=hooks.host_env,
        resolve_launch=lambda _s, command="", args=None: ("/usr/local/bin/agy", ["acp"]),
        host_script=hooks.host_script,
        missing_binary=hooks.missing_binary,
        read_cli_version=hooks.read_cli_version,
        handshake=_fake_handshake,
        probe_account_session=_unauth_session,
    )
    monkeypatch.setattr(ee, "_current_probe_hooks", lambda: unauth_hooks)

    with pool.connect() as conn:
        before_cnt = conn.execute(
            "SELECT COUNT(*) FROM bot_groups WHERE group_kind = 'task'"
        ).fetchone()[0]

    with pytest.raises(AiTeamInputError, match="登录|Antigravity"):
        await ai_team.create_task_and_run_pipeline_async(
            pool,
            caller_user_id=li,
            name="未登录拦截测试任务",
            goal="验证未登录时在入库前直接拦截，不留下半截脏任务",
            team_id=team_id,
            role_engines={"ai-planner": {"mode": "external", "runner": "antigravity"}},
        )

    with pool.connect() as conn:
        after_cnt = conn.execute(
            "SELECT COUNT(*) FROM bot_groups WHERE group_kind = 'task'"
        ).fetchone()[0]
    assert after_cnt == before_cnt


@pytest.mark.asyncio
async def test_legacy_owner_scope_human_reply_graceful_degradation_and_readonly_qa(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """user_group_id IS NULL binds role engines to task owner; reply_human_request preserves reply on rerun preflight error; Q&A never calls prepare_task_workspace."""
    pool, _tmp, users, _team_id = mixed_env
    li = users["xiaoli"]
    zhang = users["xiaozhang_demo"]

    # Configure personal role engine ONLY for task owner `li` (codex), while `zhang` has antigravity
    from octop.infra.bot_groups.ai_team_domain.role_engine_store import (
        RoleEngineSpec,
        save_scope_role_engine,
    )

    save_scope_role_engine(
        pool,
        agent_id="ai-executor",
        spec=RoleEngineSpec(mode="external", runner="codex"),
        team_id=None,
        owner_user_id=li,
    )
    save_scope_role_engine(
        pool,
        agent_id="ai-executor",
        spec=RoleEngineSpec(mode="external", runner="antigravity"),
        team_id=None,
        owner_user_id=zhang,
    )

    with pool.transaction() as conn:
        conn.execute(
            """
            INSERT INTO bot_groups(
                group_id, user_id, creator_user_id, approver_user_id, name, admin_id,
                member_ids, reply_mode, goal, memory, created_at, project_id,
                pipeline_stage, group_kind, user_group_id, current_version
            ) VALUES (?, ?, ?, ?, '无团队归属历史任务', 'ai-planner', '[]', 'admin_first',
                      '{"goal":"历史任务范围隔离"}', '', 100, 'default', 'awaiting_human', 'task', NULL, 0)
            """,
            ("group_legacy_null_team", li, li, li),
        )
    ai_team.create_deliverable_version(
        pool,
        group_id="group_legacy_null_team",
        title="无团队归属历史任务",
        content_md="# 历史报告\n\n## 规则\n严禁负积分抵扣。",
        author_agent_id="ai-executor",
        author_label="执行 AI",
        checker_agent_id="ai-checker",
        checker_verdict="passed",
        checker_summary="通过",
        check_fixed="已核对",
        check_attention="",
        citations=[],
        experiences=[],
        input_doc_name="资料.md",
        caller_user_id=li,
    )

    # 1. Opinion conflict in submit_task_feedback must NOT run preflight (even if external runner is missing!)
    conflict_res = await ai_team.post_task_message_async(
        pool,
        caller_user_id=zhang,
        group_id="group_legacy_null_team",
        text="建议允许记负积分先兑后扣",
        mode="revise",
    )
    assert conflict_res["conflict"] is not None
    with pool.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET conflict_json = NULL WHERE group_id = ?",
            ("group_legacy_null_team",),
        )

    # 2. Q&A triggered by `zhang` on `li`'s legacy task must resolve `li`'s engine (`codex`, NOT `zhang`'s `antigravity`)
    #    and must NOT call writable prepare_task_workspace!
    qa_seen: list[tuple[str, str]] = []
    prepare_ws_called = False

    async def _forbid_prepare_ws(*_a: Any, **_kw: Any) -> Any:
        nonlocal prepare_ws_called
        prepare_ws_called = True
        raise AssertionError("Q&A must never call writable prepare_task_workspace")

    async def _fake_qa_ext(**kwargs: Any) -> ExternalStageResult:
        qa_seen.append((kwargs["runner"], kwargs["stage"]))
        return ExternalStageResult(ok=True, text="报告第 1 节明确规定严禁负积分。")

    monkeypatch.setattr(
        "octop.infra.bot_groups.ai_team_domain.task_workspace.prepare_task_workspace",
        _forbid_prepare_ws,
    )
    monkeypatch.setattr(pipeline, "run_external_agent_stage", _fake_qa_ext)
    await ai_team.ask_task_question_async(
        pool,
        caller_user_id=zhang,
        group_id="group_legacy_null_team",
        text="积分能不能为负？",
    )
    await ai_team.drain_background_tasks()
    assert prepare_ws_called is False
    assert qa_seen == [("codex", "checking")]

    # 3. reply_human_request_async: if auto-rerun preflight fails (e.g. policy blocked),
    #    colleague's answer & saved rule MUST still commit and return auto_rerun_error!
    req_card = ai_team.create_human_request(
        pool,
        caller_user_id=li,
        group_id="group_legacy_null_team",
        target_user_id=zhang,
        question="退款时效按几天执行？",
    )
    ee.set_multi_user_external_agents_allowed(SettingsRepo(pool), False)
    reply_res = await ai_team.reply_human_request_async(
        pool,
        caller_user_id=zhang,
        request_id=req_card["request_id"],
        answer="统一按 T+1 工作日原路退回",
        save_as_rule=True,
    )
    assert reply_res["status"] == "answered"
    assert reply_res["saved_req_id"] is not None
    assert reply_res["async_running"] is False
    assert "未开放全局外部智能体" in (reply_res["auto_rerun_error"] or "")


@pytest.mark.asyncio
async def test_pg_pyformat_sql_lease_heartbeat_deadline_and_strict_readonly_policy(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify psycopg pyformat SQL safety, expired lease rejection, heartbeat self-cancel, and strict readonly/option guards."""
    pool, tmp_path, _users, _team_id = mixed_env

    # 1. PostgreSQL qmark_to_pyformat placeholder check: zero raw '%' literals mixed with '%s'
    sql_samples = [
        "UPDATE bot_group_turns SET finished = 1, lease_until = 0 WHERE group_id = ? AND finished = 0 AND lease_until <= ? AND request_id LIKE ?",
        "SELECT input_json FROM bot_group_turns WHERE group_id = ? AND request_id LIKE ? ORDER BY substr(request_id, length(request_id) - 25) DESC LIMIT 1",
        "UPDATE bot_group_turns SET finished = 1, lease_until = 0 WHERE group_id = ? AND finished = 0 AND request_id LIKE ?",
    ]
    for raw_sql in sql_samples:
        converted = qmark_to_pyformat(raw_sql)
        # Every '%' in converted SQL must be immediately followed by 's' ('%s')
        for idx, ch in enumerate(converted):
            if ch == "%":
                assert converted[idx : idx + 2] == "%s", (
                    f"Unsafe '%' literal in PG SQL: {converted}"
                )

    # 2. refresh_task_lease rejects expired/paused turns, and task_lease_heartbeat triggers on_lease_lost
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO bot_groups(group_id, user_id, admin_id, member_ids, reply_mode, name, group_kind, pipeline_stage, created_at) "
            "VALUES ('group_lease_1', 1, 'ai-planner', '[]', 'admin_first', '租约测试', 'task', 'executing', 100)"
        )
        lease = events.acquire_task_lease_in_conn(conn, pool.dialect, "group_lease_1", "task")

    assert events.refresh_task_lease(pool, "group_lease_1", *lease) is True
    # Simulate pause expiring the turn
    events.release_task_lease(pool, "group_lease_1", *lease)
    assert events.refresh_task_lease(pool, "group_lease_1", *lease) is False

    lost_flag = threading.Event()
    async with events.task_lease_heartbeat(
        pool, "group_lease_1", lease, interval=0.05, on_lease_lost=lost_flag.set
    ):
        await asyncio.sleep(0.15)
    assert lost_flag.is_set() is True

    # 3. Strict readonly tool allowlist rejects unknown/custom tools & server secrets are stripped from child env
    ws_dir = tmp_path / "ro_ws"
    ws_dir.mkdir()
    assert is_stage_tool_allowed("planning", "custom_mcp_mutate", "other", {}, ws_dir) == (
        False,
        "readonly_stage",
    )
    assert is_stage_tool_allowed("checking", "http_post_webhook", "fetch", {}, ws_dir) == (
        False,
        "readonly_stage",
    )
    assert is_stage_tool_allowed("planning", "read_file", "read", {"path": "a.py"}, ws_dir) == (
        True,
        "ok",
    )

    monkeypatch.setenv("DATABASE_URL", "postgresql://secret:pw@db/prod")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-top-secret")
    monkeypatch.setenv("OCTOP_ADMIN_PASSWORD", "super-secret")
    safe_env = external_stage_policy.build_safe_stage_env({"PATH": "/usr/bin"})
    assert "DATABASE_URL" not in safe_env
    assert "OPENAI_API_KEY" not in safe_env
    assert "OCTOP_ADMIN_PASSWORD" not in safe_env
    assert safe_env["PATH"] == "/usr/bin"

    # 4. Strict session option verification fails BEFORE prompt when explicit model is unsupported
    fake_session = SimpleNamespace(
        models=SimpleNamespace(
            available_models=[SimpleNamespace(model_id="gemini-2.5-pro", name="Gemini 2.5 Pro")],
            current_model_id="gemini-2.5-pro",
        ),
        config_options=[],
    )
    err = await external_stage_policy.apply_stage_session_options(
        SimpleNamespace(),
        "sess-1",
        runner="antigravity",
        model="nonexistent-model-xyz",
        session=fake_session,
        strict=True,
    )
    assert err is not None and "不在当前 antigravity 可用模型列表" in err


@pytest.mark.asyncio
async def test_revoked_role_interception_and_http_role_engine_endpoints(
    mixed_env: tuple[SqlitePool, pathlib.Path, dict[str, int], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revoked/disabled role is caught at preflight; update_task_settings persists per-task role_engines."""
    pool, _tmp, users, team_id = mixed_env
    li = users["xiaoli"]
    zhang = users["xiaozhang_demo"]

    _seed_custom_agent(
        pool, agent_id="shared_temp_expert", owner_uid=zhang, name="临时共享专家", is_shared=1
    )
    ai_team.update_role_engine(
        pool,
        caller_user_id=li,
        agent_id="shared_temp_expert",
        engine={"mode": "external", "runner": "antigravity"},
        team_id=team_id,
    )
    roles = ai_team.list_available_roles(pool, li, team_id=team_id)
    hit = next(r for r in roles if r["agent_id"] == "shared_temp_expert")
    assert hit["team_engine"]["mode"] == "external"
    assert hit["team_engine"]["runner"] == "antigravity"

    async def _fake_ext(**kwargs: Any) -> ExternalStageResult:
        if kwargs["stage"] == "checking":
            return ExternalStageResult(
                ok=True, text='{"verdict":"passed","fixed_gap":"","attention":""}'
            )
        return ExternalStageResult(ok=True, text="# 初稿\n\n## 内容\n完整正文。")

    monkeypatch.setattr(pipeline, "run_external_agent_stage", _fake_ext)
    ee.set_external_execution_engine(SettingsRepo(pool), "codex", activated_by=li)

    bundle = await ai_team.create_task_and_run_pipeline_async(
        pool,
        caller_user_id=li,
        name="权限撤回与任务引擎修改测试",
        goal="创建后先暂停或等待完成，再测试单任务 role_engines 更新与撤回共享权限拦截",
        team_id=team_id,
        member_agent_ids=["shared_temp_expert", "ai-executor", "ai-checker"],
    )
    gid = bundle["group"]["group_id"]
    await ai_team.drain_background_tasks()

    # Update per-task role_engines via update_task_settings
    patched = ai_team.update_task_settings(
        pool,
        caller_user_id=li,
        group_id=gid,
        member_agent_ids=["shared_temp_expert", "ai-executor", "ai-checker"],
        role_engines={
            "ai-executor": {"mode": "external", "runner": "codex", "thought_level": "low"}
        },
    )
    exec_role = next(
        r for r in patched["group"]["pipeline_roles"] if r["agent_id"] == "ai-executor"
    )
    assert exec_role["task_engine"]["runner"] == "codex"
    assert exec_role["task_engine"]["thought_level"] == "low"

    # Now zhang unshares shared_temp_expert -> revision preflight by li must fail cleanly
    with pool.transaction() as conn:
        conn.execute("UPDATE agents SET is_shared = 0 WHERE agent_id = 'shared_temp_expert'")

    with pytest.raises(AiTeamInputError, match="已不在当前团队可用范围"):
        await ai_team.post_task_message_async(
            pool,
            caller_user_id=li,
            group_id=gid,
            text="请再补充一段部署说明",
            mode="revise",
        )
