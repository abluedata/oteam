"""A01–A28 and V01/V02/V03/V05/V08/V11/V13/V17: executable planning constraints."""

import pytest
from pydantic import ValidationError

from octop.infra.organization.policy import Authorization, can_act, visible
from octop.infra.organization.routing import Intent, flatten, route


def test_default_one_owner_and_agent_without_manual_role_setup():
    plan = route(Intent(goal="定位待办接口"), owner=4, team="p", context_bytes=320)
    assert plan.agents == ["ai-executor"]
    assert plan.decider == 4
    assert [r.kind for r in plan.routers] == ["personal", "organization", "agent"]
    assert len({r.router_id for r in plan.routers}) == 3
    assert plan.visibility == "workspace"
    assert [s.action for s in flatten(plan) if s.kind == "Agent"] == ["draft"]
    assert plan.estimate > 0


def test_context_pressure_is_not_permission_to_delegate_or_bypass_policy():
    spec = Intent(goal="核对两份合同", independent_inputs=True)
    assert len(route(spec, owner=1, team="t", context_bytes=700_000).agents) == 1
    spec = spec.model_copy(update={"allow_delegate": True})
    assert len(route(spec, owner=1, team="t", context_bytes=90).agents) == 1
    split = route(spec, owner=1, team="t", context_bytes=700_000)
    assert len(split.agents) > 1
    assert "ai-executor" in split.agents
    assert split.estimate > split.context_limit


def test_manual_steps_reuse_one_agent_and_never_imply_write_permission():
    spec = Intent(
        goal="采购计划撤回", mode="hybrid", prototype_first=True, decision="仅限审批前撤回？"
    )
    plan = route(spec, owner=5, team=None, context_bytes=0)
    nodes = flatten(plan)
    assert plan.visibility == "private"
    assert [n.action for n in nodes] == [
        "goal",
        "decision",
        "prototype_draft",
        "prototype",
        "draft",
        "evidence",
        "verify",
        "delivery",
    ]
    assert len({n.node_id for n in nodes}) == len(nodes)
    assert {n.agent for n in nodes if n.kind == "Agent"} == {"ai-executor"}
    assert not any(n.action == "publish" for n in nodes)


def test_fixed_roles_and_independent_reviewer():
    with pytest.raises(ValidationError):
        Intent(goal="x", mode="fixed")
    plan = route(
        Intent(goal="x", mode="fixed", agents=["alpha", "beta", "alpha"], independent_review=True),
        owner=1,
        team="t",
        context_bytes=0,
    )
    assert [n.agent for n in flatten(plan) if n.kind == "Agent"] == [
        "alpha",
        "beta",
        "alpha",
        "ai-checker",
    ]
    with pytest.raises(ValueError, match="reviewer"):
        route(
            Intent(goal="x", mode="fixed", agents=["ai-checker"], independent_review=True),
            owner=1,
            team="t",
            context_bytes=0,
        )


def test_scoped_capabilities_intersect_and_expire():
    direct = Authorization(actions={"read", "write"}, resources={"web"}, expires_at=50)
    child = Authorization(
        actions={"read", "write", "push"}, resources={"web", "java"}, expires_at=80
    )
    assert can_act("read", "web", [direct, child], 49)
    assert not can_act("write", "java", [direct, child], 49)
    assert not can_act("write", "web", [direct, child], 50)
    assert not can_act("push", "web", [direct, child], 5)
    assert not can_act("read", "web", [], 49)
    assert not can_act("read", "web", [direct, child.model_copy(update={"revoked": True})], 10)


def test_private_history_and_scoped_organization_are_never_promoted():
    for scope in ["private", "task", "workspace", "organization"]:
        assert not visible(
            scope, owner=False, participant=False, member=False, same_workspace=False
        )
    assert visible("workspace", owner=False, participant=False, member=True, same_workspace=True)
    assert not visible(
        "workspace", owner=False, participant=True, member=True, same_workspace=False
    )
    assert not visible("private", owner=False, participant=True, member=True, same_workspace=True)
    assert visible("task", owner=False, participant=True, member=True, same_workspace=True)
