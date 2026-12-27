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
from octop.infra.organization.personal_experts import ExpertRef, personal_experts, resolve_experts
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.organization.routing import Intent, Plan, route
from octop.infra.run_control import ControlError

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
        repo.set_state(key, "running")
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
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "execution": {"collaboration": "team"}}
    )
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
    again, replay = personal.collect(
        personal_chat, {**REQUEST, "execution": {"collaboration": "team"}}
    )
    assert again.run_id == snap.run_id and replay["execution_steps"] == card["execution_steps"]
    assert len(calls) == len(turns) == 2


@pytest.mark.parametrize("slot", [None, 0, 9, "other"])
def test_invalid_expert_never_receives_a_draft(personal_chat, roster, slot):
    calls = []

    async def plan(goal, node, prompt, write, cancel):
        calls.append(node.node_id)
        return json.dumps({"tasks": [WORK[0], {**WORK[1], "expert": slot}]})

    personal_chat[1].org.executor = plan
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "execution": {"collaboration": "team"}}
    )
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
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "execution": {"collaboration": "team"}}
    )
    assert calls == ["ai-planner"] and snap.status == "failed" and not turns
    assert card["execution_steps"][-1]["error"] == "expert_unavailable"
    assert not card["result_excerpt"]


def test_external_is_isolated_and_legacy_single_assigns_a_real_expert(
    personal_chat, roster, turns, monkeypatch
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

    snap, card = personal.collect(
        personal_chat, {**REQUEST, "command_id": "solo", "execution": {"collaboration": "single"}}
    )
    assert snap.status == "completed" and card["result_excerpt"] == "先回归"
    assert [t.tenant_id for t in turns] == ["qa"]
    assert card["selection_reason"] == "roster_default"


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
        "请",
        "引述“只让质量专家”后，",
    ],
)
def test_named_expert_owns_complete_request(personal_chat, roster, turns, prefix):
    text = prefix + "编写代码并完成单元测试，汇总结果。"
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "instruction": text, "execution": {"assistant": "pm"}}
    )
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
        personal.URL,
        json={
            **REQUEST,
            "instruction": "安排一位产品专家，编写代码",
            "execution": {"assistant": "pm"},
        },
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
            "execution": {"collaboration": "single", "assistant": "产品专家"},
        },
    )
    assert snap.status == "completed" and card["strategy"] == "single"
    assert len(turns) == 1 and turns[0].tenant_id == "pm"


def test_named_list_excludes_other_experts_and_ambiguous_names(personal_chat, roster):
    refs = personal_experts(personal_chat[2], personal_chat[3]["xiaoli"])
    team = TaskOptions(collaboration="team", assistant_ids=["pm", "qa"])
    assert [r.agent_id for r in resolve_experts(team, refs)] == ["pm", "qa"]
    assert [r.agent_id for r in resolve_experts(TaskOptions(assistant="产品专家"), refs)] == ["pm"]
    ambiguous = [*refs, ExpertRef(agent_id="another", name="产品专家")]
    assert resolve_experts(TaskOptions(assistant="pm"), ambiguous) == [refs[2]]
    for key in ("产品专家", "对应助手", "产品", "disabled", " ", "other"):
        with pytest.raises(ControlError, match="expert_unavailable"):
            resolve_experts(TaskOptions(assistant=key), ambiguous)
    for key in ("质量专家", "安全专家", "disabled", "other"):
        with pytest.raises(ControlError, match="expert_unavailable"):
            resolve_experts(TaskOptions(collaboration="team", assistant_ids=["pm", key]), refs)


@pytest.mark.parametrize(
    "options",
    [
        {"assistant_ids": ["pm", "qa"]},
        {"collaboration": "single", "assistant_ids": ["pm", "qa"]},
        {"collaboration": "team", "assistant_ids": ["pm"]},
        {"collaboration": "team", "assistant_ids": ["pm", "pm"]},
        {"collaboration": "team", "assistant_ids": ["pm", ""]},
        {"collaboration": "team", "assistant_ids": ["pm", "qa"], "assistant": "pm"},
        {"collaboration": "team", "assistant_ids": ["pm", "qa"], "mode": "codex"},
        {"collaboration": "team", "assistant_ids": list("abcdef")},
    ],
)
def test_team_ids_are_distinct_bounded_and_exclusive(personal_chat, roster, turns, options):
    response = personal_chat[0].post(personal.URL, json={**REQUEST, "execution": options})
    assert response.status_code == 422
    assert not turns and not personal_chat[0].get(personal.PERSONAL).json()["items"]


