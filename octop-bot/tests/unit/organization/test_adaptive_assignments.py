"""Exercise adaptive personal delegation through the public coordination route."""

import json

import pytest
from tests.unit.organization import test_personal_execution as personal

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.organization import execution
from octop.infra.run_control.contracts import ExecutionBinding

env = personal.env
personal_chat = personal.personal_chat
JOBS = [
    {"role": "executor", "task": "定义请求结构", "runner": "antigravity"},
    {"role": "executor", "task": "实现后端处理", "after": [1], "runner": "codex"},
    {"role": "checker", "task": "列出独立测试场景"},
]
FIX = '{"verdict":"needs_fix","fixed_gap":"withdraw.py:8 拒绝重复撤回"}'
PASS = '{"verdict":"passed","summary":"已核对重复撤回"}'
REQUEST = {
    **personal.CASE,
    "instruction": "实现一个采购撤回函数，提供代码示例",
    "execution": {"collaboration": "team"},
}


def test_personal_planner_selects_workers_scopes_dependencies_and_rechecks(
    personal_chat, monkeypatch
):
    ee.set_multi_user_external_agents_allowed(SettingsRepo(personal_chat[2]), True)
    monkeypatch.setattr("octop.infra.organization.personal_routing.available", lambda runner: True)
    seen = []
    replies = {
        job["task"]: text
        for job, text in zip(JOBS, ["契约内容", "后端实现", "测试建议"], strict=True)
    }
    answers = iter(
        [json.dumps({"tasks": JOBS, "review_code": True}), "初稿代码", FIX, "修订代码", PASS]
    )

    async def run(db, runner, prompt, simple, assignment, cancel):
        cancel.record(ExecutionBinding(runner=runner, model="test", assignment=assignment))
        seen.append((runner, json.loads(prompt.split("\n")[-1])))
        return replies[assignment] if assignment else next(answers)

    monkeypatch.setattr(execution, "run_external", run)
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "execution": personal.CASE["execution"]}
    )
    assert snap.status == "completed"
    assert [s.node_id for s in snap.steps] == [
        "decompose",
        "draft-0",
        "draft-2",
        "draft-1",
        "synthesis",
        "code-review",
        "revision",
        "recheck",
        "evidence",
        "verify",
    ]
    assert sorted(r for r, _ in seen[1:4]) == ["antigravity", "antigravity", "codex"]
    assert seen[3][1]["previous"] == ["契约内容"]
    assert {s["assigned_deliverable"] for _, s in seen[1:3]} == {JOBS[0]["task"], JOBS[2]["task"]}
    assert all(not s["previous"] for _, s in seen[1:3])
    assert seen[4][1]["previous"] == ["契约内容", "后端实现", "测试建议"]
    assert seen[5][1]["previous"] == ["初稿代码"]
    assert seen[6][1]["previous"] == ["初稿代码", FIX]
    assert "修订代码" in seen[7][1]["previous"] and "初稿代码" not in seen[7][1]["previous"]
    assert snap.steps[-2].evidence == "text_only:" + execution.digest("修订代码")
    assert card["result_excerpt"] == "修订代码"
    steps = card["execution_steps"]
    assert len(steps) == 8 and steps[3]["agent"] == "ai-executor"
    assert steps[3]["after"] == [1]
    assert steps[5]["feedback"] == "withdraw.py:8 拒绝重复撤回"
    assert steps[-1]["feedback"] == "已核对重复撤回"


@pytest.mark.parametrize(
    "bad",
    [
        [{"role": "executor", "task": "处理", "after": [1]}],
        [{"role": "planner", "task": "处理"}],
        [{"role": "executor", "task": "处理", "runner": "codex"}],
        [{"role": "executor", "task": "处理", "command": "anything"}],
        [{"role": "executor", "task": "相同"}] * 2,
        [{"role": "executor", "task": str(i)} for i in range(6)],
    ],
)
def test_plan_cannot_expand_access_or_reference_missing_inputs(personal_chat, bad):
    async def executor(*args):
        return json.dumps({"tasks": bad})

    personal_chat[1].org.executor = executor
    snap, card = personal.collect(personal_chat, REQUEST)
    assert snap.status == "failed" and snap.steps[-1].evidence == "invalid_decomposition"
    assert len(snap.steps) == 1 and not card["result_excerpt"]
    assert not any(m.message_id == snap.steps[0].step_id for m in snap.messages)


