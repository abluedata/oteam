"""Unit & HTTP tests for global external-agent execution engine, probe classification, and degradation."""

from __future__ import annotations

import asyncio
import pathlib
import tempfile
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from octop.api.app import _install_exception_handlers
from octop.api.deps import current_user, get_server
from octop.api.routers import execution_engine as ee_router
from octop.api.routers import providers as providers_router
from octop.api.routers import text_assist as text_assist_router
from octop.infra.agents.acp.turn import _effective_runner_for_row
from octop.infra.agents.manager import AgentManager
from octop.infra.agents.settings import acp_host
from octop.infra.agents.settings import execution_engine as ee
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.providers import ProviderRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.proactive.service import ProactiveCareService
from octop.infra.users.identity import User
from octop.infra.users.permissions import BASELINE_PERMISSIONS


def _make_user(
    uid: int,
    username: str,
    role: str = "admin",
    permissions: set[str] | None = None,
) -> User:
    perms = set(BASELINE_PERMISSIONS)
    if role == "admin":
        perms.update({"providers", "ollama_models"})
    if permissions is not None:
        perms = set(permissions)
    return User(
        id=uid,
        username=username,
        role=role,
        display_name=username,
        permissions=frozenset(perms),
        locale="zh-CN",
    )


@pytest.fixture()
def ee_env() -> Iterator[dict[str, Any]]:
    ee.clear_probe_cache()
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "ee.db")
        try:
            run_migrations(pool)
            settings_repo = SettingsRepo(pool)
            provider_repo = ProviderRepo(pool)
            user_repo = UserRepo(pool)
            agent_repo = AgentRepo(pool)
            user_repo.create(
                username="admin",
                password_hash="hash",
                role="admin",
                display_name="Admin",
            )
            state: dict[str, Any] = {
                "user": _make_user(1, "admin", "admin"),
                "reconciled": 0,
            }

            async def _on_changed(*_args: Any, **_kwargs: Any) -> None:
                state["reconciled"] += 1

            fake_registry = SimpleNamespace(
                on_execution_engine_changed=_on_changed,
                on_provider_changed=_on_changed,
            )
            server = SimpleNamespace(
                services=SimpleNamespace(
                    db=pool,
                    settings_repo=settings_repo,
                    provider_repo=provider_repo,
                    user_repo=user_repo,
                    agent_repo=agent_repo,
                ),
                app_runtime=SimpleNamespace(
                    agent_registry=fake_registry,
                    active_agents=lambda: [],
                ),
            )
            app = FastAPI()
            _install_exception_handlers(app)
            app.include_router(ee_router.router, prefix="/api")
            app.include_router(providers_router.router, prefix="/api")
            app.include_router(text_assist_router.router, prefix="/api")
            app.dependency_overrides[get_server] = lambda: server
            app.dependency_overrides[current_user] = lambda: state["user"]

            with TestClient(app) as client:
                yield {
                    "client": client,
                    "pool": pool,
                    "settings_repo": settings_repo,
                    "provider_repo": provider_repo,
                    "user_repo": user_repo,
                    "agent_repo": agent_repo,
                    "state": state,
                }
        finally:
            ee.clear_probe_cache()
            pool.close()


def test_execution_engine_defaults_and_preserves_active_model(ee_env: dict[str, Any]) -> None:
    settings_repo: SettingsRepo = ee_env["settings_repo"]
    settings_repo.set_active_model("openai", "gpt-5.4")

    engine = ee.get_execution_engine(settings_repo)
    assert engine.kind == "model"
    assert engine.provider_name == "openai"
    assert engine.model == "gpt-5.4"

    ee.set_external_execution_engine(settings_repo, "codex", activated_by=1)
    engine2 = ee.get_execution_engine(settings_repo)
    assert engine2.is_external is True
    assert engine2.runner == "codex"
    # Standard active_model remains intact so switching back restores it seamlessly.
    assert settings_repo.get_active_model() == ("openai", "gpt-5.4")

    ee.set_model_execution_engine(settings_repo, activated_by=1)
    engine3 = ee.get_execution_engine(settings_repo)
    assert engine3.kind == "model"
    assert engine3.provider_name == "openai"
    assert engine3.model == "gpt-5.4"


