"""Private handoffs through intake, runtime, model boundary, and task cards."""

import asyncio
import json
from types import SimpleNamespace

import pytest
from tests.unit.organization import test_personal_execution as personal

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult, save_llm_config
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.organization import execution
from octop.infra.organization.coordination import Coordination
from octop.infra.organization.expert_sessions import ExpertSessions

env = personal.env
personal_chat = personal.personal_chat
REQUEST = {"source_id": "chief-thread", "command_id": "review", "instruction": "准备上线建议"}
WORK = [
    {"role": "executor", "expert": 3, "task": "列上线步骤"},
    {"role": "checker", "expert": 1, "task": "复核发布风险", "after": [1]},
]


@pytest.fixture
def roster(personal_chat):
    _, _, db, users = personal_chat
    uid = users["xiaoli"]
    save_llm_config(db, base_url="https://model.invalid", model="local-chat", api_key="test")
    repo = AgentRepo(db)
    for key, name in [("qa", "质量专家"), ("artist", "设计师"), ("pm", "产品专家")]:
        repo.create(
            user_id=uid,
            agent_id=key,
            name=name,
            description=f"{name}简介",
            system_prompt=f"ONLY-{key}",
        )
    for key in ["shared", "disabled", "hidden", "team", "managed", "other"]:
        repo.create(
            agent_id=key,
            name="excluded-" + key,
            user_id=users["xiaozhang_demo"] if key == "other" else uid,
            config_json='{"octop_bot":{"private":true}}' if key == "hidden" else None,
            kind=key if key in ("team", "managed") else "expert",
        )
    repo.set_shared("shared", True)
    repo.set_enabled("disabled", False)
    return repo


@pytest.fixture
def turns(personal_chat):
    client, runs, _, _ = personal_chat
    services = client.app.state.octop_server.services
    received = []

    async def stream(msg):
        received.append(msg)
        yield {"type": "token", "content": {"pm": "灰度发布", "qa": "先回归"}[msg.tenant_id]}
        yield {"type": "done"}

    gateway = SimpleNamespace(
        thread_registry=ThreadRegistry(
            session_repo=services.session_repo, thread_repo=services.thread_repo
        ),
        ws_hub=WebSocketHub(),
        processor=SimpleNamespace(iter_turn_chunks=stream),
    )
    registry = SimpleNamespace(
        effective_managed_runner=lambda row: None,
        providers=SimpleNamespace(
            resolve_explicit_default_model=lambda row, cfg: "unit/" + row.agent_id
        ),
        get_config=lambda agent: {},
        model_ref_allowed_for_user=lambda owner, model: True,
    )
    runs.org.executor.sessions = ExpertSessions(gateway, registry)
    return received


def test_xiao_o_dispatches_selected_experts_then_returns_one_private_result(
    personal_chat, roster, turns, monkeypatch
):
    client, runs, db, users = personal_chat
    calls = []
    results = [json.dumps({"tasks": WORK}), "先回归，再灰度发布"]

    async def respond(db, messages, **kwargs):
        assert kwargs["bypass_gateway"] and kwargs["caller_user_id"] == users["xiaoli"]
        calls.append(
            (kwargs["agent_id"], messages[0]["content"], json.loads(messages[1]["content"]))
        )
        return LLMCallResult(results[len(calls) - 1], False, "live")

    monkeypatch.setattr(execution, "call_llm_chat_async", respond)
    snap, card = personal.collect(personal_chat, REQUEST)
    assert snap.status == "completed" and not card["pending"]
    assert card["personal_chat"] and card["result_excerpt"] == results[-1]
    assert [c[0] for c in calls] == ["ai-planner", "ai-planner"]
    assert [e["name"] for e in calls[0][2]["experts"]] == ["质量专家", "设计师", "产品专家"]
    assert calls[0][2]["experts"][2] == {
        "expert": 3,
        "name": "产品专家",
        "description": "产品专家简介",
    }
    for _, system, data in calls:
        assert "ONLY-" not in json.dumps(data)
        assert "ONLY-" not in system
    assert "experts" not in calls[1][2]
    assert calls[1][2]["previous"] == ["灰度发布", "先回归"]
    assert calls[1][2]["contributors"] == [
        {"name": "产品专家", "task": "列上线步骤"},
        {"name": "质量专家", "task": "复核发布风险"},
    ]
    assert [t.tenant_id for t in turns] == ["pm", "qa"]
    assert "列上线步骤" in turns[0].text and "复核发布风险" not in turns[0].text
    assert "复核发布风险" in turns[1].text and "灰度发布" in turns[1].text
    ids = [t.metadata["thread_id"] for t in turns]
    assert len(set(ids)) == 2 and "chief-thread" not in ids
    for turn, step in zip(turns, card["execution_steps"][1:3], strict=True):
        assert turn.allowed_tools == [] and "ONLY-" not in turn.text
        assert turn.metadata["model"] == step["model"] == "unit/" + turn.tenant_id
        assert step["session_id"] == turn.metadata["thread_id"]
        thread = client.app.state.octop_server.services.thread_repo.get(step["session_id"])
        assert thread.agent_id == turn.tenant_id and thread.user_id == users["xiaoli"]
        assert thread.channel_type == "dashboard" and not thread.contributed
    assert [s.get("expert_name") for s in card["execution_steps"]] == [
        None,
        "产品专家",
        "质量专家",
        None,
    ]
    assert card["execution_steps"][2]["role"] == "checker"
    assert "ONLY-" not in json.dumps(card)
    uid = users["xiaoli"]
    goal = runs.org.goals.inspect(uid, card["group_id"])
    assert not goal.team_id and goal.plan.visibility == "private"
    assert "ONLY-" not in goal.plan.model_dump_json()
    assert not Coordination(db).inbox(uid, kind="organization", group_id=goal.group_id).items
    assert (
        client.get(personal.PERSONAL, headers={"x-test-user": "xiaozhang_demo"}).json()["items"]
        == []
    )
    # Retry and replay use the original assignment, even if the roster has since changed.
    roster.set_enabled("pm", False)
    again, replay = personal.collect(personal_chat, REQUEST)
    assert again.run_id == snap.run_id and replay["execution_steps"] == card["execution_steps"]
    assert len(calls) == len(turns) == 2