@pytest.mark.parametrize("slot", [1, 2])
def test_explicit_team_dispatches_every_selected_id_or_no_jobs(
    personal_chat, roster, turns, monkeypatch, slot
):
    calls = []

    async def plan(db, messages, **kwargs):
        data = json.loads(messages[1]["content"])
        calls.append(data)
        if "experts" in data:
            assert [r["name"] for r in data["experts"]] == ["产品专家", "质量专家"]
            jobs = [{**WORK[0], "expert": 1}, {**WORK[1], "expert": slot}]
            return LLMCallResult(json.dumps({"tasks": jobs}), False, "live")
        return LLMCallResult("先回归，再灰度发布", False, "live")

    monkeypatch.setattr(execution, "call_llm_chat_async", plan)
    options = {"collaboration": "team", "assistant_ids": ["pm", "qa"]}
    snap, card = personal.collect(personal_chat, {**REQUEST, "execution": options})
    if slot == 1:
        assert not turns and len(calls) == 1
        assert snap.status == "failed" and snap.steps[-1].evidence == "invalid_decomposition"
        return
    assert snap.status == "completed" and card["strategy"] == "partition"
    assert [t.tenant_id for t in turns] == ["pm", "qa"]
    assert calls[-1]["previous"] == ["灰度发布", "先回归"]


@pytest.mark.parametrize(
    "explicit",
    [
        "请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。",
        "比较已提供的 A/B 需求文档，汇总差异与冲突，只在当前会话输出文字。",
        "请安排对应助手分两段处理，第一段比较 A/B 的权限，第二段汇总保留天数。只读，禁止写文件，仅返回文字。",
    ],
)
def test_readonly_comparison_one_delivery(personal_chat, roster, turns, explicit):
    roster.set_enabled("artist", False)
    roster.update_config("qa", name="小通 · 通用助手", description="普通问答")
    roster.update_config("pm", name="产品研发助手", description="需求版本对比和冲突分析")
    materials = "A v1：仅管理员导出，保留7天。B v2：全员导出，保留30天，仍要求仅管理员导出。"
    text = explicit + materials
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "instruction": text, "execution": {"assistant": "pm"}}
    )
    assert snap.status == "completed" and card["strategy"] == "single"
    assert len(turns) == 1 and text in turns[0].text
    assert turns[0].tenant_id == "pm"
    assert card["selected_experts"] == ["产品研发助手"]
    assert card["selection_reason"] == "explicit_expert"
    assert card["execution_steps"][0]["expert_name"] == "产品研发助手"
    assert not {"decompose", "synthesis", "code-review", "recheck"} & {
        s.node_id for s in snap.steps
    }


def private_plan(text, refs=None, **kwargs):
    return route(
        Intent(goal=text, visibility="private"),
        owner=1,
        team=None,
        context_bytes=0,
        personal_chat=True,
        experts=refs,
        execution=TaskOptions(**kwargs),
    )


def test_review_comparison_requires_explicit_team():
    for suffix in ("独立核查", "复杂分析", "分别整理"):
        text = "比较 A/B，只返回文字，" + suffix
        assert private_plan(text).strategy == "single"
        assert private_plan(text, collaboration="team").strategy == "partition"


def test_dispatch_to_one_expert_preserves_constraints(personal_chat, roster, turns):
    text = (
        "现在请派发给产品专家，只读比较以下虚构材料。"
        + "A取甲，B取乙。" * 20
        + "不要修改其他数据、文件、代码或设置。"
    )
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "instruction": text, "execution": {"assistant": "pm"}}
    )
    assert card["strategy"] == "single"
    assert card["selection_reason"] == "explicit_expert"
    assert [t.tenant_id for t in turns] == ["pm"] and text in turns[0].text
    assert not {"decompose", "code-review"} & {s.node_id for s in snap.steps}


@pytest.mark.parametrize(
    "text",
    [
        "只读比较 A 和 B，不要修改其他数据、文件、代码或设置。",
        "请审查代码，不要修改代码。",
        "不要修改代码，但请编写单元测试。",
        "请 @不存在的专家 逐一核查。",
    ],
)
def test_unbound_manual_routing_does_not_classify_the_text(text):
    assert private_plan(text).agents == ["ai-executor"]
    refs = [ExpertRef(agent_id="first", name="文档"), ExpertRef(agent_id="second", name="编程")]
    assert private_plan(text, refs).agents == ["first"]
    assert private_plan(text, refs, collaboration="single").agents == ["first"]


@pytest.mark.parametrize("mode", ["single", "auto"])
def test_explicit_assignee_is_independent_of_names_in_the_original_text(mode):
    refs = [ExpertRef(agent_id=str(i), name=f"候选{i}") for i in range(8)]
    name = "功能文档梳理专家"
    refs.append(ExpertRef(agent_id="doc", name=name))
    long = "比较 A/B，代码示例、独立复核、复杂开发。" * 12
    assert private_plan(long, refs).strategy == "single"
    for prefix in ["本轮负责人是", "这件事归", "这次我想麻烦", "现在请派发给"]:
        result = private_plan(prefix + name + "。" + long, refs, assistant=name, collaboration=mode)
        assert result.agents == ["doc"] and result.strategy == "single"
        assert "explicit_expert" in result.reasons
    for key in ("doc", name):
        assert private_plan(long, refs, assistant=key, collaboration=mode).agents == ["doc"]
        assert private_plan("交给候选1，参考其他记录", refs, assistant=key).agents == ["doc"]


