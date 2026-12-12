"""Only the opt-in prototype contract may reach the guarded execution step."""

from octop.infra.organization.routing import Intent, flatten, route


def test_contract_requires_confirmed_prototype_and_separate_execution_grant():
    plan = route(
        Intent(goal="展示交互", build_contract=True), owner=1, team="project", context_bytes=0
    )
    assert [(n.kind, n.action) for n in flatten(plan)] == [
        ("Goal", "goal"),
        ("Agent", "prototype_draft"),
        ("Human", "prototype"),
        ("Human", "execution"),
        ("Tool", "contract"),
        ("Agent", "draft"),
        ("Tool", "evidence"),
        ("Condition", "verify"),
        ("Human", "delivery"),
    ]
