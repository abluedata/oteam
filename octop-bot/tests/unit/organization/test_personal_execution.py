"""Exercise private routing through HTTP, persistence, and the actual dispatcher."""

import json
import os
import time

import pytest
from tests.unit.organization import test_message_links as links

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.organization.goals import NewGoal
from octop.infra.run_control import ControlError

requires_live_agents = pytest.mark.skipif(
    os.name != "posix"
    or os.getenv("OTEAM_PERSONAL_LIVE") != "1"
    or not os.getenv("OTEAM_PERSONAL_LIVE_HOME"),
    reason="requires opt-in to the configured local agents and POSIX process groups",
)
env = links.env
personal_chat = links.personal_chat
PERSONAL = links.PERSONAL
URL = "/api/organization/chat-coordination"
CASE = {
    "source_id": "chief-thread",
    "command_id": "demo",
    "instruction": "虚构演练。周五拟发布，18 个测试用例中 16 个通过，登录超时和导出乱码两个失败，尚未回归。请分别整理发布风险和修复复测计划，最后合并为 180 字以内的中文发布建议。不要执行任何操作。",
    "execution": {
        "collaboration": "team",
        "mode": "auto",
        "allowed_runners": ["antigravity", "codex"],
    },
}
SPLIT = '{"ai-executor":"制定复测计划","ai-checker":"判断风险"}'


def collect(fixture, request=CASE):
    client, runs, _, users = fixture
    response = client.post(URL, json=request)
    assert response.status_code == 200, response.text
    rid = response.json()["run_id"]
    snap = client.portal.call(runs.org.drain, runs.org.principal(users["xiaoli"]), rid)
    card = next(c for c in client.get(PERSONAL).json()["items"] if c["run_id"] == rid)
    return snap, card


def test_requested_split_verifies_separate_worker_inputs_and_merged_delivery(personal_chat):
    client, runs, _, _ = personal_chat
    seen = {}

    async def executor(goal, node, prompt, write, cancel):
        seen[node.node_id] = (node.agent, json.loads(prompt))
        return {
            "decompose": SPLIT,
            "draft-0": "先修复",
            "draft-1": "有风险",
            "synthesis": "暂缓发布",
        }[node.node_id]

    runs.org.executor = executor
    data = {**CASE, "execution": {"mode": "direct", "collaboration": "team"}}
    snap, card = collect(personal_chat, data)
    assert {k: v[0] for k, v in seen.items()} == {
        "decompose": "ai-planner",
        "draft-0": "ai-executor",
        "draft-1": "ai-checker",
        "synthesis": "ai-planner",
    }
    assert seen["draft-0"][1]["assigned_deliverable"] == "制定复测计划"
    assert seen["draft-1"][1]["assigned_deliverable"] == "判断风险"
    assert seen["draft-1"][1]["previous"] == []
    assert seen["synthesis"][1]["previous"] == ["先修复", "有风险"]
    assert snap.status == "completed" and not snap.confirmations and not card["pending"]
    assert card["strategy"] == "partition" and card["result_excerpt"] == "暂缓发布"
    assert (
        client.post(URL, json={**CASE, "execution": {"collaboration": "single"}}).status_code >= 400
    )


def test_invalid_split_cannot_be_published(personal_chat):
    async def executor(*args):
        return '{"ai-executor":"one","ai-checker":"one","tools":["shell"]}'

    personal_chat[1].org.executor = executor
    snap, card = collect(personal_chat, {**CASE, "execution": {"collaboration": "team"}})
    assert snap.status == "failed" and snap.steps[-1].evidence == "invalid_decomposition"
    assert not card["result_excerpt"] and len(snap.steps) == 1