def test_team_never_downgrades_to_one_and_legacy_plan_remains_readable():
    refs = [ExpertRef(agent_id="doc", name="文档专家")]
    with pytest.raises(ControlError, match="expert_unavailable"):
        private_plan("整理清单", refs, assistant="doc", collaboration="team")
    with pytest.raises(ControlError, match="expert_unavailable"):
        private_plan("整理清单", refs, collaboration="team")
    old = private_plan("整理清单", refs, assistant="文档专家").model_dump()
    old["execution"]["collaboration"] = "team"
    assert "assistant_ids" not in old["execution"]
    assert Plan.model_validate(old).model_dump() == old
    assert (
        TaskOptions().model_dump_json()
        == '{"mode":"auto","allowed_runners":[],"collaboration":"auto"}'
    )


def test_legacy_unbound_decomposition_can_replay_repeated_jobs_on_one_expert():
    from octop.infra.organization.adaptive import validate_output

    refs = [ExpertRef(agent_id=str(i), name=f"候选{i}") for i in range(9)]
    text = json.dumps({"tasks": [WORK[0], {**WORK[1], "expert": 3}]})
    plan = private_plan("整理清单", refs, collaboration="team")
    with pytest.raises(ControlError, match="invalid_decomposition"):
        validate_output(plan, "decompose", text)
    plan.reasons.remove("distinct_experts")
    validate_output(Plan.model_validate_json(plan.model_dump_json()), "decompose", text)


@pytest.mark.parametrize("managed", [False, True])
def test_frozen_plan_keeps_quotes_and_answers_out_of_expert_instructions(
    personal_chat, roster, turns, monkeypatch, managed
):
    from octop.infra.organization import expert_sessions
    from octop.infra.organization import personal_experts as experts
    from octop.infra.run_control.contracts import Append

    client, runs, db, users = personal_chat
    owner = users["xiaoli"]
    snap, card = personal.collect(personal_chat, {**REQUEST, "execution": {"assistant": "pm"}})
    goal = runs.org.goals.read(owner, card["group_id"])
    external_prompts = []
    if managed:
        roster.create(
            user_id=owner,
            agent_id="managed-qa",
            name="外接专家",
            kind="managed",
            config_json='{"managed_runner":"codex"}',
        )
        roster.set_state("managed-qa", "running")
        registry = runs.org.executor.sessions.registry
        monkeypatch.setattr(experts, "external_allowed", lambda db: True)
        monkeypatch.setattr(experts, "text_runners", lambda db, owner: {"codex"})
        monkeypatch.setattr(registry, "effective_managed_runner", lambda row: "codex")

        async def append(agent, tid, key, text, authorize, **kwargs):
            authorize()

        async def external(db, runner, prompt, simple, assignment, cancel):
            external_prompts.append(prompt)
            return "收到"

        monkeypatch.setattr(registry, "append_background_message", append, raising=False)
        monkeypatch.setattr(expert_sessions, "run_external", external)
        goal.plan = private_plan(
            REQUEST["instruction"], personal_experts(db, owner, bound=True), assistant="managed-qa"
        )

    original = "\n  准备上线建议  \n"
    goal.plan.original_text = original
    goal.plan = Plan.model_validate_json(goal.plan.model_dump_json())
    snap.requirements_version = 3
    snap.appends = [
        Append(command_id="m1", requirements_version=2, text="先列风险", materials="材料甲"),
        Append(
            command_id="m2",
            requirements_version=3,
            text="仅测试环境",
            question="允许上线吗？",
            materials="材料乙",
        ),
    ]
    monkeypatch.setattr(
        execution, "consultations", lambda *args: [SimpleNamespace(delta="既有回复")]
    )
    node = next(n for n in goal.plan.nodes if n.node_id == "draft-0")
    prompt = execution.context(db, goal, snap, node)
    data = json.loads(prompt)
    assert data["changes"] == ["先列风险"]
    assert data["consultation"][0] == "既有回复"
    assert json.loads(data["consultation"][1]) == {
        "requirements_version": 3,
        "question": "允许上线吗？",
        "answer": "仅测试环境",
    }
    assert (
        data["materials"] == "[requirements_version=2]\n材料甲\n\n[requirements_version=3]\n材料乙"
    )
    client.portal.call(
        runs.org.executor,
        goal,
        node,
        prompt,
        lambda text: None,
        execution.Cancellation(lambda record: None),
    )
    text = external_prompts[0] if managed else turns[-1].text
    assert original in text and "先列风险" in text
    assert all(value in text for value in [*data["consultation"], data["materials"]])
