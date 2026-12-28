"""A disambiguation card is a preview, never an instruction to execute."""

import json

import pytest

from octop.infra.agents.acp.chief_mcp import bind_chief_turn
from octop.infra.organization import parallel_chat
from octop.infra.organization.task_choices import task_choices
from tests.integration import test_expert_parallel as expert
from tests.integration import test_private_matching_handoff as matching
from tests.integration import test_private_panel_continuation as panel

env = panel.env
personal_chat = panel.personal_chat
chat = panel.chat

private_match = matching.private_match
direct = expert.direct
URL = "/api/organization/chat-coordination/continue"
A = "起草一份导出权限通知"
B = "起草一份文件保留期通知"
VAGUE = "刚才两个任务里的一个，帮我改短一点。"
CHANGE = "只保留标题和第一句，限三十字。"


@pytest.fixture
async def pair(direct, monkeypatch):
    d = direct

    async def route(db, runner, prompt, simple, assignment, cancel):
        text = json.loads(prompt.splitlines()[-1])["request"]
        if text in (A, B):
            return json.dumps({"action": "delegate", "assistant": d.expert})
        if text == "请检查附件":
            return json.dumps({"action": "clarify", "text": "请先上传附件。"})
        return json.dumps({"action": "choose", "text": "要缩短哪一份？"})

    monkeypatch.setattr(parallel_chat, "run_external", route)
    matching.install_text_adapter(monkeypatch, {A: "权限通知", B: "保留期通知", CHANGE: "精简通知"})
    d.hub.mark_turn_active(d.tid)
    for text in (A, B):
        assert (await d.post(text))["kind"] == "accepted"
    await d.finish()
    d.items = d.links.personal_progress(d.owner, d.tid)
    assert len(d.items) == 2
    return d


def check_card(d, card):
    assert card and card["type"] == "task_choice"
    assert card["source_id"] == d.tid and card["original_text"] == VAGUE
    assert len(card["command_id"]) == 64
    assert {c["task_id"] for c in card["choices"]} == {i.group_id for i in d.items}
    for c in card["choices"]:
        assert c["expert_id"] == d.expert and c["action"] == "reopen"
        assert c["title"] and c["expert_name"]


async def test_choose_one_and_replace_instruction_once_even_after_retry(pair):
    d = pair
    d.hub.mark_turn_active(d.tid)
    result = await d.post(VAGUE)
    assert result["kind"] == "clarify"
    card = result["receipt"]
    check_card(d, card)
    assert result["tool"] == "octop_bot_progress"
    assert len(d.links.personal_progress(d.owner, d.tid)) == 2
    await d.finish()
    assert any(card["command_id"] in str(m) for m in await d.history())

    def choose(c, **kw):
        body = {
            k: c[k]
            for k in ("task_id", "expert_id", "run_id", "generation", "requirements_version")
        }
        body.update(
            source_id=d.tid, command_id=card["command_id"], text=CHANGE, expected_action=c["action"]
        )
        return d.client.post(URL, headers=d.auth, json={**body, **kw})

    first, other = card["choices"]
    for changes in (
        {"expected_action": "append"},
        {"expert_id": d.peer},
        {"source_id": d.original},
    ):
        assert (await choose(first, **changes)).is_error
    accepted = await choose(first)
    accepted.raise_for_status()
    await d.finish()
    assert (await choose(first)).json()["group_id"] == accepted.json()["group_id"]
    assert (await choose(other)).is_error
    tasks = d.links.personal_progress(d.owner, d.tid)
    assert len(tasks) == 3
    child = next(t for t in tasks if t.parent_task_id)
    assert child.parent_task_id == first["task_id"]
    assert child.request_text == CHANGE
    d.hub.mark_turn_active(d.tid)
    next_card = (await d.post(VAGUE))["receipt"]
    assert {c["task_id"] for c in next_card["choices"]} == {other["task_id"], child.group_id}
    await d.finish()


async def test_read_only_and_explicit_veto_never_offer_dispatch(pair):
    d = pair
    d.hub.mark_turn_active(d.tid)
    assert not (await d.post(VAGUE, read_only=True))["receipt"]
    assert not (await d.post("不要派发任务，只说说这两份通知怎么改。"))["receipt"]
    await d.finish()


async def test_missing_input_keeps_the_question_instead_of_offering_unrelated_tasks(pair):
    d = pair
    d.hub.mark_turn_active(d.tid)
    reply = await d.post("请检查附件")
    assert reply["kind"] == "clarify"
    assert reply["text"] == "请先上传附件。" and not reply["receipt"]
    await d.finish()


async def test_idle_progress_is_read_only_and_choice_is_explicit(pair):
    d = pair
    req = await matching.turn(d.manager, d.expert, d.owner, d.tid, "ambiguous", VAGUE)
    with bind_chief_turn(d.expert, d.tid, req):
        ordinary = await matching.rpc(d.client, req, "octop_bot_progress")
        assert "assignments" in ordinary
        card = await matching.rpc(d.client, req, "octop_bot_progress", choose=True)
    check_card(d, card)
    assert len(d.links.personal_progress(d.owner, d.tid)) == 2


def _choice(chat, item):
    turn = {
        "version": 2,
        "can_dispatch": True,
        "text": VAGUE,
        "message_id": "choose",
        "tasks": {item.group_id: item.version_snapshot()},
    }
    card = task_choices(chat.org.sessions.registry.personal_tasks, chat.owner, item.source_id, turn)
    assert card and len(card["choices"]) == 1
    return card["command_id"], card["choices"][0]


@pytest.mark.parametrize("stale", [True, False])
def test_choice_for_running_work_never_silently_starts_a_new_round(chat, stale):
    item = panel.start(chat, hold=True)
    command, original = _choice(chat, item)
    assert original["action"] == "append"
    body = {**panel.request(item, CHANGE, command), "expected_action": original["action"]}
    if stale:
        chat.drain()
    result = chat.client.post(URL, json=body)
    assert result.status_code == (409 if stale else 200)
    chat.drain()
    [final] = chat.items()
    assert final.group_id == item.group_id
    assert final.guidance_history == ([] if stale else [CHANGE])


def test_waiting_task_card_binds_the_question_and_accepts_free_text(chat, monkeypatch):
    async def ask(msg):
        chat.inputs.append(msg)
        value = '{"question":"改哪一段？"}' if len(chat.inputs) == 1 else "已按要求改写。"
        yield {"type": "token", "content": value}
        yield {"type": "done"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", ask)
    item = panel.start(chat)
    command, original = _choice(chat, item)
    assert original["action"] == "reply" and original["question_text"] == "改哪一段？"
    response = "改成产品说明，暂时不写实现。"
    body = {**panel.request(item, response, command), "expected_action": "reply"}
    for q in ("", "wrong"):
        assert chat.client.post(URL, json={**body, "question_id": q}).status_code == 409
    correct = {**body, "question_id": original["question_id"]}
    assert chat.client.post(URL, json=correct).status_code == 200
    chat.drain()
    [final] = chat.items()
    assert final.group_id == item.group_id and response in chat.inputs[-1].text
    assert chat.client.post(URL, json=correct).status_code == 200
    assert len(chat.inputs) == 2