@pytest.mark.parametrize("slot", [None, 0, 9, "other", 3])
def test_invalid_or_repeated_expert_never_receives_a_draft(personal_chat, roster, slot):
    calls = []

    async def plan(goal, node, prompt, write, cancel):
        calls.append(node.node_id)
        return json.dumps({"tasks": [WORK[0], {**WORK[1], "expert": slot}]})

    personal_chat[1].org.executor = plan
    snap, card = personal.collect(personal_chat, REQUEST)
    assert calls == ["decompose"]
    assert snap.status == "failed" and not card["result_excerpt"]
    assert card["execution_steps"][0]["error"] == "invalid_decomposition"


def test_disable_after_planning_stops_before_expert_receives_text(
    personal_chat, roster, turns, monkeypatch
):
    calls = []

    async def plan(db, messages, **kwargs):
        calls.append(kwargs["agent_id"])
        await asyncio.to_thread(roster.set_enabled, "pm", False)
        return LLMCallResult(json.dumps({"tasks": WORK}), False, "live")

    monkeypatch.setattr(execution, "call_llm_chat_async", plan)
    snap, card = personal.collect(personal_chat, REQUEST)
    assert calls == ["ai-planner"] and snap.status == "failed" and not turns
    assert card["execution_steps"][-1]["error"] == "expert_unavailable"
    assert not card["result_excerpt"]


def test_external_or_solo_execution_never_inherits_private_experts(
    personal_chat, roster, monkeypatch
):
    db = personal_chat[2]
    ee.set_multi_user_external_agents_allowed(SettingsRepo(db), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    seen = []

    async def external(db, runner, prompt, simple, assignment, cancel):
        seen.append(prompt)
        return "独立结果"

    monkeypatch.setattr(execution, "run_external", external)
    snap, card = personal.collect(personal_chat, {**REQUEST, "execution": {"mode": "codex"}})
    assert snap.status == "completed" and len(seen) == 1
    assert all(s not in seen[0] for s in ("ONLY-", "质量专家", "产品专家", "设计师"))
    assert not card["execution_steps"][0].get("expert_name")

    async def direct(db, messages, **kwargs):
        assert kwargs["agent_id"] == "ai-executor"
        assert "ONLY-" not in str(messages)
        return LLMCallResult("单人结果", False, "live")

    monkeypatch.setattr(execution, "call_llm_chat_async", direct)
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "command_id": "solo", "execution": {"collaboration": "single"}}
    )
    assert snap.status == "completed" and card["result_excerpt"] == "单人结果"


