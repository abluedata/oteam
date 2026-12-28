"""Explicit, reviewable references copy one deliverable or one original TXT only."""

import json

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.organization import parallel_chat
from octop.infra.organization.manual_dispatch import declines_dispatch
from tests.integration import test_parallel_choices as choices
from tests.integration import test_parallel_materials as files
from tests.integration import test_private_receipt_archive as archive

private_match = choices.private_match
direct = choices.direct
pair = choices.pair
BASE = "/api/organization/chat-coordination/"
NEW = "请引用权限通知的结果，另开一个新任务写一份操作说明。"
REVISE = "根据选中的材料写成一行短信，不超过 50 字。"
UPDATE = "将权限通知的结果作为材料，修改保留期通知。"


def test_not_sending_a_deliverable_is_not_the_same_as_refusing_the_task():
    assert not declines_dispatch("请让测试专家核对文件。只转原附件，不转交付结果。")
    for text in ("不转交任务", "请不要转交", "不要转交付费任务", "请测试专家处理，不要派给其他人"):
        assert declines_dispatch(text)


async def test_excluded_material_must_not_be_shown_to_or_sent_to_the_target(pair, monkeypatch):
    d = pair

    async def bad_ref(db, runner, prompt, simple, assignment, cancel):
        ctx = json.loads(prompt.splitlines()[-1])["context"]
        assert d.peer in {e["agent_id"] for e in ctx["experts"]}
        return json.dumps(
            {"action": "delegate", "assistant": d.peer, "refs": [ctx["tasks"][0]["result_ref"]]}
        )

    monkeypatch.setattr(parallel_chat, "run_external", bad_ref)
    d.hub.mark_turn_active(d.tid)
    result = await d.post("请让测试专家核对文件。只转原附件，不转交付结果。")
    await d.finish()
    assert result["kind"] == "clarify" and not result["receipt"]
    assert len(d.links.personal_progress(d.owner, d.tid)) == 2


async def propose(d, monkeypatch, *, target=None, source=None, file=False, raw=None):
    item = source or next(i for i in d.items if i.request_text == choices.A)
    field = "file_ref" if file else "result_ref"
    seen = []

    async def route(db, runner, prompt, simple, assignment, cancel):
        data = json.loads(prompt.splitlines()[-1])
        records = {t["task_id"]: t for t in data["context"]["tasks"]}
        seen.append(records)
        decision = (
            {"action": "delegate", "assistant": d.expert}
            if not target
            else {
                "action": "reopen",
                "task_id": target.group_id,
            }
        )
        ref = raw or records[item.group_id].get(field, "missing")
        return json.dumps({**decision, "refs": [ref]})

    monkeypatch.setattr(parallel_chat, "run_external", route)
    d.hub.mark_turn_active(d.tid)
    try:
        response = await d.post(UPDATE if target else NEW)
    finally:
        await d.finish()
    if raw:
        return response
    assert seen[0][item.group_id].get(field)
    assert response["kind"] == "proposal"
    card = response["receipt"]
    assert card["type"] == "dispatch_proposal"
    assert ("file:" if file else "result:") + item.group_id in card["materials"]
    return card


def key(d, card):
    return {"source_id": d.tid, "proposal_id": card["proposal_id"], "version": card["version"]}


@pytest.mark.parametrize("continuing", [False, True])
async def test_only_the_selected_result_is_shared_after_review_and_free_edit(
    pair, monkeypatch, continuing
):
    d = pair
    source = next(i for i in d.items if i.request_text == choices.A)
    target = next(i for i in d.items if i.request_text == choices.B) if continuing else None
    prompts = []
    choices.matching.install_text_adapter(monkeypatch, {REVISE: "结果已更新"}, prompts=prompts)
    card = await propose(d, monkeypatch, target=target)
    assert source.result_excerpt in card["materials"]
    assert choices.A not in card["materials"] and "保留期通知" not in card["materials"]
    assert len(d.links.personal_progress(d.owner, d.tid)) == 2 and not prompts
    assert card["action"] == ("reopen" if target else "create")
    updated = await d.client.post(
        BASE + "proposal",
        headers=d.auth,
        json={
            **key(d, card),
            "action": "revise",
            "instruction": REVISE,
        },
    )
    updated.raise_for_status()
    assert (await d.client.post(BASE + "confirm", headers=d.auth, json=key(d, card))).is_error
    approved = await d.client.post(BASE + "confirm", headers=d.auth, json=key(d, updated.json()))
    approved.raise_for_status()
    await d.finish()
    tasks = d.links.personal_progress(d.owner, d.tid)
    assert len(tasks) == 3 and len(prompts) == 1
    [child] = [i for i in tasks if i.request_text == REVISE]
    assert child.parent_task_id == (target.group_id if target else "")
    assert "权限通知" in prompts[0] and choices.A not in prompts[0]
    if not target:
        assert "保留期通知" not in prompts[0]