@pytest.mark.asyncio
async def test_probe_antigravity_and_codex_four_level_classification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ee.clear_probe_cache()
    monkeypatch.setattr(acp_host, "_platform_key", lambda: "linux")
    monkeypatch.setattr(ee, "_platform_key", lambda: "linux")
    monkeypatch.setattr(ee, "_read_cli_version", lambda runner, env: "0.42.0")

    # 1) Missing binary -> binary_missing
    monkeypatch.setattr(ee, "_missing_binary", lambda **kw: "command_missing")
    missing = await ee.probe_external_agent("antigravity", check_account=True, locale="zh")
    assert missing.status == "binary_missing"
    assert missing.is_ready is False
    assert "Antigravity" in missing.summary

    # 2) Present binary, auth_required (-32000 / login required)
    monkeypatch.setattr(ee, "_missing_binary", lambda **kw: None)

    async def _auth_fail(
        command: str, args: list[str], env: dict[str, str]
    ) -> tuple[bool, list[str], str]:
        return False, [], "JSON-RPC error -32000: Authentication required"

    monkeypatch.setattr(ee, "_probe_account_session", _auth_fail)
    auth_res = await ee.probe_external_agent("antigravity", check_account=True, locale="zh")
    assert auth_res.status == "auth_required"
    assert auth_res.protocol_ok is True
    assert auth_res.account_ok is False

    # 3) Quota limited
    async def _quota_fail(
        command: str, args: list[str], env: dict[str, str]
    ) -> tuple[bool, list[str], str]:
        return False, [], "HTTP 429 quota exceeded"

    monkeypatch.setattr(ee, "_probe_account_session", _quota_fail)
    quota_res = await ee.probe_external_agent("codex", check_account=True, locale="zh")
    assert quota_res.status == "quota_limited"

    # 4) Ready with advertised models
    async def _ready_ok(
        command: str, args: list[str], env: dict[str, str]
    ) -> tuple[bool, list[str], str]:
        return True, ["gpt-5.6-sol", "gpt-5.6-terra"], ""

    monkeypatch.setattr(ee, "_probe_account_session", _ready_ok)
    ready_res = await ee.probe_external_agent("codex", check_account=True, locale="zh")
    assert ready_res.status == "ready"
    assert ready_res.is_ready is True
    assert ready_res.available_models == ["gpt-5.6-sol", "gpt-5.6-terra"]


async def test_overlapping_probe_and_switch_share_the_account_session(ee_env, monkeypatch):
    from httpx import ASGITransport, AsyncClient

    started, switch_started = asyncio.Event(), asyncio.Event()
    calls = 0

    async def session(*args):
        nonlocal calls
        calls += 1
        started.set()
        await switch_started.wait()
        return True, ["gpt-test"], ""

    async def probe(runner, **kwargs):
        if started.is_set():
            switch_started.set()
        return await ee.probe_external_agent(runner, **kwargs)

    monkeypatch.setattr(ee, "_missing_binary", lambda **kw: None)
    monkeypatch.setattr(ee, "_read_cli_version", lambda *args: "test")
    monkeypatch.setattr(ee, "_probe_account_session", session)
    monkeypatch.setattr(ee_router, "probe_external_agent", probe)
    transport = ASGITransport(app=ee_env["client"].app)
    async with (
        AsyncClient(transport=transport, base_url="http://test") as client,
        asyncio.timeout(5),
    ):
        first = asyncio.create_task(
            client.post("/api/execution-engine/external-agents/codex/probe")
        )
        await started.wait()
        switched = await client.put(
            "/api/execution-engine", json={"kind": "external_agent", "runner": "codex"}
        )
        assert (await first).json()["account_ok"] is True
        assert switched.json()["engine"]["runner"] == "codex"
        assert calls == 1
        await client.post("/api/execution-engine/external-agents/codex/probe")
        assert calls == 2


@pytest.mark.parametrize("phase", ["initialize", "new_session", "prompt"])
async def test_probe_timeout_reports_failed_phase(ee_env, monkeypatch, phase):
    import acp

    connection = SimpleNamespace(
        initialize=AsyncMock(return_value=SimpleNamespace(protocol_version=acp.PROTOCOL_VERSION)),
        new_session=AsyncMock(return_value=SimpleNamespace(session_id="test")),
        prompt=AsyncMock(),
    )
    getattr(connection, phase).side_effect = TimeoutError()

    @asynccontextmanager
    async def spawn(*args, **kwargs) -> AsyncIterator[Any]:
        yield connection, SimpleNamespace(returncode=0)

    monkeypatch.setattr(acp, "spawn_agent_process", spawn)
    monkeypatch.setattr(ee, "_missing_binary", lambda **kw: None)
    monkeypatch.setattr(ee, "_read_cli_version", lambda *args: "test")
    result = await ee.probe_external_agent("codex", check_account=True)
    assert result.status == ("adapter_timeout" if phase == "initialize" else "account_timeout")
    assert not result.is_ready
    assert result.protocol_ok == result.account_checked == (phase != "initialize")
    assert "超时" in result.summary and "网络" not in result.summary
    assert "timed out" in ee.quick_external_agent_snapshot("codex", locale="en")["summary"]


