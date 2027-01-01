"""A task can pause and resume at each human step of a published subflow."""

from __future__ import annotations

from octop.infra.bot_groups.ai_team_domain import drain_background_tasks
from tests.integration.test_sop_api import Api, Data
from tests.integration.test_sop_api import api as api
from tests.support.auth import create_user, resolve_user_id


def _answer(run: Data, decision: str, note: str) -> Data:
    [pending] = run["node_states"]["sub"]["sub_decisions"]
    return {
        "payload": {
            "decisions": {pending["node_id"]: {"decision": decision, "note": note}},
            "expected_run_rev": run["run_rev"],
            "expected_deliverable_version": run["deliverable_version"],
        }
    }


async def test_submit_subflow_decision_then_sign_without_replaying_evidence(api: Api) -> None:
    reviewer = Api(
        api.client,
        await create_user(api.client, api.auth, username="reviewer", permissions=["octop_bot"]),
    )
    owner_id = await resolve_user_id(api.client, api.auth, "admin")
    reviewer_id = await resolve_user_id(api.client, api.auth, "reviewer")
    team = await api.team("审阅组", owner_id, reviewer_id)
    child = await api.publish(
        {
            "nodes": [
                {
                    "id": "choose",
                    "kind": "human",
                    "name": "选择审阅方式",
                    "rule": "核对数据后选择",
                    "decision_options": ["生成预览", "直接审阅"],
                },
                {
                    "id": "check",
                    "kind": "check",
                    "check_id": "deliverable_quality",
                    "check_params": {"required_keywords": ["数据已核对"]},
                },
                {"id": "preview", "kind": "preview"},
                {"id": "accept", "kind": "human", "name": "验收签收"},
            ],
            "edges": [
                {
                    "id": "build",
                    "from": "choose",
                    "to": "check",
                    "type": "cond",
                    "condition": {"op": "decision_eq", "value": "生成预览"},
                },
                {"id": "direct", "from": "choose", "to": "accept"},
                {"id": "checked", "from": "check", "to": "preview"},
                {"id": "built", "from": "preview", "to": "accept"},
            ],
        },
        "审阅子流程",
        team,
    )
    parent = await api.publish(
        {"nodes": [{"id": "sub", "kind": "sub", "sub_sop_id": child["sop_id"]}]},
        team_id=team,
    )
    created = await api.request(
        "POST",
        "/tasks",
        {
            "name": "复核",
            "team_id": team,
            "approver_user_id": reviewer_id,
            "sop_template_id": parent["sop_id"],
        },
    )
    path = f"/tasks/{created['group']['group_id']}/sop"
    execute = f"{path}/nodes/sub/execute"
    await drain_background_tasks()
    initial = await api.request("GET", path)
    state = initial["node_states"]["sub"]
    assert initial["status"] == "awaiting_human" and state["status"] == "waiting"
    assert not initial["signoff_gate"]["allowed"] and not initial["receipts_by_node"]["sub"]
    [choice] = state["sub_decisions"]
    assert choice == {
        "node_id": "sub::choose",
        "name": "选择审阅方式",
        "rule": "核对数据后选择",
        "decision_options": ["生成预览", "直接审阅"],
        "is_signoff": False,
        "requires_output": False,
        "input_node_ids": [],
    }

    answer = _answer(initial, "生成预览", "数据已核对")
    await api.request("POST", execute, answer)
    await drain_background_tasks()
    paused = await api.request("GET", path)
    assert paused["status"] == "awaiting_human" and not paused["signoff_gate"]["allowed"]
    [sign] = paused["node_states"]["sub"]["sub_decisions"]
    assert sign["node_id"] == "sub::accept" and sign["is_signoff"]
    assert sign["input_node_ids"] == ["sub::preview"]
    [artifact] = paused["artifacts"]
    assert artifact["node_id"] == "sub::preview"
    for key in ("sub::check", "sub::preview"):
        [receipt] = paused["receipts_by_node"][key]
        assert receipt["passed"] and "数据已核对" in receipt["artifact_content"]

    accept = _answer(paused, "签收", "预览符合要求")
    await api.request("POST", execute, answer, status=409)
    stale = {**accept["payload"], "expected_deliverable_version": paused["deliverable_version"] + 1}
    await reviewer.request("POST", execute, {"payload": stale}, status=409)
    await api.request("POST", execute, accept, status=403)
    assert await api.request("GET", path) == paused
    ready = await reviewer.request("POST", execute, accept)
    assert ready["node_states"]["sub"]["status"] == "done" and ready["signoff_gate"]["allowed"]
    [signoff] = ready["receipts_by_node"]["sub::accept"]
    assert signoff["passed"] and signoff["summary"] == "签收"
    assert ready["artifacts"] == paused["artifacts"]
    for key in ("sub::choose", "sub::check", "sub::preview"):
        assert ready["receipts_by_node"][key] == paused["receipts_by_node"][key]
    decisions = [
        (t["from_node_id"], t["actor_user_id"], t["reason"])
        for t in ready["transitions"]
        if t["action"] == "decision"
    ]
    assert decisions == [
        ("sub::choose", owner_id, "数据已核对"),
        ("sub::accept", reviewer_id, "预览符合要求"),
    ]
    signed = await reviewer.request("POST", f"{path}/signoff")
    assert signed["status"] == "signed_off"