def test_external_is_explicit_scoped_and_policy_gated(personal_chat, monkeypatch):
    client, _, _, _ = personal_chat
    monkeypatch.delenv("OCTOP_DESKTOP_MODE", raising=False)
    monkeypatch.delenv("OCTOP_CLIENT_MODE", raising=False)
    assert client.post(URL, json=CASE).status_code == 403
    for options in (
        {"mode": "codex", "allowed_runners": ["antigravity"]},
        {"mode": "sh"},
        {"mode": "direct", "cwd": "."},
        {"allowed_runners": ["codex", "codex"]},
    ):
        assert client.post(URL, json={**CASE, "execution": options}).status_code == 422
    with pytest.raises(ValueError):
        NewGoal(command_id="inject", intent={"goal": "test"}, execution=CASE["execution"])
    assert not client.get(PERSONAL).json()["items"]


def test_unconfirmed_shutdown_never_completes(personal_chat):
    async def executor(*args):
        raise ControlError("external_exit_unconfirmed")

    personal_chat[1].org.executor = executor
    snap, card = collect(personal_chat, {**CASE, "execution": {}})
    assert snap.status == "stop_unconfirmed" and not card["result_excerpt"]


@pytest.mark.live
@requires_live_agents
def test_live_external_collaboration(personal_chat, monkeypatch, tmp_path):
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "oteam"))
    monkeypatch.setenv("HOME", os.environ["OTEAM_PERSONAL_LIVE_HOME"])
    _, _, db, _ = personal_chat
    # Only the private sqlite fixture is changed.
    ee.set_multi_user_external_agents_allowed(SettingsRepo(db), True)
    start = time.monotonic()
    request = {
        **CASE,
        "instruction": CASE["instruction"]
        + "请让 Codex 独立核查风险，让 Antigravity 制定复测计划。",
        "execution": {**CASE["execution"], "collaboration": "team"},
    }
    snap, card = collect(personal_chat, request)
    print("elapsed", round(time.monotonic() - start, 1), "status", snap.status, flush=True)
    for step in snap.steps:
        print(step.node_id, step.status, step.evidence, flush=True)
    print(
        "bindings",
        [(s["runner"], s["model"], s["effort"]) for s in card.get("execution_steps", [])],
        flush=True,
    )
    print("result", card["result_excerpt"], flush=True)
    assert snap.status == "completed" and not snap.confirmations
    steps = card["execution_steps"]
    assert 4 <= len(steps) <= 10
    assert len({s["session_id"] for s in steps}) == len(steps)
    assert steps[0]["node"] == "decompose" and any(s["node"] == "synthesis" for s in steps)
    assert {s["runner"] for s in steps} == {"antigravity", "codex"}
    assert all(s["model"] for s in steps) and "登录" in card["result_excerpt"]
    assert len(card["result_excerpt"]) <= 180 and "导出" in card["result_excerpt"]


def test_length_in_text_does_not_reject_or_truncate_the_actual_delivery(personal_chat):
    async def executor(goal, node, *args):
        return (
            SPLIT
            if node.node_id == "decompose"
            else "冗长的过程" * 150
            if node.node_id == "synthesis"
            else "材料"
        )

    personal_chat[1].org.executor = executor
    snap, card = collect(personal_chat, {**CASE, "execution": {"collaboration": "team"}})
    assert snap.status == "completed"
    assert card["result_excerpt"].endswith("…") and len(card["result_excerpt"]) <= 600
    assert any(m.text == "冗长的过程" * 150 for m in snap.messages)