def test_http_apply_and_multi_user_policy_enforcement(
    ee_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    client: TestClient = ee_env["client"]
    user_repo: UserRepo = ee_env["user_repo"]
    state = ee_env["state"]

    ready_probe = ee.ExternalAgentProbeResult(
        runner="codex",
        label="Codex",
        status="ready",
        binary_found=True,
        protocol_ok=True,
        account_checked=True,
        account_ok=True,
        version="0.99.0",
        command="npx",
        available_models=["gpt-5.6-sol"],
        reason="ok",
        summary="Codex 已就绪，可直接应用。",
        login_steps=["step1"],
        install_script="",
        docs_url="https://developers.openai.com/codex/cli/",
        checked_at=1,
    )
    monkeypatch.setattr(ee_router, "probe_external_agent", AsyncMock(return_value=ready_probe))
    monkeypatch.setattr(
        ee_router,
        "quick_external_agent_snapshot",
        lambda runner, locale="zh": (
            ready_probe.to_dict()
            if runner == "codex"
            else {
                **ready_probe.to_dict(),
                "runner": runner,
                "label": "Antigravity",
                "status": "binary_missing",
                "ready": False,
                "binary_found": False,
            }
        ),
    )

    # Single-user host: applying Codex succeeds immediately with zero regular providers
    r_get = client.get("/api/execution-engine")
    assert r_get.status_code == 200
    assert r_get.json()["multi_user_server"] is False
    assert r_get.json()["policy_allowed"] is True
    assert r_get.json()["background_assist_mode"] == "degraded"

    r_put = client.put(
        "/api/execution-engine",
        json={"kind": "external_agent", "runner": "codex", "verify_account": True},
    )
    assert r_put.status_code == 200
    body = r_put.json()
    assert body["engine"]["kind"] == "external_agent"
    assert body["engine"]["runner"] == "codex"
    assert body["ready"] is True
    assert state["reconciled"] == 1

    # Text assist is skipped with 409 TEXT_ASSIST_UNAVAILABLE_EXTERNAL_ONLY when no regular model exists
    r_assist = client.post(
        "/api/text/assist",
        json={"kind": "expert.description", "text": "测试", "context": {"name": "助手"}},
    )
    assert r_assist.status_code == 409
    assert r_assist.json()["error"]["code"] == "TEXT_ASSIST_UNAVAILABLE_EXTERNAL_ONLY"

    # Multi-user host: adding a second user blocks activating external agents until admin confirms policy
    user_repo.create(
        username="bob",
        password_hash="hash",
        role="user",
        display_name="Bob",
    )
    r_blocked = client.put(
        "/api/execution-engine",
        json={"kind": "external_agent", "runner": "codex"},
    )
    assert r_blocked.status_code == 403
    assert r_blocked.json()["error"]["code"] == "EXTERNAL_AGENT_POLICY_BLOCKED"

    # Admin explicitly enables multi-user policy -> now allowed again
    r_pol = client.put("/api/execution-engine/policy", json={"allow_multi_user": True})
    assert r_pol.status_code == 200
    assert r_pol.json()["multi_user_allowed"] is True
    assert r_pol.json()["policy_allowed"] is True

    r_put2 = client.put(
        "/api/execution-engine",
        json={"kind": "external_agent", "runner": "codex"},
    )
    assert r_put2.status_code == 200

    # Switching back to regular models works cleanly
    r_back = client.put("/api/execution-engine", json={"kind": "model"})
    assert r_back.status_code == 200
    assert r_back.json()["engine"]["kind"] == "model"


def test_agent_manager_effective_managed_runner_and_mcp_bridge(ee_env: dict[str, Any]) -> None:
    settings_repo: SettingsRepo = ee_env["settings_repo"]
    provider_repo: ProviderRepo = ee_env["provider_repo"]
    user_repo: UserRepo = ee_env["user_repo"]

    ee.set_external_execution_engine(settings_repo, "antigravity", activated_by=1)

    mgr = object.__new__(AgentManager)
    mgr._repos = SimpleNamespace(
        settings_repo=settings_repo,
        provider_repo=provider_repo,
        user_repo=user_repo,
    )
    row = SimpleNamespace(
        agent_id="main",
        name="Main",
        kind="expert",
        user_id=1,
        workspace_dir="",
        default_model=None,
        system_prompt=None,
        config_json="{}",
    )
    assert mgr.active_external_runner() == "antigravity"
    assert mgr.effective_managed_runner(row) == "antigravity"
    assert mgr.has_regular_chat_model() is False
    # Row kind stays "expert" in DB; effective runner helper recognizes global takeover for MCP bridge.
    assert _effective_runner_for_row(mgr, row) == "antigravity"

    # Remote shadow/bridge rows are NOT hijacked by local host external agent.
    bridge_row = SimpleNamespace(
        agent_id="bridge:peer-1",
        name="Remote",
        kind="expert",
        user_id=1,
        workspace_dir="",
        default_model=None,
        system_prompt=None,
        config_json="{}",
    )
    assert mgr.effective_managed_runner(bridge_row) is None


@pytest.mark.asyncio
async def test_proactive_service_skips_when_external_only_without_regular_models() -> None:
    pushed: list[Any] = []

    class _FakeGateway:
        async def push_text_from_session(self, *args: Any, **kwargs: Any) -> None:
            pushed.append((args, kwargs))

    class _FakeMemory:
        def list_episodes(self, **_kw: Any) -> list[Any]:
            return [SimpleNamespace(id="ep1", summary="recent chat")]

    fake_agent = SimpleNamespace(
        config=SimpleNamespace(managed_runner="codex", providers=[]),
        memory=_FakeMemory(),
        agent_id="main",
    )
    fake_mgr = SimpleNamespace(get_agent=lambda _aid: fake_agent)
    fake_repo = SimpleNamespace(list_pushed_episode_ids=lambda *_a, **_k: set())
    svc = ProactiveCareService(
        gateway=_FakeGateway(),  # type: ignore[arg-type]
        care_push_repo=fake_repo,  # type: ignore[arg-type]
        agent_manager=fake_mgr,  # type: ignore[arg-type]
    )
    await svc.run("main", "sess-1")
    assert pushed == []


@pytest.mark.asyncio
async def test_reload_agent_recovers_zero_provider_agent_when_external_active(
    ee_env: dict[str, Any],
) -> None:
    """Guard regression: _reload_agent must rebuild agents even when shared_factory is None."""
    import asyncio

    settings_repo: SettingsRepo = ee_env["settings_repo"]
    provider_repo: ProviderRepo = ee_env["provider_repo"]
    user_repo: UserRepo = ee_env["user_repo"]
    agent_repo: AgentRepo = ee_env["agent_repo"]

    agent_repo.create(agent_id="main", name="Main", user_id=1)
    agent_repo.set_state("main", "failed", error="octop:agent_errors.no_models_configured")

    rebuilt: list[str] = []
    removed: list[str] = []

    class _FakeHarness:
        shared_factory = None

        async def arebuild_agent(self, agent_id: str, cfg: Any, **_kw: Any) -> Any:
            rebuilt.append(agent_id)
            return SimpleNamespace(agent=SimpleNamespace(agent_id=agent_id, config=cfg))

        async def aremove_agent(self, agent_id: str) -> None:
            removed.append(agent_id)

    mgr = object.__new__(AgentManager)
    mgr._repos = SimpleNamespace(
        settings_repo=settings_repo,
        provider_repo=provider_repo,
        user_repo=user_repo,
        agent_repo=agent_repo,
    )
    mgr._harness_manager = _FakeHarness()
    mgr._bootstrap_graph_refresh_pending = set()
    locks: dict[str, asyncio.Lock] = {}
    mgr._lifecycle_lock_for = lambda aid: locks.setdefault(aid, asyncio.Lock())  # type: ignore[method-assign]
    mgr._agent_runtime_bundle = lambda row: (SimpleNamespace(managed_runner="codex"), {}, [], None)  # type: ignore[method-assign]
    mgr._post_start_agent = AsyncMock()  # type: ignore[method-assign]
    mgr._account_services = lambda: SimpleNamespace(db=ee_env["pool"])  # type: ignore[method-assign]

    # Activate external agent -> _reload_agent rebuilds main into "running" despite shared_factory=None
    ee.set_external_execution_engine(settings_repo, "codex", activated_by=1)
    await mgr._reload_agent("main")
    assert rebuilt == ["main"]
    row_running = agent_repo.get("main")
    assert row_running is not None and row_running.last_state == "running"

    # Switch back to model mode with zero regular providers -> removes agent & marks failed
    ee.set_model_execution_engine(settings_repo, activated_by=1)
    await mgr._reload_agent("main")
    assert removed == ["main"]
    row_failed = agent_repo.get("main")
    assert row_failed is not None and row_failed.last_state == "failed"


def test_antigravity_launch_isolation_and_auto_update_disabled(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: pathlib.Path,
) -> None:
    from octop.infra.agents.settings.acp import runtime_acp_config
    from octop.infra.agents.settings.antigravity_launch import (
        antigravity_isolated_dirs,
        apply_antigravity_launch_env,
    )

    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "oteam_home"))
    gemini_dir, empty_cwd = antigravity_isolated_dirs()
    assert gemini_dir == (tmp_path / "oteam_home" / "acp" / "antigravity").resolve()
    assert empty_cwd == (tmp_path / "oteam_home" / "acp" / "antigravity-cwd").resolve()
    assert gemini_dir.is_dir() and empty_cwd.is_dir()

    cfg = ee.external_runner_config_for("antigravity")
    assert "--gemini-dir" in cfg.args
    assert str(gemini_dir) in cfg.args
    assert "--include-default-customizations=false" in cfg.args
    assert "--process-per-session" in cfg.args
    assert cfg.env.get("AGY_CLI_DISABLE_AUTO_UPDATE") == "1"

    acp_cfg = runtime_acp_config(
        {
            "antigravity": {
                "enabled": True,
                "command": "agy",
                "args": ["acp"],
                "env": {},
            }
        }
    )
    ag = acp_cfg.runners["antigravity"]
    assert "--include-default-customizations=false" in ag.args
    assert "--process-per-session" in ag.args
    assert ag.env.get("AGY_CLI_DISABLE_AUTO_UPDATE") == "1"

    cleaned = apply_antigravity_launch_env({"AGY_CLI_DISABLE_AUTO_UPDATE": "0"})
    assert cleaned["AGY_CLI_DISABLE_AUTO_UPDATE"] == "1"