async def test_forged_ref_and_archived_reference_fail_closed(pair, monkeypatch):
    d = pair
    source = next(i for i in d.items if i.request_text == choices.A)
    result = await propose(d, monkeypatch, raw="result:unknown_other_conversation")
    assert result["kind"] == "clarify" and not result["receipt"]
    card = await propose(d, monkeypatch)
    res = await d.client.post(archive.ARCHIVE, headers=d.auth, json=archive.archive(source))
    res.raise_for_status()
    assert (await d.client.post(BASE + "confirm", headers=d.auth, json=key(d, card))).is_error
    assert len(d.links.personal_progress(d.owner, d.tid)) == 1


async def test_free_edit_keeps_explicit_original_recipient_and_never_infers_a_new_one(
    pair, monkeypatch
):
    d = pair
    prompts = []
    choices.matching.install_text_adapter(monkeypatch, {REVISE: "核对完毕"}, prompts=prompts)

    async def choose(db, runner, prompt, simple, assignment, cancel):
        ctx = json.loads(prompt.splitlines()[-1])["context"]
        return json.dumps(
            {"action": "delegate", "assistant": d.peer, "refs": [ctx["tasks"][0]["result_ref"]]}
        )

    monkeypatch.setattr(parallel_chat, "run_external", choose)
    d.hub.mark_turn_active(d.tid)
    res = await d.post("请让测试专家另开一项任务，引用刚才的通知作为材料，核实期限。")
    await d.finish()
    card = res["receipt"]
    assert card["experts"][0]["agent_id"] == d.peer
    denied = await d.client.post(
        BASE + "proposal",
        headers=d.auth,
        json={**key(d, card), "action": "revise", "instruction": "不转交付结果，只转原文件。"},
    )
    assert denied.is_error and not prompts
    updated = await d.client.post(
        BASE + "proposal",
        headers=d.auth,
        json={**key(d, card), "action": "revise", "instruction": REVISE},
    )
    updated.raise_for_status()
    accepted = await d.client.post(BASE + "confirm", headers=d.auth, json=key(d, updated.json()))
    accepted.raise_for_status()
    await d.finish()
    assert len(prompts) == 1 and accepted.json()["selected_expert_ids"] == [d.peer]


async def test_idle_uses_same_authorized_refs_and_cannot_send_material_to_an_unnamed_peer(pair):
    d = pair
    a = next(i for i in d.items if i.request_text == choices.A)
    req = await choices.matching.turn(d.manager, d.expert, d.owner, d.tid, "idle-reference", NEW)
    with bind_chief_turn(d.expert, d.tid, req):
        card = await choices.matching.rpc(
            d.client, req, "octop_bot_delegate", assistant=d.expert, refs=["result:" + a.group_id]
        )
    assert card.get("type") == "dispatch_proposal" and "权限通知" in card["materials"]
    assert len(d.links.personal_progress(d.owner, d.tid)) == 2
    bad = await choices.matching.turn(d.manager, d.expert, d.owner, d.tid, "bad-reference", NEW)
    with bind_chief_turn(d.expert, d.tid, bad):
        invalid = await choices.matching.rpc(
            d.client, bad, "octop_bot_delegate", assistant=d.peer, refs=["result:" + a.group_id]
        )
    assert invalid.get("accepted") is False and not invalid.get("proposal_id")


async def test_reference_the_verified_original_txt_without_copying_the_session(
    direct, monkeypatch, tmp_path
):
    d = direct
    files.images.simulated_acp(monkeypatch, tmp_path)
    attachment = await files.upload(d, data="订单保留 37 天。标记 JK63。".encode())

    async def choose(*args):
        return json.dumps({"action": "delegate", "assistant": d.expert})

    monkeypatch.setattr(parallel_chat, "run_external", choose)
    d.hub.mark_turn_active(d.tid)
    assert (await d.post(files.JOB, attachment=attachment))["kind"] == "accepted"
    await d.finish()
    [source] = d.links.personal_progress(d.owner, d.tid)
    prompts = []
    choices.matching.install_text_adapter(monkeypatch, {NEW: "新任务完成"}, prompts=prompts)
    card = await propose(d, monkeypatch, source=source, file=True)
    assert "JK63" in card["materials"] and files.JOB not in card["materials"]
    assert "inbound/" not in card["materials"]
    res = await d.client.post(BASE + "confirm", headers=d.auth, json=key(d, card))
    res.raise_for_status()
    await d.finish()
    assert len(prompts) == 1 and "JK63" in prompts[0] and files.JOB not in prompts[0]