def steer(fixture, kind):
    from octop.infra.run_control import Command

    client, runs, _, users = fixture
    org = runs.org
    response = client.post(
        URL,
        json={
            **CASE,
            "instruction": "虚构测试。请给三个虚构的团建活动起名字，仅生成文本。",
            "execution": {
                "mode": "antigravity" if kind == "stop" else "codex",
                "collaboration": "single",
            },
        },
    )
    assert response.status_code == 200, response.text
    card = response.json()
    actor = org.principal(users["xiaoli"])
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        active = client.get(PERSONAL).json()["items"][0]
        if any(step["session_id"] for step in active.get("execution_steps", [])):
            break
        assert active["status"] in {"accepted", "running"}, active
        time.sleep(0.05)
    else:
        pytest.fail("external session did not bind")
    time.sleep(0.35)
    started = time.monotonic()
    client.portal.call(
        org.submit,
        actor,
        Command(
            command_id="steer",
            kind=kind,
            text="改变要求。放弃原任务，只输出两个汉字 蓝鲸，不加标点。"
            if kind == "append"
            else "",
            target_type="team_task",
            target_id=card["group_id"],
            run_id=card["run_id"],
            generation=card["generation"],
            requirements_version=card["requirements_version"],
        ),
    )
    snap = client.portal.call(org.drain, actor, card["run_id"])
    result = client.get(PERSONAL).json()["items"][0]
    print(
        kind,
        snap.status,
        round(time.monotonic() - started, 1),
        [(s.node_id, s.status, s.requirements_version) for s in snap.steps],
        result["result_excerpt"],
    )
    assert snap.steps[0].status == "cancelled" and not snap.confirmations
    if kind == "stop":
        assert snap.status == "stopped" and not result["result_excerpt"]
    else:
        assert snap.status == "completed" and result["result_excerpt"] == "蓝鲸"
        assert snap.requirements_version == 2 and len(result["execution_steps"]) == 1
        assert snap.steps[0].execution.session_id != result["execution_steps"][0]["session_id"]


@pytest.mark.live
@pytest.mark.parametrize("kind", ["stop", "append"])
@requires_live_agents
def test_live_steering(personal_chat, monkeypatch, tmp_path, kind):
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "oteam"))
    monkeypatch.setenv("HOME", os.environ["OTEAM_PERSONAL_LIVE_HOME"])
    ee.set_multi_user_external_agents_allowed(SettingsRepo(personal_chat[2]), True)
    steer(personal_chat, kind)