@pytest.mark.parametrize(
    ("verdict", "expected"),
    [
        (PASS, "completed"),
        (FIX, "review_unresolved"),
        ("looks good", "invalid_review"),
        ('{"verdict":"needs_fix"}', "invalid_review"),
        ('{"verdict":"passed","fixed_gap":"仍有漏洞"}', "invalid_review"),
    ],
)
def test_review_requires_explicit_pass_after_at_most_one_fix(personal_chat, verdict, expected):
    async def executor(goal, node, *args):
        return {
            "decompose": json.dumps(
                {
                    "review_code": True,
                    "tasks": [
                        {"role": "executor", "task": "编写示例"},
                        {"role": "executor", "task": "写说明"},
                    ],
                }
            ),
            "draft-0": "草稿",
            "draft-1": "说明",
            "synthesis": "正文",
            "code-review": verdict,
            "revision": "改写",
            "recheck": verdict,
        }[node.node_id]

    personal_chat[1].org.executor = executor
    snap, card = personal.collect(personal_chat, REQUEST)
    if expected == "completed":
        assert snap.status == "completed" and card["result_excerpt"] == "正文"
        assert "code-review" in {s.node_id for s in snap.steps}
        assert "revision" not in {s.node_id for s in snap.steps}
    else:
        assert snap.status == "failed" and snap.steps[-1].evidence == expected
        assert not card["result_excerpt"]
        if expected == "invalid_review":
            assert not any(m.message_id == snap.steps[-1].step_id for m in snap.messages)
        if expected == "review_unresolved":
            assert snap.steps[-1].node_id == "recheck"
            assert card["execution_steps"][-1]["feedback"] == "withdraw.py:8 拒绝重复撤回"


def test_single_execution_never_delegates_code(personal_chat):
    async def executor(goal, node, *args):
        assert node.node_id == "draft-0"
        return "成品"

    personal_chat[1].org.executor = executor
    snap, card = personal.collect(
        personal_chat, {**REQUEST, "execution": {"collaboration": "single"}}
    )
    assert snap.status == "completed" and card["result_excerpt"] == "成品"
    assert len(card["execution_steps"]) == 1


def test_changed_request_replans_and_replays_only_latest_assignments(personal_chat):
    import asyncio

    from octop.infra.organization.coordination import Coordination
    from octop.infra.run_control import Command

    client, runs, db, users = personal_chat
    uid = users["xiaoli"]
    actor = runs.org.principal(uid)
    started, release = asyncio.Event(), asyncio.Event()
    replanned = []

    async def executor(goal, node, prompt, write, cancel):
        payload = json.loads(prompt)
        if payload["changes"]:
            replanned.append(node.node_id)
            assert "过期" not in prompt
            if node.node_id == "decompose":
                return '{"tasks":[{"role":"executor","task":"只列一条"},{"role":"checker","task":"核对"}]}'
            return "新稿"
        if node.node_id == "decompose":
            return '{"tasks":[{"role":"executor","task":"过期工作"},{"role":"checker","task":"检查过期工作"}]}'
        if node.node_id == "draft-1":
            started.set()
            await release.wait()
        return "过期草稿"

    runs.org.executor = executor
    card = client.post(personal.URL, json={**REQUEST, "instruction": "分别整理计划和风险"}).json()
    try:
        client.portal.call(asyncio.wait_for, started.wait(), 5)
        client.portal.call(
            runs.org.submit,
            actor,
            Command(
                command_id="change",
                kind="append",
                text="只列一条计划",
                target_type="team_task",
                target_id=card["group_id"],
                run_id=card["run_id"],
                generation=1,
                requirements_version=1,
            ),
        )
    finally:
        client.portal.call(release.set)
    snap = client.portal.call(runs.org.drain, actor, card["run_id"])
    assert snap.status == "completed" and replanned == [
        "decompose",
        "draft-0",
        "draft-1",
        "synthesis",
    ]
    latest = client.get(personal.PERSONAL).json()["items"][0]
    assert latest["result_excerpt"] == "新稿"
    assert "过期" not in str(latest["execution_steps"])
    projection = runs.org.goals.inspect(uid, card["group_id"])
    assert [n.node_id for n in projection.plan.nodes if n.kind == "Agent"] == replanned
    assert {
        item.node_id
        for item in Coordination(db).inbox(uid, kind="agent", group_id=card["group_id"]).items
    } == set(replanned)