def test_external_engine_model_and_thought_level_tuning_without_reload(
    ee_env: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client: TestClient = ee_env["client"]
    settings_repo: SettingsRepo = ee_env["settings_repo"]
    state = ee_env["state"]

    ready_probe = ee.ExternalAgentProbeResult(
        runner="antigravity",
        label="Antigravity",
        status="ready",
        binary_found=True,
        protocol_ok=True,
        account_checked=True,
        account_ok=True,
        version="1.5.25",
        command="agy",
        available_models=["gemini-4-neon", "gemini-4-hydrogen"],
        model_options=[
            {"id": "gemini-4-neon", "name": "Gemini 4 Neon"},
            {"id": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen"},
        ],
        thought_level_options=[
            {"id": "low", "name": "Low"},
            {"id": "high", "name": "High"},
        ],
        default_model="gemini-4-neon",
        default_thought_level="high",
        reason="ok",
        summary="Antigravity 已可用。",
        login_steps=[],
        install_script="",
        docs_url="https://antigravity.google/docs/cli/acp",
        checked_at=1,
    )
    monkeypatch.setattr(ee_router, "probe_external_agent", AsyncMock(return_value=ready_probe))
    monkeypatch.setattr(
        ee_router,
        "quick_external_agent_snapshot",
        lambda runner, locale="zh": {
            **ready_probe.to_dict(),
            "runner": runner,
            "model_options": [],
            "available_models": [],
            "thought_level_options": [],
        },
    )

    # Initial activation persists catalog and triggers one reload
    r_init = client.put(
        "/api/execution-engine",
        json={"kind": "external_agent", "runner": "antigravity", "verify_account": True},
    )
    assert r_init.status_code == 200
    assert state["reconciled"] == 1

    # Subsequent GET restores persisted model_options & thought_level_options even if memory cache empty
    r_get = client.get("/api/execution-engine")
    assert r_get.status_code == 200
    ag_snap = next(a for a in r_get.json()["external_agents"] if a["runner"] == "antigravity")
    assert [m["id"] for m in ag_snap["model_options"]] == ["gemini-4-neon", "gemini-4-hydrogen"]
    assert [t["id"] for t in ag_snap["thought_level_options"]] == ["low", "high"]

    # Tuning model & thought_level on active runner applies immediately with zero reload
    r_tune = client.put(
        "/api/execution-engine",
        json={
            "kind": "external_agent",
            "runner": "antigravity",
            "model": "gemini-4-hydrogen",
            "thought_level": "low",
            "verify_account": False,
        },
    )
    assert r_tune.status_code == 200
    assert state["reconciled"] == 1
    assert r_tune.json()["engine"]["model"] == "gemini-4-hydrogen"
    assert r_tune.json()["engine"]["thought_level"] == "low"
    persisted = ee.get_execution_engine(settings_repo)
    assert persisted.model == "gemini-4-hydrogen"
    assert persisted.thought_level == "low"


@pytest.mark.asyncio
async def test_acp_runtime_options_apply_and_deduplicate() -> None:
    from octop.infra.agents.acp.runtime_options import apply_acp_session_options

    calls: list[tuple[str, str, str]] = []

    class _FakeConn:
        async def set_config_option(self, *, config_id: str, session_id: str, value: str) -> None:
            calls.append((session_id, config_id, value))

    conv = SimpleNamespace()
    conn = _FakeConn()
    await apply_acp_session_options(
        conn, "sess-1", model="gemini-4-hydrogen", thought_level="low", conversation=conv
    )
    assert calls == [("sess-1", "model", "gemini-4-hydrogen"), ("sess-1", "thought_level", "low")]

    # Repeating the same options does not re-send redundant RPCs
    await apply_acp_session_options(
        conn, "sess-1", model="gemini-4-hydrogen", thought_level="low", conversation=conv
    )
    assert len(calls) == 2

    # Changing thought_level sends only the updated option
    await apply_acp_session_options(
        conn, "sess-1", model="gemini-4-hydrogen", thought_level="medium", conversation=conv
    )
    assert calls[-1] == ("sess-1", "thought_level", "medium")


def test_codex_launch_binds_host_codex_path(monkeypatch: pytest.MonkeyPatch) -> None:
    from octop.infra.agents.settings import codex_launch
    from octop.infra.agents.settings.acp import runtime_acp_config

    assert codex_launch.is_codex_acp_command("npx", ["-y", "@agentclientprotocol/codex-acp"])
    assert codex_launch.is_codex_acp_command("codex-acp", [])
    assert not codex_launch.is_codex_acp_command("agy", ["acp"])

    monkeypatch.setattr(
        codex_launch.shutil,
        "which",
        lambda name, path=None: "/opt/bin/codex" if name == "codex" else None,
    )
    cfg = ee.external_runner_config_for("codex")
    assert cfg.env.get("CODEX_PATH") == "/opt/bin/codex"

    acp_cfg = runtime_acp_config(
        {
            "codex": {
                "enabled": True,
                "command": "npx",
                "args": ["-y", "@agentclientprotocol/codex-acp"],
                "env": {},
            }
        }
    )
    assert acp_cfg.runners["codex"].env.get("CODEX_PATH") == "/opt/bin/codex"

    # Explicit CODEX_PATH override is preserved.
    preserved = codex_launch.apply_codex_launch_env({"CODEX_PATH": "/custom/codex"})
    assert preserved["CODEX_PATH"] == "/custom/codex"


@pytest.mark.asyncio
async def test_acp_runtime_options_supports_codex_reasoning_effort_config_id() -> None:
    from octop.infra.agents.acp.runtime_options import apply_acp_session_options

    calls: list[tuple[str, str, str]] = []

    class _CodexFakeConn:
        async def set_config_option(self, *, config_id: str, session_id: str, value: str) -> None:
            calls.append((session_id, config_id, value))
            if config_id != "reasoning_effort":
                raise RuntimeError("Invalid params")

    conv = SimpleNamespace()
    conn = _CodexFakeConn()
    await apply_acp_session_options(conn, "sess-c", thought_level="low", conversation=conv)
    assert calls == [("sess-c", "thought_level", "low"), ("sess-c", "reasoning_effort", "low")]
    assert conv._octop_thought_level_config_id == "reasoning_effort"

    # Subsequent changes reuse the cached reasoning_effort id directly.
    await apply_acp_session_options(conn, "sess-c", thought_level="high", conversation=conv)
    assert calls[-1] == ("sess-c", "reasoning_effort", "high")

    # Passing a session with config_options selects reasoning_effort immediately without fallback.
    calls.clear()
    session = SimpleNamespace(
        config_options=[
            {"id": "reasoning_effort", "category": "thought_level", "current_value": "xhigh"}
        ]
    )
    await apply_acp_session_options(conn, "sess-c2", thought_level="medium", session=session)
    assert calls == [("sess-c2", "reasoning_effort", "medium")]

    catalog = ee._extract_session_catalog(
        SimpleNamespace(
            config_options=[
                {
                    "id": "reasoning_effort",
                    "category": "thought_level",
                    "current_value": "xhigh",
                    "options": [
                        {"value": "low", "name": "Low"},
                        {"value": "xhigh", "name": "Xhigh"},
                    ],
                }
            ]
        )
    )
    assert catalog["thought_level_config_id"] == "reasoning_effort"
    assert catalog["default_thought_level"] == "xhigh"


@pytest.mark.asyncio
async def test_parallel_room_managed_agents_isolate_acp_services(tmp_path: pathlib.Path) -> None:
    import asyncio
    from contextlib import AsyncExitStack

    from octop_harness.acp import service as acp_service
    from octop_harness.agent import HarnessAgent

    from octop.infra.agents.acp.runtime_options import install_acp_runtime_options

    install_acp_runtime_options()

    def _make_stub(workspace: pathlib.Path) -> Any:
        stub = object.__new__(HarnessAgent)
        stub._workspace_path = workspace
        stub._config = SimpleNamespace(managed_runner="codex", acp_runners={})
        stub._resolve_checkpointer = lambda: None
        stub._wrap_graph = lambda g: g
        stub._sync_protocol_graph = lambda: None
        HarnessAgent._init_graph(stub)
        return stub

    room = tmp_path / "shared-group-room"
    room.mkdir()
    agent_a = _make_stub(room)
    agent_b = _make_stub(room)

    key_a = agent_a._octop_acp_service_key
    key_b = agent_b._octop_acp_service_key
    assert key_a != key_b
    svc_a = acp_service.get_acp_service(key_a)
    svc_b = acp_service.get_acp_service(key_b)
    assert svc_a is not None and svc_b is not None and svc_a is not svc_b

    # Closing agent_a must NOT pop or close agent_b's ACPService in the same room.
    await HarnessAgent._aclose_acp_sessions(agent_a)
    assert acp_service.get_acp_service(key_a) is None
    assert acp_service.get_acp_service(key_b) is svc_b

    # Verify _close_conversation suppresses CancelledError from an in-flight prompt_task.
    never = asyncio.create_task(asyncio.sleep(60))
    closed_session = []

    class _FakeConn:
        async def close_session(self, *, session_id: str) -> None:
            closed_session.append(session_id)

    fake_conv = SimpleNamespace(
        acp_session_id="sess-1",
        prompt_task=never,
        conn=_FakeConn(),
        process=SimpleNamespace(pid=999999),
        exit_stack=AsyncExitStack(),
    )
    await svc_b._close_conversation(fake_conv)
    assert never.cancelled()
    assert closed_session == ["sess-1"]

    await HarnessAgent._aclose_acp_sessions(agent_b)
    assert acp_service.get_acp_service(key_b) is None


@pytest.mark.asyncio
async def test_detect_external_error_reply_and_probe_rejection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from contextlib import asynccontextmanager

    import acp
    from acp.schema import AgentMessageChunk, TextContentBlock

    # Real runtime errors returned as plain assistant chunks must be detected.
    assert (
        ee.detect_external_error_reply(
            "⚠ failed to construct executor: plan model not specified; you must specify a valid model"
        )
        == "failed to construct executor: plan model not specified; you must specify a valid model"
    )
    assert (
        ee.detect_external_error_reply(
            '⚠️ Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": dial tcp 172.217.113.4:443: i/o timeout'
        )
        is not None
    )
    assert ee.detect_external_error_reply("Error: Authentication required (-32000)") is not None

    # Normal deliverables, Chinese warnings, JSON check output, and short OK replies must pass.
    assert ee.detect_external_error_reply("OK") is None
    assert ee.detect_external_error_reply("⚠ 注意：当前方案尚未覆盖移动端离线场景。") is None
    assert (
        ee.detect_external_error_reply(
            "# 调研结论\n\n⚠ 注意：当前接口没有配置 timeout 重试策略。\n"
        )
        is None
    )
    assert (
        ee.detect_external_error_reply(
            '{"verdict":"passed","fixed_gap":"","attention":"请核对 timeout 配置"}'
        )
        is None
    )

    # _probe_account_session must not report ok=True when the CLI streams an error chunk.
    current_client: Any = None

    class _FakeProbeConn:
        async def initialize(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(protocol_version=acp.PROTOCOL_VERSION)

        async def new_session(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(session_id="probe-err")

        async def prompt(self, **_kwargs: Any) -> None:
            await current_client.session_update(
                "probe-err",
                AgentMessageChunk(
                    session_update="agent_message_chunk",
                    content=TextContentBlock(
                        type="text",
                        text="⚠ failed to construct executor: plan model not specified; you must specify a valid model",
                    ),
                ),
            )

    @asynccontextmanager
    async def _fake_spawn(spawn_client: Any, *_args: Any, **_kwargs: Any):
        nonlocal current_client
        current_client = spawn_client
        yield _FakeProbeConn(), SimpleNamespace(pid=1, returncode=0)

    monkeypatch.setattr(acp, "spawn_agent_process", _fake_spawn)
    ok, _models, err_text, _catalog = await ee._probe_account_session("agy", ["acp"], {})
    assert ok is False
    assert "plan model not specified" in err_text


def test_prompt_polish_can_opt_in_to_isolated_external_text(ee_env, monkeypatch):
    from octop.infra.organization import personal_acp

    ee.set_external_execution_engine(ee_env["settings_repo"], "codex")
    run = AsyncMock(return_value="<think>omitted</think>改写后的提示词")
    monkeypatch.setattr(personal_acp, "run_external", run)
    client = ee_env["client"]
    body = {"kind": "chat.prompt", "text": "我的草稿"}
    assert client.post("/api/text/assist", json=body).status_code == 409
    body["allow_external"] = True
    assert (
        client.post("/api/text/assist", json={**body, "kind": "chat.thread_title"}).status_code
        == 409
    )
    response = client.post("/api/text/assist", json=body)
    assert response.json() == {"text": "改写后的提示词"}
    run.assert_awaited_once()
    assert run.await_args.args[1] == "codex"
    assert "我的草稿" in run.await_args.args[2]


def test_automatic_completion_never_starts_external_runner(ee_env, monkeypatch):
    from octop.infra.organization import personal_acp

    ee.set_external_execution_engine(ee_env["settings_repo"], "codex")
    run = AsyncMock()
    monkeypatch.setattr(personal_acp, "run_external", run)
    response = ee_env["client"].post(
        "/api/text/assist", json={"kind": "chat.completion", "text": "检查", "allow_external": True}
    )
    assert response.json() == {"text": ""}
    run.assert_not_awaited()


def test_pi_engine_switch_and_probe_use_pi_catalog(
    ee_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    client = ee_env["client"]
    settings = ee_env["settings_repo"]
    settings.set_active_model("local", "old")
    monkeypatch.setattr(ee, "_missing_binary", lambda **kw: None)
    snapshot = client.get("/api/execution-engine").json()
    agents = {agent["runner"]: agent for agent in snapshot["external_agents"]}
    assert set(agents) == {"antigravity", "codex", "pi"}
    assert agents["pi"]["label"] == "Pi"
    assert "/login" in " ".join(agents["pi"]["login_steps"])
    assert "codex" not in " ".join(ee.external_agent_login_steps("pi", locale="en"))
    assert ee.get_execution_engine(settings).kind == "model"
    probe = ee.ExternalAgentProbeResult(
        runner="pi",
        label="Pi",
        status="ready",
        binary_found=True,
        protocol_ok=True,
        account_checked=True,
        account_ok=True,
        available_models=["local/code"],
        default_model="local/code",
        model_options=[{"id": "local/code", "name": "Code"}],
        thought_level_options=[{"id": "high", "name": "High"}],
    )
    monkeypatch.setattr(ee_router, "probe_external_agent", AsyncMock(return_value=probe))
    assert client.post("/api/execution-engine/external-agents/pi/probe").json()["ready"]
    assert ee.load_external_agent_catalog(settings, "pi")["default_model"] == "local/code"
    assert ee.load_external_agent_catalog(settings, "codex")["available_models"] == []
    body = {
        "kind": "external_agent",
        "runner": "pi",
        "model": "local/code",
        "thought_level": "high",
    }
    response = client.put("/api/execution-engine", json=body)
    assert response.status_code == 200 and response.json()["label"] == "Pi"
    assert ee.active_external_runner(settings) == "pi"
    assert ee.get_execution_engine(settings).thought_level == "high"
    ee.set_external_execution_engine(settings, "codex")
    assert ee.get_execution_engine(settings).model == ""
    assert settings.get_active_model() == ("local", "old")
    ee_env["user_repo"].create(
        username="another", password_hash="hash", role="user", display_name="User"
    )
    assert client.put("/api/execution-engine", json=body).status_code == 403


def test_pi_cli_version_and_catalog_retain_provider_ids(monkeypatch: pytest.MonkeyPatch) -> None:
    import subprocess

    names = []
    monkeypatch.setattr(ee, "_which", lambda name, env: names.append(name) or name)
    monkeypatch.setattr(subprocess, "run", lambda *a, **kw: SimpleNamespace(stdout="1.10.0\n"))
    assert ee._read_cli_version("pi", {}) == "1.10.0"
    assert names == ["pi"]
    items = [{"modelId": f"host-{i}/code"} for i in range(40)]
    session = SimpleNamespace(
        models=SimpleNamespace(current_model_id="host-39/code", available_models=items)
    )
    catalog = ee._extract_session_catalog(session)
    assert catalog["default_model"] in catalog["available_models"]
    assert "host-0/code" in catalog["available_models"]