@pytest.mark.parametrize("kind", ["stop", "append"])
def test_steering_ends_previous_external_turn(personal_chat, monkeypatch, kind):
    import asyncio

    from octop.infra.organization import execution
    from octop.infra.run_control.contracts import ExecutionBinding

    ee.set_multi_user_external_agents_allowed(SettingsRepo(personal_chat[2]), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    prompts = []

    async def turn(db, runner, prompt, simple, assignment, cancel):
        prompts.append(prompt)
        cancel.record(ExecutionBinding(runner=runner, model="test", session_id=str(len(prompts))))
        if len(prompts) == 1:
            for _ in range(100):
                if cancel.is_set():
                    raise asyncio.CancelledError
                await asyncio.sleep(0.01)
            return "obsolete"
        assert "蓝鲸" in prompt and "obsolete" not in prompt
        return "蓝鲸"

    monkeypatch.setattr(execution, "run_external", turn)
    steer(personal_chat, kind)


def test_automatic_choice_never_expands_authorization(monkeypatch):
    from octop.infra.organization import personal_routing as route

    opts = route.TaskOptions.model_validate(CASE["execution"])
    monkeypatch.setattr(route, "available", lambda runner: True)
    assert route.select_runner(opts) == "antigravity"
    assert route.select_runner(opts, "codex") == "codex"
    assert route.select_runner(route.TaskOptions()) == "direct"
    assert route.select_runner(route.TaskOptions(mode="antigravity")) == "antigravity"
    monkeypatch.setattr(route, "available", lambda runner: runner == "codex")
    assert route.select_runner(opts) == "codex"
    with pytest.raises(ControlError, match="external_unavailable"):
        route.select_runner(route.TaskOptions(mode="antigravity"))
    with pytest.raises(ControlError, match="external_unavailable"):
        route.select_runner(opts, "antigravity")
    assert route.select_model(["large", "mini"], "large", simple=True) == "mini"
    assert route.select_model(["large", "mini"], "large", simple=False) == "large"
    assert (
        route.select_model(["gemini-pro", "gemini-flash"], "gemini-pro", simple=True)
        == "gemini-flash"
    )
    with pytest.raises(ControlError, match="model_unavailable"):
        route.select_model(["orchestrator"], "absent", simple=True)


@pytest.mark.parametrize(
    "text", ["整理发布风险和复测计划", "请分别评估并制定方案", "请校对内容", "分析 Python 代码"]
)
def test_planning_and_runner_are_independent_of_request_text(personal_chat, monkeypatch, text):
    from types import SimpleNamespace

    from octop.infra.organization import execution

    ee.set_multi_user_external_agents_allowed(SettingsRepo(personal_chat[2]), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    monkeypatch.setattr(execution, "consultations", lambda *a: [SimpleNamespace(delta="参考回复")])
    seen = []

    async def run(db, runner, prompt, simple, assignment, cancel):
        seen.append((runner, json.loads(prompt.splitlines()[-1])))
        return "结果"

    monkeypatch.setattr(execution, "run_external", run)
    options = {**CASE["execution"], "collaboration": "single"}
    snap, card = collect(personal_chat, {**CASE, "instruction": text, "execution": options})
    assert snap.status == "completed"
    assert [s["agent"] for s in card["execution_steps"]] == ["ai-executor"]
    ((runner, data),) = seen
    assert runner == "antigravity"
    assert data["consultation"] == ["参考回复"] and data["goal"] == text


def test_direct_stays_on_internal_api_and_records_model(personal_chat, monkeypatch):
    import io

    from octop.infra.bot_groups import ai_team_domain as team

    _, runs, db, users = personal_chat
    team.save_llm_config(db, base_url="https://model.invalid", model="test-chat", api_key="test")
    ee.set_external_execution_engine(SettingsRepo(db), "antigravity")
    stream = b'data: {"choices":[{"delta":{"content":"finished"}}]}\n'
    monkeypatch.setattr("urllib.request.urlopen", lambda *args, **kwargs: io.BytesIO(stream))
    snap, card = collect(
        personal_chat,
        {
            "source_id": CASE["source_id"],
            "command_id": "direct",
            "instruction": "Draft a short greeting",
        },
    )
    assert snap.status == "completed" and card["result_excerpt"] == "finished"
    (step,) = card["execution_steps"]
    assert (step["runner"], step["model"], step["session_id"]) == ("direct", "test-chat", "")
    assert "external_runners" not in card
    client = personal_chat[0]
    client.portal.call(runs.org.revoke, users["xiaoli"], card["group_id"])
    (hidden,) = client.get(PERSONAL).json()["items"]
    assert not hidden.get("execution_steps") and hidden["result_excerpt"] is None


def test_auto_routing_uses_fresh_sessions_and_validated_assignments(personal_chat, monkeypatch):
    from octop.infra.organization import execution
    from octop.infra.run_control.contracts import ExecutionBinding

    _, _, db, _ = personal_chat
    ee.set_multi_user_external_agents_allowed(SettingsRepo(db), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    calls = []

    async def complete(db, runner, prompt, simple, assignment, cancel):
        calls.append((runner, assignment, json.loads(prompt.split("\n")[-1])))
        cancel.record(
            ExecutionBinding(
                runner=runner, assignment=assignment, model="unit", session_id=f"s{len(calls)}"
            )
        )
        if assignment:
            return {"制定复测计划": "复测", "判断风险": "延期"}[assignment]
        return SPLIT if len(calls) == 1 else "暂缓发布"

    monkeypatch.setattr(execution, "run_external", complete)
    snap, card = collect(personal_chat)
    assert snap.status == "completed"
    assert card["result_excerpt"] == "暂缓发布"
    assert [s["runner"] for s in card["execution_steps"]] == ["antigravity"] * 4
    assert {c[1] for c in calls[1:3]} == {"制定复测计划", "判断风险"}
    assert all(
        set(m) == {"goal", "changes", "assigned_deliverable", "previous"} for _, _, m in calls
    )
    assert calls[2][2]["previous"] == []
    assert calls[3][2]["previous"] == ["复测", "延期"]
    assert card["external_runners"] == ["antigravity", "codex"]
    assert len({s.execution.session_id for s in snap.steps if s.execution}) == 4


@pytest.mark.skipif(os.name != "nt", reason="requires Windows job objects")
async def test_private_worker_owns_and_stops_its_child_process():
    import asyncio
    import sys
    from contextlib import closing

    import psutil

    from octop.infra.organization.windows_job import WindowsJob

    script = (
        "import subprocess,sys,time;"
        "child=subprocess.Popen([sys.executable,'-I','-c','import time;time.sleep(20)']);"
        "print(child.pid,flush=True);time.sleep(20)"
    )
    with closing(WindowsJob()) as job:
        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-I",
            "-c",
            script,
            creationflags=job.flags,
            stdout=asyncio.subprocess.PIPE,
        )
        try:
            job.attach(proc.pid)
            assert proc.stdout is not None
            pid = int(await asyncio.wait_for(proc.stdout.readline(), 10))
            assert job.active() and psutil.pid_exists(pid)
        finally:
            if not job.active() and proc.returncode is None:
                proc.kill()
            await job.finish(proc)
        assert not job.active()
        assert not psutil.pid_exists(pid)


async def test_client_denies_permissions_and_ignores_thoughts():
    from acp.schema import AgentMessageChunk, AgentThoughtChunk, TextContentBlock

    from octop.infra.organization.personal_acp import TextClient

    client = TextClient()
    client.session_id = "s"
    content = TextContentBlock(type="text", text="hidden")
    await client.session_update(
        "s", AgentThoughtChunk(session_update="agent_thought_chunk", content=content)
    )
    assert not client.text
    await client.session_update(
        "foreign", AgentMessageChunk(session_update="agent_message_chunk", content=content)
    )
    assert not client.text and client.error == "external_protocol_error"
    assert (await client.request_permission()).outcome.outcome == "cancelled"
    assert client.error == "external_tool_blocked"


@pytest.mark.parametrize(
    "text",
    ["调整排序，控制在 80 字以内", "字数不限", "全文不超过100字", "材料中原有180字的标题"],
)
def test_length_mentions_do_not_change_output_protocol(personal_chat, monkeypatch, text):
    from octop.infra.organization import execution

    ee.set_multi_user_external_agents_allowed(SettingsRepo(personal_chat[2]), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    answer = '{"final":"结论","reason":"正文"}'

    async def run(db, runner, prompt, simple, assignment, cancel):
        assert json.loads(prompt.splitlines()[-1])["goal"] == text
        assert "最终交付总长上限" not in prompt
        return answer

    monkeypatch.setattr(execution, "run_external", run)
    snap, card = collect(
        personal_chat, {**CASE, "instruction": text, "execution": {"mode": "codex"}}
    )
    assert snap.status == "completed" and card["result_excerpt"] == answer


def test_legacy_decomposition_output_contract():
    from octop.infra.organization.personal_routing import assignments

    assert assignments("\x60\x60\x60json\n" + SPLIT + "\n\x60\x60\x60") == json.loads(SPLIT)
    with pytest.raises(ControlError):
        assignments('{"ai-executor":"x","ai-checker":"x"}')


@pytest.mark.parametrize(
    ("failure", "expected"),
    [
        ("no_mode", "external_mode_unavailable"),
        ("expired", "external_forbidden"),
        ("tool", "external_tool_blocked"),
        ("partial", "incomplete_output"),
        ("lost", "external_protocol_error"),
        ("quota", "external_quota_limited"),
        ("login", "external_auth_required"),
        ("region", "external_region_unsupported"),
        ("timeout", "external_timeout"),
    ],
)
def test_adapter_rejects_failed_turns_and_never_publishes_transport_errors(
    personal_chat, monkeypatch, failure, expected
):
    import sys
    from types import SimpleNamespace

    import acp
    from acp.schema import AgentMessageChunk, TextContentBlock

    from octop.infra.organization import personal_acp

    _, _, db, _ = personal_chat
    ee.set_multi_user_external_agents_allowed(SettingsRepo(db), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    monkeypatch.setattr(
        personal_acp,
        "launch",
        lambda *args: ([sys.executable, "-c", "import sys;sys.stdin.read()"], {}),
    )
    sent = []

    class Connection:
        def __init__(self, client, *args):
            self.client = client

        async def initialize(self, **kwargs):
            caps = kwargs["client_capabilities"]
            assert not caps.terminal and not caps.fs.read_text_file and not caps.fs.write_text_file

        async def new_session(self, **kwargs):
            assert not kwargs["mcp_servers"]
            if failure == "expired":
                monkeypatch.setattr(personal_acp, "external_allowed", lambda db: False)
            return SimpleNamespace(
                session_id="private-1",
                modes=None
                if failure == "no_mode"
                else SimpleNamespace(available_modes=[SimpleNamespace(id="plan")]),
                models=SimpleNamespace(current_model_id="s1", available_models=[{"modelId": "s1"}]),
                config_options=[],
            )

        async def set_session_mode(self, mode_id, session_id):
            assert mode_id == "plan" and session_id == "private-1"

        async def prompt(self, session_id, prompt):
            sent.append(session_id)
            if failure == "lost":
                raise ConnectionError("connection closed internal-detail")
            if failure == "timeout":
                raise TimeoutError
            if failure == "tool":
                await self.client.request_permission()
            text = {
                "login": "⚠ login required internal-detail",
                "region": "⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.",
                "quota": "⚠ quota limited internal-detail",
            }.get(failure, "unconfirmed partial response")
            await self.client.session_update(
                session_id,
                AgentMessageChunk(
                    session_update="agent_message_chunk",
                    content=TextContentBlock(type="text", text=text),
                ),
            )
            return SimpleNamespace(stop_reason="max_tokens" if failure == "partial" else "end_turn")

        async def cancel(self, **kwargs):
            pass

        async def close(self):
            pass

    monkeypatch.setattr(acp, "connect_to_agent", Connection)
    snap, card = collect(
        personal_chat, {**CASE, "execution": {"mode": "antigravity", "collaboration": "single"}}
    )
    assert snap.status == "failed" and not card["result_excerpt"]
    assert "internal-detail" not in str(card) and "unconfirmed partial response" not in str(snap)
    assert card["execution_steps"][0]["error"] == expected
    assert sent == ([] if failure in {"no_mode", "expired"} else ["private-1"])


def test_pi_is_selected_only_with_authorization(monkeypatch):
    from octop.infra.organization import adaptive
    from octop.infra.organization import personal_routing as route

    opts = route.TaskOptions(mode="pi")
    assert opts.external == ["pi"]
    monkeypatch.setattr(route, "available", lambda runner: runner == "pi")
    assert route.select_runner(opts) == "pi"
    assert route.select_runner(route.TaskOptions()) == "direct"
    auto = route.TaskOptions(allowed_runners=["antigravity", "codex", "pi"])
    assert route.select_runner(auto) == "pi"
    assert route.select_runner(auto, "pi") == "pi"
    plan = json.dumps({"tasks": [{"role": "executor", "task": "code", "runner": "pi"}]})
    assert adaptive.breakdown(plan, auto).tasks[0].runner == "pi"
    limited = route.TaskOptions(allowed_runners=["codex", "antigravity"])
    with pytest.raises(ControlError, match="invalid_decomposition"):
        adaptive.breakdown(plan, limited)
    with pytest.raises(ControlError, match="external_forbidden"):
        route.select_runner(limited, "pi")
    with pytest.raises(ValueError):
        route.TaskOptions(allowed_runners=["pi", "pi"])
    with pytest.raises(ValueError):
        route.TaskOptions(mode="pi", workspace_id="private")
    mixed = route.instructions(
        "decompose", True, route.TaskOptions(allowed_runners=["pi", "codex"])
    )
    assert "pi" in mixed and "Antigravity" not in mixed


def test_pi_availability_requires_real_pi(monkeypatch):
    from octop.infra.organization import personal_routing as route

    monkeypatch.setattr(route.shutil, "which", lambda name, **kw: name if name != "pi" else None)
    assert not route.available("pi")