@pytest.mark.parametrize(
    "text",
    [
        "写个Python脚本",
        "帮我写SQL查询",
        "写一个Java类",
        "请翻译 zipcode 对应的文字",
        "整理公司统一社会信用代码",
    ],
)
@pytest.mark.parametrize("flag", [True, False])
def test_only_the_structured_review_flag_enables_code_review(text, flag):
    from types import SimpleNamespace

    from octop.infra.organization.adaptive import resolve_nodes
    from octop.infra.organization.personal_routing import TaskOptions
    from octop.infra.organization.routing import Intent, route

    plan = route(
        Intent(goal=text, visibility="private"),
        owner=1,
        team=None,
        context_bytes=0,
        personal_chat=True,
        execution=TaskOptions(collaboration="team"),
    )
    output = json.dumps(
        {
            "tasks": [{"role": "executor", "task": text}, {"role": "checker", "task": "核查"}],
            "review_code": flag,
        }
    )
    nodes = resolve_nodes(plan, SimpleNamespace(steps=[]), {"decompose": output})
    assert ("code-review" in {n.node_id for n in nodes}) is flag


def test_explicit_team_cannot_omit_a_selected_expert_or_use_legacy_slots():
    from octop.infra.organization.adaptive import breakdown
    from octop.infra.organization.personal_routing import TaskOptions
    from octop.infra.run_control import ControlError

    options = TaskOptions(collaboration="team", assistant_ids=["a", "b", "c"])
    tasks = [{"role": "executor", "task": str(i), "expert": i} for i in range(1, 4)]
    for body, count in [
        (personal.SPLIT, 0),
        (json.dumps({"tasks": tasks[:2]}), 2),
        (json.dumps({"tasks": tasks[:2]}), 3),
    ]:
        with pytest.raises(ControlError, match="invalid_decomposition"):
            breakdown(body, options, expert_count=count)
    assert len(breakdown(json.dumps({"tasks": tasks}), options, expert_count=3).tasks) == 3


def test_explicit_team_requires_multiple_jobs():
    from octop.infra.organization.adaptive import breakdown
    from octop.infra.organization.personal_routing import TaskOptions
    from octop.infra.run_control import ControlError

    with pytest.raises(ControlError):
        breakdown(
            '{"tasks":[{"role":"executor","task":"只有一项"}]}', TaskOptions(collaboration="team")
        )


def test_replay_keeps_legacy_review_for_the_same_generation_and_revision_only():
    from types import SimpleNamespace

    from octop.infra.organization.adaptive import resolve_nodes
    from octop.infra.organization.personal_routing import TaskOptions
    from octop.infra.organization.routing import Intent, route

    plan = route(
        Intent(goal="复核", visibility="private"),
        owner=1,
        team=None,
        context_bytes=0,
        personal_chat=True,
        execution=TaskOptions(collaboration="team"),
    )
    step = SimpleNamespace(
        node_id="code-review", status="completed", generation=1, requirements_version=1
    )
    snap = SimpleNamespace(steps=[step], generation=1, requirements_version=1)
    outputs = {"decompose": personal.SPLIT, "code-review": FIX}
    ids = [n.node_id for n in resolve_nodes(plan, snap, outputs)]
    assert ids[ids.index("code-review") :][:3] == ["code-review", "revision", "recheck"]
    for snap.generation, snap.requirements_version in [(1, 2), (2, 1)]:
        assert "code-review" not in {n.node_id for n in resolve_nodes(plan, snap, outputs)}


def test_unavailable_planner_choice_never_runs_on_another_authorized_engine(
    personal_chat, monkeypatch
):
    ee.set_multi_user_external_agents_allowed(SettingsRepo(personal_chat[2]), True)
    monkeypatch.setattr(
        "octop.infra.organization.personal_routing.available",
        lambda runner: runner == "antigravity",
    )
    seen = []

    async def run(db, runner, prompt, simple, assignment, cancel):
        seen.append((runner, assignment))
        return json.dumps(
            {
                "tasks": [
                    {"role": "executor", "task": "草稿", "runner": "codex"},
                    {"role": "checker", "task": "校对", "after": [1]},
                ]
            }
        )

    monkeypatch.setattr(execution, "run_external", run)
    snap, card = personal.collect(personal_chat)
    assert snap.status == "failed"
    assert snap.steps[-1].evidence == "external_unavailable"
    assert seen == [("antigravity", "")] and not card["result_excerpt"]
