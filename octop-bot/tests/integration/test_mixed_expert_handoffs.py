"""A private chief turn with no provider, two managed experts, and isolated histories."""

import asyncio
import json
from urllib.parse import urlsplit

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.agents.settings.execution_engine import set_external_execution_engine
from octop.infra.organization import execution, expert_sessions
from octop.infra.organization.personal_experts import assigned_expert, personal_experts
from octop.infra.run_control import ControlError
from octop.infra.run_control.contracts import ExecutionBinding
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import auth_header, bootstrap_admin

REQUEST = "虚构餐券两张，每人限领一张，三人同时抢。请开发专家和检查专家分头把关，最后汇总。"
ANSWERS = {"codex": "用事务锁防止超发", "antigravity": "核对两人成功一人失败"}


@pytest.fixture
async def mixed(tmp_path, monkeypatch):
    home = tmp_path / "home"
    for key in ("HOME", "USERPROFILE", "OCTOP_HOME"):
        monkeypatch.setenv(key, str(home))
    monkeypatch.setenv("OCTOP_DISABLE_EXTERNAL_ACP_PROBE", "1")
    monkeypatch.setenv("OCTOP_IN_CONTAINER", "0")
    write_octop_config(home, bind_host="127.0.0.1")
    async with octop_client(home, patch_llm=False) as (client, server):
        await bootstrap_admin(client, home)
        auth = await auth_header(client)
        manager = server.app_runtime.agent_registry
        set_external_execution_engine(
            server.services.settings_repo, "antigravity", activated_by=None
        )
        chief = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
        owner = manager.get_row(chief).user_id
        tid = server.app_runtime.gateway.thread_registry.create_thread(
            agent_id=chief, user_id=owner, channel_type="dashboard", session_key="private"
        )
        set_external_execution_engine(server.services.settings_repo, "codex", activated_by=owner)
        await manager.on_execution_engine_changed()
        repo = server.services.agent_repo
        for row in repo.list_by_user(owner):
            if row.agent_id != chief:
                repo.set_enabled(row.agent_id, False)
        runners = manager.acp_settings.load_runners(owner)
        for runner in ANSWERS:
            runners[runner]["enabled"] = True
        manager.acp_settings.save_runners(owner, runners)
        for runner, name in (("codex", "开发专家"), ("antigravity", "检查专家")):
            work = tmp_path / runner
            work.mkdir()
            response = await client.post(
                "/api/managed-agents",
                headers=auth,
                json={"name": name, "runner": runner, "workspace_dir": str(work)},
            )
            response.raise_for_status()
        yield client, server, auth, manager, chief, owner, tid


@pytest.mark.parametrize("failure", [False, True])
async def test_private_mcp_delegates_in_parallel_and_reports_back(mixed, failure, monkeypatch):
    client, _, auth, manager, chief, owner, tid = mixed
    tasks = manager.personal_tasks
    entered, calls = set(), []
    both = asyncio.Event()

    async def external(db, runner, prompt, simple, assignment, cancel):
        assert cancel.workspace is None
        sid = cancel.expert_thread_id
        calls.append((runner, sid))
        cancel.record(
            ExecutionBinding(
                runner=runner,
                model="test",
                assignment=assignment,
                session_id=sid or f"acp-{len(calls)}",
            )
        )
        if sid:
            assert sid.startswith("thr_") and REQUEST in prompt
            assert assignment == {"codex": "给防超发方案", "antigravity": "给验证要点"}[runner]
            entered.add(runner)
            if entered == set(ANSWERS):
                both.set()
            await asyncio.wait_for(both.wait(), 5)
            if failure and runner == "antigravity":
                raise ControlError("external_region_unsupported")
            return ANSWERS[runner]
        assert runner == "codex"
        data = json.loads(prompt.splitlines()[-1])
        if "experts" in data:
            slots = {r["name"]: r["expert"] for r in data["experts"]}
            return json.dumps(
                {
                    "tasks": [
                        {"role": "executor", "expert": slots["开发专家"], "task": "给防超发方案"},
                        {"role": "checker", "expert": slots["检查专家"], "task": "给验证要点"},
                    ]
                }
            )
        assert all(answer in prompt for answer in ANSWERS.values())
        return "两份结果都已核对"

    monkeypatch.setattr(execution, "run_external", external)
    monkeypatch.setattr(expert_sessions, "run_external", external)
    req = manager._prepare_stream_request(
        chief,
        {
            "agent_id": chief,
            "user": str(owner),
            "thread_id": tid,
            "configurable": {
                "locale": "zh",
                "octop_bot_browser": True,
                "personal_request": {"text": REQUEST, "message_id": "mix"},
            },
        },
    )
    await attach_managed_turn(manager, chief, req)
    url = urlsplit(req["configurable"]["acp_mcp_servers"]["octop-agents"]["url"])
    with bind_chief_turn(chief, tid, req):
        rpc = await client.post(
            f"{url.path}?{url.query}",
            json={
                "id": 1,
                "jsonrpc": "2.0",
                "method": "tools/call",
                "params": {"name": "octop_bot_delegate", "arguments": {}},
            },
        )
        body = json.loads(rpc.json()["result"]["content"][0]["text"])
        assert body["accepted"] and body["count"] == 1
    org = tasks.runs.org
    [card] = tasks.personal_progress(owner, tid)
    snap = await asyncio.wait_for(org.drain(org.principal(owner), card.run_id), 15)
    assert snap.status == ("failed" if failure else "completed")
    [card] = tasks.personal_progress(owner, tid)
    assert card.external_runners == ["codex", "antigravity"]
    assert [runner for runner, sid in calls if not sid] == ["codex"] * (1 if failure else 2)
    experts = [s for s in card.execution_steps if s.expert_name]
    assert {s.expert_name: s.runner for s in experts} == {
        "开发专家": "codex",
        "检查专家": "antigravity",
    }
    assert len({tid, *(s.session_id for s in experts)}) == 3

    async def history(agent, thread):
        resp = await client.get(f"/api/agents/{agent}/threads/{thread}/history", headers=auth)
        resp.raise_for_status()
        return resp.json()["messages"]

    for step in experts:
        messages = await history(step.agent, step.session_id)
        assert [m["role"] for m in messages] == ["user", "assistant"]
        if failure and step.runner == "antigravity":
            assert step.error == "external_region_unsupported"
        else:
            assert messages[1]["content"][0]["text"] == ANSWERS[step.runner]
    [report] = await history(chief, tid)
    text = report["content"][0]["text"]
    if failure:
        assert ANSWERS["codex"] in text and ANSWERS["antigravity"] not in text
        assert "地区" in text or "region" in text.lower()
    else:
        assert text == "两份结果都已核对"


async def test_managed_experts_require_unchanged_account_and_private_text_mode(mixed):
    _, server, _, manager, _, owner, _ = mixed
    db = server.services.db
    assert not personal_experts(db, owner)
    refs = personal_experts(db, owner, bound=True)
    original = next(r for r in refs if r.runner == "antigravity")
    runners = manager.acp_settings.load_runners(owner)
    runners["antigravity"]["enabled"] = False
    manager.acp_settings.save_runners(owner, runners)
    assert [r.runner for r in personal_experts(db, owner, bound=True)] == ["codex"]
    with pytest.raises(ControlError, match="expert_unavailable"):
        assigned_expert(db, owner, original)
