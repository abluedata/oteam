"""A4 auditable routing and context boundaries."""

import json

import pytest

from octop.infra.organization.goals import NewGoal
from octop.infra.organization.routing import Intent, Plan, flatten, route, split_materials


def test_required_capabilities_do_not_grant_authority():
    plan = route(
        Intent(
            goal="查看",
            required_tools=["draft", "publish"],
            allow_delegate=True,
            independent_inputs=True,
        ),
        owner=1,
        team="t",
        context_bytes=90_000,
    )
    assert plan.strategy == "single" and plan.missing_tools == ["publish"]
    assert {"missing_tools", "context_pressure"} <= set(plan.reasons)
    assert all(step.action != "publish" for step in flatten(plan))
    assert Plan.model_validate_json(plan.model_dump_json()) == plan


def test_split_needs_distinct_outcomes_and_budget_without_conflicting_writes():
    intent = Intent(
        goal="对照", allow_delegate=True, independent_deliverables=["接口契约", "验收清单"]
    )

    def build(**kw):
        return route(intent.model_copy(update=kw), owner=1, decider=2, team="t", context_bytes=300)

    plan = build()
    assert "personal:2" in [r.router_id for r in plan.routers]
    assert plan.strategy == "partition" and "independent_deliverables" in plan.reasons
    assert [n.node_id for n in flatten(plan) if n.kind == "Agent"] == [
        "draft-0",
        "draft-1",
        "synthesis",
    ]
    assert build(conflicting_writes=True).strategy == "single"
    assert "conflicting_writes" in build(conflicting_writes=True).reasons
    assert "action_budget" in build(action_budget=4).reasons
    assert build(allow_delegate=False).strategy == "single"
    assert build(agents=["ai-checker"]).strategy == "explicit"


def test_preserve_historical_intake_digest_when_no_constraints_selected():
    request = NewGoal(command_id="create", intent=Intent(goal="目标"))
    intent = json.loads(request.model_dump_json())["intent"]
    assert (
        not {"required_tools", "independent_deliverables", "conflicting_writes", "build_contract"}
        & intent.keys()
    )


def test_sections_keep_complete_tables_and_fences():
    first = "# A\n标题内容\n\n```text\n## 本行不是标题\n\n说明\n```\n"
    second = "# B\n|名称|值|\n|---|---|\n|甲|a|\n"
    assert split_materials(first + second) == (first, second)
    assert split_materials("一段\n\n第二段") == ("一段\n\n", "第二段")
    with pytest.raises(ValueError, match="boundary"):
        split_materials("没有安全分界")
