"""Thread-scoped HITL bypass policy."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from langgraph.errors import GraphRecursionError
from octop_harness.security.models import SecurityPolicy

from octop.config import OctopConfig
from octop.infra.agents.manager import AgentManager
from octop.infra.agents.security.hitl_session import (
    HitlSessionPolicy,
    HitlSessionPolicyStore,
    apply_session_bypass,
    current_hitl_thread_id,
    ephemeral_hitl_policy,
    hitl_thread_scope,
    parse_hitl_session_policy,
    thread_id_from_interrupt_request,
    thread_id_from_request,
)
from octop.infra.gateway.hitl.coordinator import (
    HitlChannelCoordinator,
    HitlStreamContext,
    approve_decisions_if_allowed,
    iter_with_session_auto_approve,
    pending_hitl_payload,
)


@pytest.fixture
def manager(tmp_path: Path) -> AgentManager:
    from octop.infra.db.migrate import run_migrations
    from octop.infra.db.pool import SqlitePool
    from octop.infra.db.services import build_shared_services
    from octop.infra.utils.paths import PathLayout

    paths = PathLayout(tmp_path / ".octop")
    paths.ensure_root()
    db = SqlitePool(paths.db)
    run_migrations(db)
    services = build_shared_services(db=db, paths=paths, config=OctopConfig())
    return AgentManager(repos=services.repos, paths=services.paths)


def test_parse_modes() -> None:
    assert parse_hitl_session_policy(None).mode == "ask"
    assert parse_hitl_session_policy('{"mode":"allow_all"}').mode == "allow_all"
    policy = parse_hitl_session_policy({"mode": "allow_tools", "tools": ["execute"]})
    assert policy == HitlSessionPolicy(mode="allow_tools", tools=("execute",))
    assert parse_hitl_session_policy({"mode": "allow_tools", "tools": []}).mode == "ask"


def test_allows_never_skips_ask_user() -> None:
    policy = HitlSessionPolicy(mode="allow_all")
    assert policy.allows("execute")
    assert not policy.allows("ask_user_question")
    tools = HitlSessionPolicy(mode="allow_tools", tools=("execute",))
    assert tools.allows("execute")
    assert not tools.allows("write_file")


@pytest.mark.parametrize("writes", [40, 200, 201])
async def test_long_allowed_turn_finishes_or_surfaces_the_first_excess_card(writes: int) -> None:
    store = HitlSessionPolicyStore()
    store.set("t", HitlSessionPolicy(mode="allow_all"))
    resumed = 0

    async def stream(decisions: list[dict[str, Any]]):
        nonlocal resumed
        if decisions:
            assert decisions == [{"type": "approve"}]
            resumed += 1
        if resumed == writes:
            yield {"type": "token", "content": "done"}
        else:
            yield {
                "type": "hitl_required",
                "request": {"action_requests": [{"name": f"Write {resumed + 1}.txt"}]},
            }

    events = [
        event
        async for event in iter_with_session_auto_approve(
            stream([]), thread_id="t", policies=store, resume=stream
        )
    ]
    assert resumed == min(writes, 200)
    if writes <= 200:
        assert events == [{"type": "token", "content": "done"}]
    else:
        assert len(events) == 1 and events[0]["type"] == "hitl_required"
        assert events[0]["request"]["action_requests"] == [{"name": "Write 201.txt"}]
        assert approve_decisions_if_allowed(store, "t", events[0]) is None
        _assert_explicit_card(events[0]["request"])


def _assert_explicit_card(request: dict[str, Any]) -> None:
    coordinator = HitlChannelCoordinator()
    coordinator.register_from_request(
        request,
        ctx=HitlStreamContext(
            thread_id="t", agent_id="a", user_id=1, session_key="s", channel_type="dashboard"
        ),
    )
    assert request["action_requests"][0]["requires_explicit_approval"] is True
    restored = pending_hitl_payload(coordinator.store, thread_id="t", agent_id="a", user_id=1)
    assert restored and restored["action_requests"][0]["requires_explicit_approval"] is True


@pytest.mark.parametrize(
    "description", ["command guard", "命令护栏", "private bot approval", "隐私 Bot 授权"]
)
def test_security_card_is_marked_for_explicit_review_on_stream_and_reload(description: str) -> None:
    request = {"action_requests": [{"name": "execute", "description": description}]}
    _assert_explicit_card(request)


@pytest.mark.parametrize(
    ("progress", "error"),
    [
        ("token", RuntimeError("model failed")),
        ("tool_result", ConnectionError("lost connection")),
        (None, TimeoutError("no response")),
        (None, GraphRecursionError("limit reached")),
    ],
)
async def test_failure_after_approval_is_not_replaced_by_the_old_card(
    progress: str | None, error: Exception
) -> None:
    store = HitlSessionPolicyStore()
    store.set("t", HitlSessionPolicy(mode="allow_all"))

    async def first():
        yield {"type": "hitl_required", "request": {"action_requests": [{"name": "execute"}]}}

    async def resume(decisions: list[dict[str, Any]]):
        assert decisions == [{"type": "approve"}]
        if progress:
            yield {"type": progress}
        raise error

    seen = []
    with pytest.raises(type(error)) as failure:
        async for event in iter_with_session_auto_approve(
            first(), thread_id="t", policies=store, resume=resume
        ):
            seen.append(event["type"])
    assert failure.value is error
    assert seen == ([progress] if progress else [])


def test_without_tools_returns_ask_when_empty() -> None:
    policy = HitlSessionPolicy(mode="allow_tools", tools=("execute", "write_file"))
    assert policy.without_tools(["write_file"]).tools == ("execute",)
    assert policy.without_tools(["execute", "write_file"]).mode == "ask"


def test_thread_id_from_request() -> None:
    assert thread_id_from_request({"thread_id": " thr_1 "}) == "thr_1"
    assert thread_id_from_request({"configurable": {"thread_id": "thr_2"}}) == "thr_2"
    assert thread_id_from_request({}) is None


def test_thread_id_from_interrupt_request_reads_runtime_config() -> None:
    assert current_hitl_thread_id() is None
    req = SimpleNamespace(runtime=SimpleNamespace(config={"configurable": {"thread_id": "thr_lg"}}))
    assert thread_id_from_interrupt_request(req) == "thr_lg"
    with hitl_thread_scope("thr_bound"):
        assert thread_id_from_interrupt_request(req) == "thr_bound"


def test_thread_id_from_interrupt_request_reads_langgraph_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import langgraph.config as lg_config

    monkeypatch.setattr(
        lg_config,
        "get_config",
        lambda: {"configurable": {"thread_id": "thr_cfg"}},
    )
    assert current_hitl_thread_id() is None
    assert thread_id_from_interrupt_request(None) == "thr_cfg"


def test_current_thread_id_is_unbound_outside_scope() -> None:
    assert current_hitl_thread_id() is None
    with hitl_thread_scope("thr_1"):
        assert current_hitl_thread_id() == "thr_1"
    assert current_hitl_thread_id() is None


def test_wrap_skips_when_thread_allows_all() -> None:
    store = HitlSessionPolicyStore()
    store.set("thr_1", HitlSessionPolicy(mode="allow_all"))
    wrapped = apply_session_bypass({"execute": {}, "ask_user_question": {}}, store)
    assert wrapped is not None
    assert "when" not in wrapped["ask_user_question"]
    with hitl_thread_scope("thr_1"):
        assert wrapped["execute"]["when"](None) is False
    with hitl_thread_scope("other"):
        assert wrapped["execute"]["when"](None) is True


def test_wrap_skips_execute_from_langgraph_config_without_scope() -> None:
    store = HitlSessionPolicyStore()
    store.set("thr_1", HitlSessionPolicy(mode="allow_all"))
    wrapped = apply_session_bypass({"execute": {}}, store)
    assert wrapped is not None
    assert current_hitl_thread_id() is None
    req = SimpleNamespace(runtime=SimpleNamespace(config={"configurable": {"thread_id": "thr_1"}}))
    assert wrapped["execute"]["when"](req) is False
    other = SimpleNamespace(
        runtime=SimpleNamespace(config={"configurable": {"thread_id": "other"}})
    )
    assert wrapped["execute"]["when"](other) is True


def test_wrap_respects_original_when() -> None:
    store = HitlSessionPolicyStore()
    store.set("thr_1", HitlSessionPolicy(mode="ask"))
    wrapped = apply_session_bypass(
        {"write_file": {"when": lambda _req: False}},
        store,
    )
    assert wrapped is not None
    with hitl_thread_scope("thr_1"):
        assert wrapped["write_file"]["when"](None) is False


def test_store_set_persists_once() -> None:
    repo = MagicMock()
    store = HitlSessionPolicyStore(repo)
    store.set("thr_1", {"mode": "allow_tools", "tools": ["bash"]})
    repo.update_composer.assert_called_once_with(
        "thr_1", hitl_policy='{"mode": "allow_tools", "tools": ["bash"]}'
    )
    assert store.get("thr_1").allows("bash")
    repo.get.assert_not_called()


@pytest.mark.asyncio
async def test_resume_hitl_binds_thread_scope() -> None:
    seen: list[str | None] = []

    async def fake_resume(agent_id: str, thread_id: str, decisions: list[dict[str, Any]]) -> Any:
        seen.append(current_hitl_thread_id())
        if False:
            yield {}

    manager = AgentManager.__new__(AgentManager)
    manager._harness_manager = SimpleNamespace(resume_hitl=fake_resume)
    manager._history_backfills = {}
    manager._reclaim_pending = set()
    manager._reclaim_holds = {}
    manager._reclaim_task = None
    manager._reclaim_wake = None
    manager._invocation_waiters = {}
    manager._active_invocations = {}
    manager._thread_execution_locks = {}
    manager._bootstrap_graph_refresh_pending = set()

    chunks = [item async for item in manager.resume_hitl("agt", "thr_live", [{"type": "approve"}])]
    assert chunks == []
    assert seen == ["thr_live"]
    assert current_hitl_thread_id() is None


def test_build_harness_config_skips_interrupt_for_allowed_thread(
    manager: AgentManager,
) -> None:
    from tests.unit.agents.test_agent_manager import _row, _seed_test_provider

    _seed_test_provider(manager)
    manager._security.save(
        SecurityPolicy.from_dict({"hitl": {"enabled": True, "tools": ["write_file"]}})
    )
    store = HitlSessionPolicyStore()
    store.set("thr_1", HitlSessionPolicy(mode="allow_all"))
    manager.set_hitl_session_store(store)
    cfg = manager._build_harness_config(_row())
    assert cfg.interrupt_on is not None
    write_cfg = cfg.interrupt_on["write_file"]
    assert callable(write_cfg.get("when"))
    with hitl_thread_scope("thr_1"):
        assert write_cfg["when"](None) is False
    with hitl_thread_scope("other"):
        assert write_cfg["when"](None) is True


def test_chief_delete_still_needs_approval_after_registration_and_rebuild(
    manager: AgentManager,
) -> None:
    from octop_harness.config import HarnessAgentConfig

    policy = manager._security.harness_policy()
    ordinary = HarnessAgentConfig(name="ordinary")
    assert not (policy.apply_to_config(ordinary).interrupt_on or {}).get("octop_bot_delete")
    chief = HarnessAgentConfig(name="chief", interrupt_on={"octop_bot_delete": True})
    registered = policy.apply_to_config(chief)
    assert (registered.interrupt_on or {}).get("octop_bot_delete") is True
    manager._security.save({"hitl": {"enabled": True, "tools": ["write_file"]}})
    rebuilt = manager._security.harness_policy().apply_to_config(registered)
    assert rebuilt.interrupt_on and rebuilt.interrupt_on["octop_bot_delete"] is True
    assert "write_file" in rebuilt.interrupt_on
    store = HitlSessionPolicyStore()
    store.set("t", HitlSessionPolicy(mode="allow_all"))
    chunk = {
        "type": "hitl_required",
        "request": {"action_requests": [{"name": "octop_bot_delete"}]},
    }
    assert approve_decisions_if_allowed(store, "t", chunk) is None


def test_ephemeral_allow_all_does_not_persist() -> None:
    repo = MagicMock()
    repo.get.return_value = SimpleNamespace(hitl_policy=None)
    store = HitlSessionPolicyStore(repo)
    store.get("thr_1")
    with ephemeral_hitl_policy(store, "thr_1", {"mode": "allow_all"}):
        assert store.allows("thr_1", "bash")
    assert store.allows("thr_1", "bash") is False
    repo.update_composer.assert_not_called()


@pytest.mark.parametrize("decisions", [[], "reject", ["reject"]])
def test_invalid_or_restrictive_review_config_never_auto_approves(decisions):
    policies = HitlSessionPolicyStore()
    policies.set("t", HitlSessionPolicy(mode="allow_all"))
    request = {
        "action_requests": [{"name": "execute"}],
        "review_configs": [{"action_name": "execute", "allowed_decisions": decisions}],
    }
    chunk = {"type": "hitl_required", "request": request}
    assert approve_decisions_if_allowed(policies, "t", chunk) is None
    _assert_explicit_card(request)
