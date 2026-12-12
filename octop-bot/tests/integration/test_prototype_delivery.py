"""Verify the human boundary between a preview and generated front/back code."""

from __future__ import annotations

import json

import pytest

from octop.infra.organization.goals import NewGoal
from octop.infra.organization.prototype import Prototype, bundle_for, parse
from octop.infra.organization.runtime import Organization
from octop.infra.run_control import ControlError
from tests.integration.test_team_control_compat import command, request
from tests.integration.test_team_control_compat import db as db_fixture

db = db_fixture

SAMPLE = {
    "title": "采购计划",
    "label": "撤回",
    "confirm": "确认撤回本次采购计划？",
    "initial": "审批中",
    "result": "已撤回",
    "denied": "当前状态无法撤回",
    "endpoint": "/plans/withdraw",
}
PREVIEW = "```oteam-prototype\n" + json.dumps(SAMPLE, ensure_ascii=False) + "\n```"


class Driver:
    async def __call__(self, goal, node, prompt, write, cancel):
        if node.action == "prototype_draft":
            return PREVIEW
        assert "/plans/withdraw" in prompt
        return "已按原型提供撤回接口示例。联调尚未验证。"


def test_prototype_is_inert_data_only():
    assert parse(PREVIEW) == Prototype.model_validate(SAMPLE)
    for text in (
        PREVIEW + PREVIEW,
        PREVIEW.replace("/plans/withdraw", "//host/run"),
        PREVIEW.replace("/plans/withdraw", "/x/../admin"),
        PREVIEW.replace("已撤回", "审批中"),
        "普通文档",
    ):
        with pytest.raises(ControlError):
            parse(text)


async def test_different_owners_accept_the_preview_and_grant_the_action_separately(db):
    org = Organization(db, executor=Driver())
    actor = org.principal(1)
    decider = org.principal(2)
    goal = NewGoal.model_validate(
        {**request(prototype_first=True, build_contract=True).model_dump(), "decider_id": 2}
    )
    start = await org.create(1, goal)
    snap = await org.drain(actor, start.run_id)
    assert snap.pending[0].kind == "prototype"
    with pytest.raises(ControlError):
        bundle_for(snap)
    await org.submit(decider, command(snap, "confirm_prototype"))
    authorize = await org.drain(actor, start.run_id)
    ticket = authorize.pending[0]
    assert ticket.kind == "execution" and ticket.assignee_id == 1
    with pytest.raises(ControlError):
        bundle_for(authorize)
    cmd = command(
        authorize,
        "authorize_execution",
        pending_id=ticket.pending_id,
        seat_id=ticket.seat_id,
        revision=ticket.revision,
    )
    with pytest.raises(ControlError):
        await org.submit(decider, cmd)
    await org.submit(actor, cmd)
    final = await org.drain(actor, start.run_id)
    assert final.status == "waiting" and final.pending[0].kind == "delivery"
    files = bundle_for(final).files
    assert all("/plans/withdraw" in text for text in files.values())
    assert set(files) == {
        "frontend/transition.ts",
        "backend/transition.py",
        "backend/test_transition.py",
    }
    await org.submit(actor, command(final, "append", text="变更权限"))
    fresh = await org.drain(actor, start.run_id)
    with pytest.raises(ControlError):
        bundle_for(fresh)


async def test_optional_study_uses_accepted_example_not_user_supplied_code(env_admin_alice):
    from octop.infra.run_control import Command
    from tests.integration.test_remote_control_sync import wait_for_status

    client, _, auth, other = env_admin_alice
    org = client._octop_app.state.remote_runs.org
    org.executor = Driver()
    data = await client.post(
        "/api/organization/goals",
        json=request(prototype_first=True, build_contract=True).model_dump(),
        headers=auth,
    )
    assert data.status_code == 200, data.text
    run = data.json()
    path = "/api/organization/goals/" + run["target_id"]
    assert (await client.get(path + "/contract", headers=auth)).status_code == 409
    for kind in ("confirm_prototype", "authorize_execution", "accept_delivery"):
        snap = await wait_for_status(client, auth, run, "waiting")
        ticket = snap["pending"][0]
        c = Command(
            command_id=kind,
            kind=kind,
            generation=snap["generation"],
            **{k: snap[k] for k in ("run_id", "target_type", "target_id")},
            **{k: ticket[k] for k in ("pending_id", "revision", "seat_id")},
        )
        response = await client.post("/api/remote/commands", headers=auth, json=c.model_dump())
        assert response.status_code == 200, response.text
    final = await wait_for_status(client, auth, run, "completed")
    bundle = (await client.get(path + "/contract", headers=auth)).json()
    body = {"sha256": bundle["sha256"], "mode": "ask"}
    assert (await client.post(path + "/study", headers=other, json=body)).status_code == 403
    assert (
        await client.post(path + "/study", headers=auth, json={**body, "sha256": "1" * 64})
    ).status_code == 409
    assert (
        await client.post(path + "/study", headers=auth, json={**body, "files": {}})
    ).status_code == 422

    class Tutor:
        async def __call__(self, goal, node, prompt, write, cancel):
            assert "backend/test_transition.py" in prompt and "transition(record" in prompt
            return "如果连续点击两次撤回，会发生什么？"

    org.executor = Tutor()
    question = await client.post(path + "/study", headers=auth, json=body)
    assert question.status_code == 200 and question.json()["text"].endswith("？")
    explained = await client.post(
        path + "/study",
        headers=auth,
        json={**body, "mode": "explain", "question": question.json()["text"], "answer": "不清楚"},
    )
    assert explained.status_code == 200
    assert final == await wait_for_status(client, auth, run, "completed")