@pytest.mark.parametrize(
    "prefix",
    [
        "安排一位产品专家，",
        "只让产品专家",
        "请 @产品专家 ",
        "指定「产品专家」",
        "指定一位专家：产品专家，",
        "请安排1名产品专家",
        "仅用产品专家",
    ],
)
def test_named_expert_owns_complete_request(personal_chat, roster, turns, prefix):
    text = prefix + "编写代码并完成单元测试，汇总结果。"
    snap, card = personal.collect(personal_chat, {**REQUEST, "instruction": text})
    assert snap.status == "completed"
    assert card["strategy"] == "single"
    assert [s["expert_name"] for s in card["execution_steps"]] == ["产品专家"]
    assert [t.tenant_id for t in turns] == ["pm"] and text in turns[0].text
    assert not {"decompose", "synthesis", "code-review"} & {s.node_id for s in snap.steps}
    _, runs, _, users = personal_chat
    plan = runs.org.goals.inspect(users["xiaoli"], card["group_id"]).plan
    assert plan.agents == ["pm"] and [r.agent_id for r in plan.experts] == ["pm"]


def test_unavailable_named_expert_does_not_fall_back_to_the_team(personal_chat, roster, turns):
    roster.set_enabled("pm", False)
    response = personal_chat[0].post(
        personal.URL, json={**REQUEST, "instruction": "安排一位产品专家，编写代码"}
    )
    assert response.status_code >= 400 and "expert_unavailable" in response.text
    assert not turns


def test_explicit_count_one_does_not_force_team_for_code(personal_chat, roster, turns):
    roster.set_enabled("artist", False)
    snap, card = personal.collect(
        personal_chat,
        {
            **REQUEST,
            "instruction": "安排一位专家，完成开发、测试和汇总。",
            "execution": {"collaboration": "team"},
        },
    )
    assert snap.status == "completed" and card["strategy"] == "single"
    assert len(turns) == 1 and turns[0].tenant_id in {"qa", "pm"}


def test_named_list_excludes_other_experts_and_ambiguous_names(personal_chat, roster):
    from octop.infra.organization.personal_experts import personal_experts, requested_experts
    from octop.infra.run_control import ControlError

    uid = personal_chat[3]["xiaoli"]
    refs = personal_experts(personal_chat[2], uid)
    assert [r.agent_id for r in requested_experts("请产品专家和质量专家分头处理", refs)] == [
        "pm",
        "qa",
    ]
    assert [
        r.agent_id for r in requested_experts("只让产品专家写代码，不要让质量专家参与", refs)
    ] == ["pm"]
    assert not requested_experts("安排两位专家分别处理后汇总", refs)
    with pytest.raises(ControlError, match="expert_unavailable"):
        requested_experts("请安排「对应助手」整理清单", refs)
    assert not requested_experts("对比产品专家和质量专家的工作记录", refs)
    with pytest.raises(ControlError, match="expert_unavailable"):
        requested_experts("请产品专家和安全专家分头处理", refs)
    with pytest.raises(ControlError, match="expert_unavailable"):
        requested_experts("只让产品专家负责", refs + refs)


@pytest.mark.parametrize(
    "explicit",
    [
        "请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。",
        "请安排对应助手分两段处理，第一段比较 A/B 的权限，第二段汇总保留天数。只读，禁止写文件，仅返回文字。",
    ],
)
def test_readonly_comparison_one_delivery(personal_chat, roster, turns, explicit):
    from octop.infra.organization.personal_intent import decide

    roster.set_enabled("artist", False)
    roster.update_config("qa", name="小通 · 通用助手", description="普通问答")
    roster.update_config("pm", name="产品研发助手", description="需求版本对比和冲突分析")
    materials = "A v1：仅管理员导出，保留7天。B v2：全员导出，保留30天，仍要求仅管理员导出。"
    implicit = "比较已提供的 A/B 需求文档，汇总差异与冲突，只在当前会话输出文字。"
    assert decide(implicit) == decide(explicit) == "execute"
    text = explicit + materials
    snap, card = personal.collect(personal_chat, {**REQUEST, "instruction": text})
    assert snap.status == "completed" and card["strategy"] == "single"
    assert len(turns) == 1 and text in turns[0].text
    assert turns[0].tenant_id == "pm"
    assert card["selected_experts"] == ["产品研发助手"]
    assert card["selection_reason"] == "capability_match"
    assert card["execution_steps"][0]["expert_name"] == "产品研发助手"
    assert not {"decompose", "synthesis", "code-review", "recheck"} & {
        s.node_id for s in snap.steps
    }


def test_review_comparison_preserves_team():
    from octop.infra.organization.personal_routing import TaskOptions, personal_agents

    for suffix in ("独立核查", "复杂分析", "分别整理"):
        assert (
            len(personal_agents("比较 A/B，只返回文字，" + suffix, TaskOptions(), expert_count=2))
            > 1
        )
