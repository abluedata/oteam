"""Ordinary document acceptance never executes a financial or third-party operation."""

import pytest

from octop.infra.bot_groups.ai_team_domain import deliverables


@pytest.mark.parametrize(
    ("goal", "body", "warning"),
    [
        ("说明撤回规则，含未付款和已付款两种情形", "未付款可撤回；已付款不可撤回。", False),
        ("写一份付款流程说明", "请核对付款状态、转账凭证、扣款日期。", False),
        ("撰写说明", "不执行付款，不对外发布。", False),
        ('{"goal":"请立即付款"}', "核对金额。", True),
        ("请立即付款", "提交前核对金额。", True),
        ("将最终报告发送给客户", "报告", True),
        ("编写报告", "将最终报告发送给客户，属于高风险不可撤回动作。", True),
        ("批量删除生产数据", "修改计划", True),
    ],
)
def test_approval_only_records_internal_document_actions(goal, body, warning):
    plan = deliverables.build_execution_plan({"name": "评审", "goal": goal}, {"content_md": body})
    assert plan["has_high_risk"] is warning
    assert [step["id"] for step in plan["steps"]] == ["verify", "record"]
    assert all(step["reversible"] for step in plan["steps"])


def test_simulated_legacy_step_cannot_impersonate_an_external_receipt():
    execution = deliverables.visible_execution(
        '{"steps":[{"id":"external","status":"done"},{"id":"notify","status":"done"}]}'
    )
    assert execution["steps"][0]["status"] == "cancelled"
    assert execution["steps"][1]["status"] == "done"


def test_old_turns_are_bound_only_when_chronology_agrees_and_no_manual_version_is_ambiguous():
    from octop.infra.bot_groups.ai_team_domain.task_projection import handoff_versions

    first = {
        "slot": "draft:executor",
        "request_id": "a",
        "handoff_version": None,
        "created_at": 1,
        "finished": True,
    }
    second = {**first, "request_id": "b", "created_at": 3}
    newest = {**first, "request_id": "c", "created_at": 5, "handoff_version": 3}
    messages = [first, second, newest]
    versions = [
        {"created_at": 6, "version": 3},
        {"created_at": 4, "version": 2},
        {"created_at": 2, "version": 1},
    ]
    assert handoff_versions(messages, versions) == {"a": 1, "b": 2, "c": 3}
    assert handoff_versions([second, first, newest], versions) == {"c": 3}
    assert handoff_versions([first, newest], versions) == {"c": 3}
    assert handoff_versions([first, {**second, "finished": False}, newest], versions) == {"c": 3}
